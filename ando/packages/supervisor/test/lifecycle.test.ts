import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AndoHome, createApp } from '@ando/core';
import { AndoError, type SessionRecord } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { describe, expect, it } from 'vitest';
import { ensureSupervisor } from '../../cli/src/client/autostart.js';
import { isAlive, observeLock, readLockPid, readPid, runSupervisor, tryReclaimStale } from '../src/lifecycle.js';
import { TestClient } from './helpers/client.js';
import { waitFor, withTmpHome } from './helpers/tmp-home.js';

const DIST_MAIN = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const AGENT = { schema_version: 1, name: 'a1', system_prompt: 'You help.', model: { default: 'claude-sonnet-5-5' } };

type Sup = Awaited<ReturnType<typeof runSupervisor>>;
type Ctx = { home: AndoHome; sup: Sup; exitCalls: number[]; connect: () => Promise<TestClient> };

const runFiles = (home: AndoHome): Record<string, string> => ({
  lock: path.join(home.run, 'supervisor.lock'),
  pid: path.join(home.run, 'supervisor.pid'),
  ready: path.join(home.run, 'ready'),
  socket: home.socketPath(),
});

function expectNoRunFiles(home: AndoHome): void {
  for (const [name, file] of Object.entries(runFiles(home))) expect(fs.existsSync(file), `${name} left behind`).toBe(false);
}

const logLines = (home: AndoHome): Array<{ ts: string; level: string; msg: string; data?: unknown }> =>
  fs
    .readFileSync(path.join(home.logs, 'supervisor.log'), 'utf8')
    .trim()
    .split('\n')
    // The spawned supervisor's raw stdio (e.g. Node warnings) shares the file; keep only our JSON entries.
    .filter((l) => l.startsWith('{"ts":'))
    .map((l) => JSON.parse(l) as { ts: string; level: string; msg: string; data?: unknown });

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (err) {
    return err instanceof AndoError ? err.code : 'other';
  }
  return undefined;
}

/** A pid that certainly belonged to a process which has exited (and been reaped). */
const deadPid = (): number => {
  const r = spawnSync(process.execPath, ['-e', '']);
  if (r.pid === undefined) throw new Error('spawnSync gave no pid');
  return r.pid;
};

async function withSupervisor(fn: (c: Ctx) => Promise<void>, home?: AndoHome): Promise<void> {
  const body = async (h: AndoHome): Promise<void> => {
    const exitCalls: number[] = [];
    const sup = await runSupervisor({ home: h, version: '9.9.9-test', runtimes: [new FakeRuntime()], exit: (code) => exitCalls.push(code) });
    const clients: TestClient[] = [];
    const connect = async (): Promise<TestClient> => {
      const c = await TestClient.connect(h.socketPath(), 'lifecycle-test');
      clients.push(c);
      return c;
    };
    try {
      await fn({ home: h, sup, exitCalls, connect });
    } finally {
      for (const c of clients) c.end();
      await sup.close();
    }
    expectNoRunFiles(h);
  };
  if (home !== undefined) await body(home);
  else await withTmpHome(body);
}

async function newLiveSession(c: Ctx, client: TestClient, text = 'fake: delta x'): Promise<SessionRecord> {
  const ws = path.join(c.home.root, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  await client.call('agent.create', { definition: AGENT });
  const s = (await client.call('session.create', {
    agent: 'a1',
    task: 'test',
    workspace: ws,
    allow_shared_workspace: true,
    harness: 'fake',
  })) as SessionRecord;
  await client.call('session.send', { id: s.id, text });
  await waitFor(() => c.sup.app.repo.get(s.id).execution_state === 'idle');
  return s;
}

describe('isAlive / readPid', () => {
  it('reports our own pid alive and a reaped or bogus pid dead', () => {
    expect(isAlive(process.pid)).toBe(true);
    expect(isAlive(deadPid())).toBe(false);
    expect(isAlive(0)).toBe(false);
    expect(isAlive(-1)).toBe(false);
    expect(isAlive(1.5)).toBe(false);
  });

  it('reads the pid file, or null when missing or garbage', () =>
    withTmpHome((home) => {
      expect(readPid(home)).toBeNull();
      fs.writeFileSync(path.join(home.run, 'supervisor.pid'), 'nope\n');
      expect(readPid(home)).toBeNull();
      fs.writeFileSync(path.join(home.run, 'supervisor.pid'), '1234\n');
      expect(readPid(home)).toBe(1234);
    }));
});

describe('runSupervisor (in-process)', () => {
  it('writes lock, pid and ready; a second start is E_CONFLICT; close removes everything', () =>
    withSupervisor(async (c) => {
      const f = runFiles(c.home);
      expect(fs.readFileSync(f.lock!, 'utf8')).toBe(`${process.pid}\n`);
      expect(fs.statSync(f.lock!).mode & 0o777).toBe(0o600);
      expect(readPid(c.home)).toBe(process.pid);
      const ready = JSON.parse(fs.readFileSync(f.ready!, 'utf8')) as Record<string, unknown>;
      expect(ready).toMatchObject({ socket: c.home.socketPath(), pid: process.pid, version: '9.9.9-test' });
      expect(typeof ready['started_at']).toBe('string');
      expect(fs.existsSync(f.socket!)).toBe(true);

      const err = await runSupervisor({ home: c.home, version: 'x', runtimes: [new FakeRuntime()], exit: () => {} }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AndoError);
      expect(err).toMatchObject({
        code: 'E_CONFLICT',
        message: `supervisor already running (pid ${process.pid})`,
        details: { pid: process.pid },
      });
      // The refused start left the running supervisor's files alone.
      expect(readPid(c.home)).toBe(process.pid);
      expect(fs.existsSync(f.ready!)).toBe(true);
      const client = await c.connect();
      expect(await client.call('server.status', {})).toMatchObject({ pid: process.pid, version: '9.9.9-test' });
      expect(c.exitCalls).toEqual([]);
    }));

  it('replaces a stale lock whose pid is dead, removing the stale ready and pid files before the app starts', () =>
    withTmpHome(async (home) => {
      const f = runFiles(home);
      const dead = deadPid();
      fs.writeFileSync(f.lock!, `${dead}\n`);
      fs.writeFileSync(f.pid!, `${dead}\n`);
      fs.writeFileSync(f.ready!, JSON.stringify({ socket: home.socketPath(), pid: dead, version: 'old', started_at: 'x' }));
      // Observe the run files at the moment the app is constructed (after the lock, before listen/ready).
      const seen: Array<{ ready: boolean; pid: number | null }> = [];
      const runtimes = {
        *[Symbol.iterator]() {
          seen.push({ ready: fs.existsSync(f.ready!), pid: readPid(home) });
          yield new FakeRuntime();
        },
      } as unknown as FakeRuntime[];
      const exitCalls: number[] = [];
      const sup = await runSupervisor({ home, version: 't', runtimes, exit: (code) => exitCalls.push(code) });
      try {
        expect(seen).toEqual([{ ready: false, pid: process.pid }]);
        expect(fs.readFileSync(f.lock!, 'utf8')).toBe(`${process.pid}\n`);
        expect(JSON.parse(fs.readFileSync(f.ready!, 'utf8'))).toMatchObject({ pid: process.pid, version: 't' });
        expect(logLines(home).some((l) => l.msg === 'reclaimed stale supervisor lock')).toBe(true);
      } finally {
        await sup.close();
      }
      expectNoRunFiles(home);
      expect(exitCalls).toEqual([]);
    }));

  it('concurrent stale reclaim: of two starters that judged the same stale lock, exactly one wins', () =>
    withTmpHome((home) => {
      const lock = runFiles(home).lock!;
      fs.writeFileSync(lock, `${deadPid()}\n`);
      // Both starters read the same stale lock before either acts.
      const seenA = observeLock(lock)!;
      const seenB = observeLock(lock)!;
      expect(seenA).toMatchObject({ ino: seenB.ino, pid: seenB.pid });
      // A reclaims and re-creates the lock; only then does B act on its earlier read.
      expect(tryReclaimStale(lock, seenA)).toBe(true);
      expect(fs.existsSync(lock)).toBe(false);
      const fd = fs.openSync(lock, 'wx', 0o600);
      fs.writeSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      const winner = observeLock(lock)!;
      expect(tryReclaimStale(lock, seenB)).toBe(false);
      // The winner's very lock file is back in place (same inode), holding the winner's pid.
      expect(fs.readFileSync(lock, 'utf8')).toBe(`${process.pid}\n`);
      expect(observeLock(lock)).toMatchObject({ dev: winner.dev, ino: winner.ino, pid: process.pid });
      expect(fs.readdirSync(home.run).filter((n) => n.includes('.stale-'))).toEqual([]);
      fs.rmSync(lock);
    }));

  it('concurrent stale reclaim: the loser that renames after the winner but before its create gets ENOENT', () =>
    withTmpHome((home) => {
      const lock = runFiles(home).lock!;
      fs.writeFileSync(lock, `${deadPid()}\n`);
      const seenA = observeLock(lock)!;
      const seenB = observeLock(lock)!;
      expect(tryReclaimStale(lock, seenA)).toBe(true);
      expect(tryReclaimStale(lock, seenB)).toBe(false);
      expect(fs.existsSync(lock)).toBe(false);
      expect(fs.readdirSync(home.run).filter((n) => n.includes('.stale-'))).toEqual([]);
    }));

  it('a fresh lock without a readable pid is another starter mid-acquisition: E_CONFLICT, lock kept', () =>
    withTmpHome(async (home) => {
      const lock = runFiles(home).lock!;
      fs.writeFileSync(lock, '');
      const err = await runSupervisor({ home, version: 't', runtimes: [new FakeRuntime()], exit: () => {} }).catch((e: unknown) => e);
      expect(err).toMatchObject({
        code: 'E_CONFLICT',
        message: 'supervisor lock is being acquired by another process',
        details: { pid: null },
      });
      expect(fs.existsSync(lock)).toBe(true);
      expect(fs.readFileSync(lock, 'utf8')).toBe('');
      expect(fs.existsSync(runFiles(home).pid!)).toBe(false);
      expect(fs.existsSync(runFiles(home).socket!)).toBe(false);
      fs.rmSync(lock);
    }));

  it('an old lock without a readable pid is stale and reclaimed', () =>
    withTmpHome(async (home) => {
      const lock = runFiles(home).lock!;
      fs.writeFileSync(lock, 'garbage');
      const past = new Date(Date.now() - 10_000);
      fs.utimesSync(lock, past, past);
      await withSupervisor(async () => {
        expect(fs.readFileSync(lock, 'utf8')).toBe(`${process.pid}\n`);
      }, home);
    }));

  it('close() leaves a lock, pid or ready file that names another process', () =>
    withTmpHome(async (home) => {
      const f = runFiles(home);
      const sup = await runSupervisor({ home, version: 't', runtimes: [new FakeRuntime()], exit: () => {} });
      const other = deadPid();
      fs.writeFileSync(f.lock!, `${other}\n`);
      fs.writeFileSync(f.pid!, `${other}\n`);
      fs.writeFileSync(f.ready!, JSON.stringify({ socket: home.socketPath(), pid: other }));
      await sup.close();
      expect(fs.readFileSync(f.lock!, 'utf8')).toBe(`${other}\n`);
      expect(fs.readFileSync(f.pid!, 'utf8')).toBe(`${other}\n`);
      expect(fs.existsSync(f.ready!)).toBe(true);
      expect(fs.existsSync(f.socket!)).toBe(false);
      const warns = logLines(home).filter((l) => l.level === 'warn' && l.msg.startsWith('leaving '));
      expect(warns).toHaveLength(3);
      for (const file of [f.lock!, f.pid!, f.ready!]) fs.rmSync(file);
    }));

  it('logs JSON lines to logs/supervisor.log without request params or event payloads', () =>
    withSupervisor(async (c) => {
      const client = await c.connect();
      await newLiveSession(c, client, 'fake: delta TOP-SECRET-TEXT');
      await expect(client.call('agent.show', { ref: 'SECRET-REF' })).rejects.toMatchObject({ code: 'E_NOT_FOUND' });
      const raw = fs.readFileSync(path.join(c.home.logs, 'supervisor.log'), 'utf8');
      expect(raw).not.toContain('TOP-SECRET-TEXT');
      expect(raw).not.toContain('SECRET-REF');
      const lines = logLines(c.home);
      expect(lines.every((l) => typeof l.ts === 'string' && ['info', 'warn', 'error'].includes(l.level))).toBe(true);
      expect(lines.some((l) => l.msg.startsWith('listening on'))).toBe(true);
      expect(fs.statSync(path.join(c.home.logs, 'supervisor.log')).mode & 0o777).toBe(0o600);
    }));

  it('server.stop {force:false} with a live fake session is E_BUSY; force stops and exits 0', () =>
    withSupervisor(async (c) => {
      const client = await c.connect();
      await newLiveSession(c, client);
      const busy = await client.call('server.stop', { force: false }).catch((e: unknown) => e);
      expect(busy).toMatchObject({ code: 'E_BUSY', details: { live_sessions: 1 } });
      expect(c.exitCalls).toEqual([]);
      expect(await client.call('server.status', {})).toMatchObject({ live_sessions: 1 });

      expect(await client.call('server.stop', { force: true })).toEqual({ stopping: true });
      await client.closed;
      await waitFor(() => c.exitCalls.length > 0);
      expect(c.exitCalls).toEqual([0]);
      expectNoRunFiles(c.home);
    }));

  it('SIGTERM with live sessions warns and stays up; a second SIGTERM forces and exits 0', () =>
    withSupervisor(async (c) => {
      const client = await c.connect();
      await newLiveSession(c, client);
      const before = process.listenerCount('SIGTERM');
      process.emit('SIGTERM', 'SIGTERM');
      await waitFor(() => logLines(c.home).some((l) => l.level === 'warn' && JSON.stringify(l.data).includes('live_sessions')));
      expect(c.exitCalls).toEqual([]);
      expect(await client.call('server.status', {})).toMatchObject({ live_sessions: 1 });

      process.emit('SIGTERM', 'SIGTERM');
      await waitFor(() => c.exitCalls.length > 0);
      expect(c.exitCalls).toEqual([0]);
      expectNoRunFiles(c.home);
      expect(process.listenerCount('SIGTERM')).toBe(before - 1);
    }));

  it('SIGINT with nothing live shuts down and exits 0', () =>
    withSupervisor(async (c) => {
      process.emit('SIGINT', 'SIGINT');
      await waitFor(() => c.exitCalls.length > 0);
      expect(c.exitCalls).toEqual([0]);
      expectNoRunFiles(c.home);
    }));

  it('reconciles on startup: a session left running reports recovery_required', () =>
    withTmpHome(async (home) => {
      const ws = path.join(home.root, 'ws');
      fs.mkdirSync(ws, { recursive: true });
      const seed = createApp(home, { runtimes: [new FakeRuntime()] });
      let id: string;
      try {
        seed.agents.create(AGENT);
        id = seed.sessions.create({ agent: 'a1', task: 't', workspace: ws, allow_shared_workspace: true, harness: 'fake' }).id;
        seed.repo.update(id, { execution_state: 'running' });
      } finally {
        await seed.shutdown({ force: true });
        seed.close();
      }
      await withSupervisor(async (c) => {
        const client = await c.connect();
        const shown = (await client.call('session.show', { id })) as { session: SessionRecord };
        expect(shown.session.execution_state).toBe('recovery_required');
        expect(logLines(home).some((l) => l.msg.includes('reconcil') && JSON.stringify(l.data).includes(id))).toBe(true);
      }, home);
    }));
});

describe('ensureSupervisor', () => {
  it('without autostart and no server: E_SERVER_UNAVAILABLE with a hint, and a stale socket is removed', () =>
    withTmpHome(async (home) => {
      const err = await ensureSupervisor(home, { autostart: false, timeoutMs: 1000 }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'E_SERVER_UNAVAILABLE', details: { hint: 'ando server start' } });

      // A socket file left by a SIGKILLed process: connect is refused.
      const sock = home.socketPath();
      const r = spawnSync(process.execPath, [
        '-e',
        `require('net').createServer().listen(${JSON.stringify(sock)}, () => process.kill(process.pid, 'SIGKILL'))`,
      ]);
      expect(r.signal).toBe('SIGKILL');
      expect(fs.existsSync(sock)).toBe(true);
      expect(await codeOf(ensureSupervisor(home, { autostart: false, timeoutMs: 1000 }))).toBe('E_SERVER_UNAVAILABLE');
      expect(fs.existsSync(sock)).toBe(false);
    }));

  it('resolves immediately when a supervisor is already listening', () =>
    withSupervisor(async (c) => {
      await ensureSupervisor(c.home, { autostart: false, timeoutMs: 1000 });
    }));
});

/**
 * Runs `fn` on a temp home whose supervisor is spawned for real, and SIGKILLs anything left running before the
 * home is deleted (an `afterEach` would run after `withTmpHome` removed the pid file). After a failure it keeps
 * watching for 3 s, so a child still starting up when the test threw is reaped too.
 */
const withSpawnHome = (fn: (home: AndoHome) => Promise<void>): Promise<void> =>
  withTmpHome(async (home) => {
    let ok = false;
    try {
      await fn(home);
      ok = true;
    } finally {
      const deadline = Date.now() + (ok ? 0 : 3000);
      for (;;) {
        for (const pid of [readPid(home), readLockPid(home)]) {
          if (pid !== null && pid !== process.pid && isAlive(pid)) process.kill(pid, 'SIGKILL');
        }
        if (Date.now() >= deadline) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      fs.rmSync(home.socketPath(), { force: true });
    }
  });

describe.skipIf(!fs.existsSync(DIST_MAIN))('autostart against the built dist (run `pnpm test:lifecycle`)', () => {
  it('spawns the real bin, answers server.status from another pid, and server.stop ends it within 3 s', () =>
    withSpawnHome(async (home) => {
      await ensureSupervisor(home, { autostart: true, timeoutMs: 10000 });
      const pid = readPid(home);
      expect(pid).not.toBeNull();
      expect(pid).not.toBe(process.pid);
      const client = await TestClient.connect(home.socketPath(), 'spawn-test');
      expect(await client.call('server.status', {})).toMatchObject({ pid, home: home.root });
      expect(await client.call('server.stop', { force: false })).toEqual({ stopping: true });
      await client.closed;
      await waitFor(() => !isAlive(pid!), 3000);
      expectNoRunFiles(home);
      // Idempotent: a second ensure with the supervisor gone and autostart off reports it.
      expect(await codeOf(ensureSupervisor(home, { autostart: false, timeoutMs: 1000 }))).toBe('E_SERVER_UNAVAILABLE');
    }), 15000);

  it('times out with the log tail in details', () =>
    withSpawnHome(async (home) => {
      const err = await ensureSupervisor(home, { autostart: true, timeoutMs: 0 }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'E_SERVER_UNAVAILABLE' });
      expect(Array.isArray((err as AndoError).details?.['log_tail'])).toBe(true);
      // The child keeps starting; let it come up, then stop it cleanly.
      await waitFor(() => fs.existsSync(path.join(home.run, 'ready')), 10000);
      await ensureSupervisor(home, { autostart: false, timeoutMs: 1000 });
      const pid = readPid(home)!;
      const client = await TestClient.connect(home.socketPath(), 'spawn-test');
      await client.call('server.stop', { force: true });
      await client.closed;
      await waitFor(() => !isAlive(pid), 3000);
      expectNoRunFiles(home);
    }), 15000);

  it('a supervisor started while one is running exits with E_CONFLICT logged and leaves the first intact', () =>
    withSpawnHome(async (home) => {
      await ensureSupervisor(home, { autostart: true, timeoutMs: 10000 });
      const pid = readPid(home)!;
      const bin = fileURLToPath(new URL('../bin/ando-supervisor.js', import.meta.url));
      const second = spawn(process.execPath, [bin], { stdio: 'ignore', env: { ...process.env, ANDO_HOME: home.root } });
      const code = await new Promise<number | null>((r) => second.once('exit', (c) => r(c)));
      expect(code).toBe(4);
      expect(logLines(home).some((l) => l.level === 'error' && l.msg.includes('supervisor already running'))).toBe(true);
      expect(readPid(home)).toBe(pid);
      const client = await TestClient.connect(home.socketPath(), 'spawn-test');
      expect(await client.call('server.status', {})).toMatchObject({ pid });
      process.kill(pid, 'SIGTERM');
      await client.closed;
      await waitFor(() => !isAlive(pid), 3000);
      expectNoRunFiles(home);
    }), 15000);
});
