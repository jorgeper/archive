import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { type AndoApp, type AndoHome, ConfigSchema, createApp } from '@ando/core';
import { type AndoEvent, AndoError, type Push, PROTOCOL_VERSION, type SessionRecord } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { describe, expect, it, vi } from 'vitest';
import { encodeFrame } from '../src/framing.js';
import { SupervisorServer, type SupervisorServerOptions } from '../src/server.js';
import { TestClient } from './helpers/client.js';
import { waitFor, withTmpHome } from './helpers/tmp-home.js';

type LogEntry = { level: 'info' | 'warn' | 'error'; msg: string; data?: unknown };
type Ctx = {
  home: AndoHome;
  app: AndoApp;
  server: SupervisorServer;
  socketPath: string;
  workspace: string;
  logs: LogEntry[];
  connect: (client?: string) => Promise<TestClient>;
};

const AGENT = { schema_version: 1, name: 'a1', system_prompt: 'You help.', model: { default: 'claude-sonnet-5-5' } };

async function withServer(
  fn: (c: Ctx) => Promise<void>,
  opts: Partial<Pick<SupervisorServerOptions, 'maxQueuedFrames' | 'maxQueuedBytes' | 'handshakeTimeoutMs'>> = {},
): Promise<void> {
  await withTmpHome(async (home) => {
    const app = createApp(home, {
      runtimes: [new FakeRuntime()],
      config: ConfigSchema.parse({ schema_version: 1, default_harness: 'fake', max_concurrent_sessions: 3 }),
    });
    const logs: LogEntry[] = [];
    const socketPath = home.socketPath();
    const server = new SupervisorServer(app, {
      socketPath,
      version: 'test',
      log: (level, msg, data) => logs.push({ level, msg, data }),
      ...opts,
    });
    const workspace = path.join(home.root, 'ws');
    fs.mkdirSync(workspace, { recursive: true });
    const clients: TestClient[] = [];
    const connect = async (client?: string): Promise<TestClient> => {
      const c = await TestClient.connect(socketPath, client);
      clients.push(c);
      return c;
    };
    await server.listen();
    try {
      await fn({ home, app, server, socketPath, workspace, logs, connect });
    } finally {
      for (const c of clients) c.end();
      await server.close();
      await app.shutdown({ force: true });
      app.close();
    }
  });
}

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (err) {
    return err instanceof AndoError ? err.code : 'other';
  }
  return undefined;
}

async function newSession(c: Ctx, client: TestClient): Promise<SessionRecord> {
  await client.call('agent.create', { definition: AGENT });
  return (await client.call('session.create', {
    agent: 'a1',
    task: 'test',
    workspace: c.workspace,
    allow_shared_workspace: true,
  })) as SessionRecord;
}

const eventsOf = (pushes: Push[], sub: string): AndoEvent[] =>
  pushes.flatMap((p) => (p.push === 'event' && p.subscription === sub ? [p.event] : []));
const isTurnDone = (sub: string) => (p: Push): boolean =>
  p.push === 'event' && p.subscription === sub && p.event.type === 'turn.completed';

describe('SupervisorServer', () => {
  it('rejects a hello with the wrong protocol and closes the connection', () =>
    withServer(async (c) => {
      const err = await TestClient.connect(c.socketPath, 'old', 99).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AndoError);
      expect((err as AndoError).code).toBe('E_PROTOCOL_VERSION');
      await waitFor(() => c.server.connections === 0);
    }));

  it('rejects a first frame that is not a hello', () =>
    withServer(async (c) => {
      const sock = net.connect(c.socketPath);
      const data: Buffer[] = [];
      sock.on('data', (d: Buffer) => data.push(d));
      const closed = new Promise<void>((r) => sock.once('close', () => r()));
      sock.write(encodeFrame({ id: '1', method: 'agent.list', params: {} }));
      await closed;
      const frame = JSON.parse(Buffer.concat(data).toString('utf8').trim()) as { id: string; ok: boolean; error: { code: string } };
      expect(frame).toMatchObject({ id: '?', ok: false, error: { code: 'E_PROTOCOL_VERSION' } });
    }));

  it('answers the handshake and dispatches agent.list and server.status', () =>
    withServer(async (c) => {
      const client = await c.connect('cli');
      expect(c.server.connections).toBe(1);
      expect(await client.call('agent.list', {})).toEqual([]);
      expect(await client.call('server.status', {})).toMatchObject({ pid: process.pid, protocol: PROTOCOL_VERSION });
    }));

  it('reports unknown methods with E_NOT_FOUND and bad params with E_VALIDATION', () =>
    withServer(async (c) => {
      const client = await c.connect();
      const unknown = await client.call('agent.explode', {}).catch((e: unknown) => e);
      expect(unknown).toMatchObject({ code: 'E_NOT_FOUND', details: { method: 'agent.explode' } });
      expect(await codeOf(client.call('constructor', {}))).toBe('E_NOT_FOUND');
      const bad = await client.call('agent.show', { ref: 5 }).catch((e: unknown) => e);
      expect(bad).toMatchObject({ code: 'E_VALIDATION' });
      expect(Array.isArray((bad as AndoError).details?.['issues'])).toBe(true);
      expect(await codeOf(client.call('agent.list', { surprise: true }))).toBe('E_VALIDATION');
      expect(await codeOf(client.call('observe.subscribe', { id: 'ses_x', after: -1 }))).toBe('E_VALIDATION');
      expect(await codeOf(client.call('server.stop', { force: 'yes' }))).toBe('E_VALIDATION');
      // The connection survives request-level errors.
      expect(await client.call('agent.list', {})).toEqual([]);
    }));

  it('maps unexpected throws to E_INTERNAL without leaking a stack, and logs them', () =>
    withServer(async (c) => {
      const client = await c.connect();
      vi.spyOn(c.app, 'agent.list').mockImplementation(() => {
        throw new Error('boom');
      });
      const err = await client.call('agent.list', {}).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'E_INTERNAL', message: 'boom' });
      expect(JSON.stringify((err as AndoError).details ?? {})).not.toContain('at ');
      expect(c.logs.some((l) => l.level === 'error')).toBe(true);
    }));

  it('ends a connection that sends no hello within the handshake timeout', () =>
    withServer(
      async (c) => {
        const sock = net.connect(c.socketPath);
        const data: Buffer[] = [];
        sock.on('data', (d: Buffer) => data.push(d));
        const closed = new Promise<void>((r) => sock.once('close', () => r()));
        await closed;
        const frame = JSON.parse(Buffer.concat(data).toString('utf8').trim()) as Record<string, unknown>;
        expect(frame).toMatchObject({ id: '?', ok: false, error: { code: 'E_VALIDATION', message: 'handshake timeout' } });
        await waitFor(() => c.server.connections === 0);
        // A client that does say hello in time is unaffected by the timer.
        const client = await c.connect();
        await new Promise((r) => setTimeout(r, 120));
        expect(await client.call('agent.list', {})).toEqual([]);
      },
      { handshakeTimeoutMs: 50 },
    ));

  it('destroys the connection on a malformed frame after answering id "?"', () =>
    withServer(async (c) => {
      const client = await c.connect();
      // A second, hand-rolled connection that sends garbage after a valid handshake.
      const sock = net.connect(c.socketPath);
      const data: Buffer[] = [];
      sock.on('data', (d: Buffer) => data.push(d));
      const closed = new Promise<void>((r) => sock.once('close', () => r()));
      sock.write(encodeFrame({ hello: 1, protocol: PROTOCOL_VERSION, client: 'raw' }));
      await waitFor(() => data.length > 0);
      sock.write('{not json}\n');
      await closed;
      const lines = Buffer.concat(data).toString('utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(lines[0]).toMatchObject({ hello_ok: true, server_version: 'test', pid: process.pid });
      expect(lines[1]).toMatchObject({ id: '?', ok: false, error: { code: 'E_VALIDATION' } });
      expect(await client.call('agent.list', {})).toEqual([]);
    }));

  it('replays from after:0 (session.created is seq 1) and honours a later cursor', () =>
    withServer(async (c) => {
      const client = await c.connect();
      const s = await newSession(c, client);
      const res = (await client.call('observe.subscribe', { id: s.id, after: 0 })) as { subscription: string; replayed: number };
      expect(res.subscription).toMatch(/^sub_/);
      expect(res.replayed).toBe(1);
      const first = await client.waitForPush((p) => p.push === 'event' && p.subscription === res.subscription);
      expect(first).toMatchObject({ push: 'event', event: { seq: 1, type: 'session.created', session_id: s.id } });

      const later = (await client.call('observe.subscribe', { id: s.id, after: 1 })) as { subscription: string; replayed: number };
      expect(later.replayed).toBe(0);
      expect(eventsOf(client.pushes, later.subscription)).toEqual([]);
      expect(await codeOf(client.call('observe.subscribe', { id: 'ses_0000000000000000', after: 0 }))).toBe('E_NOT_FOUND');
    }));

  it('delivers live events in contiguous seq order, identically to two subscribers', () =>
    withServer(async (c) => {
      const driver = await c.connect('driver');
      const s = await newSession(c, driver);
      const o1 = await c.connect('obs1');
      const o2 = await c.connect('obs2');
      const sub1 = ((await o1.call('observe.subscribe', { id: s.id, after: 0 })) as { subscription: string }).subscription;
      const sub2 = ((await o2.call('observe.subscribe', { id: s.id, after: 0 })) as { subscription: string }).subscription;

      const { turn_id } = (await driver.call('session.send', {
        id: s.id,
        text: 'fake: delta a | wait_ms 60 | delta b | tool Read {"path":"x"} | wait_ms 60 | delta c',
      })) as { turn_id: string };
      expect(turn_id).toMatch(/^trn_/);
      await o1.waitForPush(isTurnDone(sub1));
      await o2.waitForPush(isTurnDone(sub2));
      await waitFor(() => c.app.repo.get(s.id).execution_state === 'idle');

      const last = c.app.repo.get(s.id).last_event_seq;
      const seqs1 = eventsOf(o1.pushes, sub1).map((e) => e.seq);
      const seqs2 = eventsOf(o2.pushes, sub2).map((e) => e.seq);
      expect(seqs1).toEqual(Array.from({ length: last }, (_, i) => i + 1));
      expect(seqs2).toEqual(seqs1);
      expect(eventsOf(o1.pushes, sub1).map((e) => e.id)).toEqual(eventsOf(o2.pushes, sub2).map((e) => e.id));
      expect(eventsOf(o1.pushes, sub1).filter((e) => e.type === 'message.delta').length).toBeGreaterThanOrEqual(3);
    }));

  it('unsubscribe stops delivery; unknown subscription is E_NOT_FOUND', () =>
    withServer(async (c) => {
      const client = await c.connect();
      const s = await newSession(c, client);
      const { subscription } = (await client.call('observe.subscribe', { id: s.id, after: 0 })) as { subscription: string };
      expect(await client.call('observe.unsubscribe', { subscription })).toEqual({});
      expect(await codeOf(client.call('observe.unsubscribe', { subscription }))).toBe('E_NOT_FOUND');
      await client.call('session.send', { id: s.id, text: 'fake: delta x' });
      await waitFor(() => c.app.repo.get(s.id).execution_state === 'idle');
      expect(eventsOf(client.pushes, subscription).map((e) => e.seq)).toEqual([1]);
    }));

  it('idempotency: a repeated key returns the stored result without a second turn', () =>
    withServer(async (c) => {
      const client = await c.connect();
      const s = await newSession(c, client);
      const params = { id: s.id, text: 'fake: delta once' };
      const a = (await client.call('session.send', params, { idempotencyKey: 'k1' })) as { turn_id: string };
      await waitFor(() => c.app.repo.get(s.id).execution_state === 'idle');
      const b = (await client.call('session.send', params, { idempotencyKey: 'k1' })) as { turn_id: string };
      expect(b.turn_id).toBe(a.turn_id);
      const turns = c.app.db.raw.prepare('SELECT id FROM turns WHERE session_id = ?').all(s.id);
      expect(turns).toHaveLength(1);
      const conflict = await client.call('session.show', { id: s.id }, { idempotencyKey: 'k1' }).catch((e: unknown) => e);
      expect(conflict).toMatchObject({ code: 'E_CONFLICT', details: { key: 'k1' } });
      // Failures are not cached: the same key succeeds once the call is valid.
      expect(await codeOf(client.call('agent.show', { ref: 'nope' }, { idempotencyKey: 'k2' }))).toBe('E_NOT_FOUND');
      await client.call('agent.create', { definition: { ...AGENT, name: 'nope' } });
      expect(await client.call('agent.show', { ref: 'nope' }, { idempotencyKey: 'k2' })).toMatchObject({ definition: { name: 'nope' } });
    }));

  it('control.acquire binds the lease to the connection; disconnect releases it', () =>
    withServer(async (c) => {
      const owner = await c.connect('ctl');
      const s = await newSession(c, owner);
      const { lease_id } = (await owner.call('control.acquire', { session: s.id, client: 'spoofed' })) as { lease_id: string };
      expect(lease_id).toMatch(/^ctl_/);
      const holder = c.app.leases.holder(s.id);
      expect(holder?.client).toMatch(/^ctl#\d+$/);
      owner.end();
      await owner.closed;
      await waitFor(() => c.app.leases.holder(s.id) === null);
    }));

  const appendHistory = (app: AndoApp, sessionId: string, n: number): void => {
    for (let done = 0; done < n; done += 500) {
      const batch = Array.from({ length: Math.min(500, n - done) }, (_, i) => ({
        type: 'message.delta' as const,
        turn_id: null,
        payload: { text: `chunk ${done + i} ${'y'.repeat(200)}` },
      }));
      app.events.appendMany(sessionId, batch);
    }
  };

  const replaysEverything = async (c: Ctx, history: number): Promise<void> => {
    const driver = await c.connect('driver');
    const s = await newSession(c, driver);
    appendHistory(c.app, s.id, history);
    const total = c.app.repo.get(s.id).last_event_seq;
    expect(total).toBe(history + 1);
    const reader = await c.connect('reader');
    const res = (await reader.call('observe.subscribe', { id: s.id, after: 0 })) as { subscription: string; replayed: number };
    expect(res.replayed).toBe(total);
    // Live events keep flowing after a long replay.
    appendHistory(c.app, s.id, 3);
    await reader.waitForPush((p) => p.push === 'event' && p.event.seq === total + 3, 5000);
    expect(eventsOf(reader.pushes, res.subscription).map((e) => e.seq)).toEqual(Array.from({ length: total + 3 }, (_, i) => i + 1));
    expect(reader.pushes.some((p) => p.push === 'subscription.ended')).toBe(false);
    expect(c.logs.some((l) => l.msg.includes('slow_consumer'))).toBe(false);
    expect(c.server.connections).toBe(2);
  };

  it('replays 400 events of ~50 KB each to a reading client at default caps', () =>
    withServer(async (c) => {
      const driver = await c.connect('driver');
      const s = await newSession(c, driver);
      const blob = 'z'.repeat(50 * 1024);
      for (let i = 0; i < 400; i++) c.app.events.append(s.id, { type: 'message.delta', turn_id: null, payload: { text: blob } });
      const total = c.app.repo.get(s.id).last_event_seq;
      const reader = await c.connect('reader');
      const res = (await reader.call('observe.subscribe', { id: s.id, after: 0 })) as { subscription: string; replayed: number };
      expect(res.replayed).toBe(total);
      expect(eventsOf(reader.pushes, res.subscription).map((e) => e.seq)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
      expect(reader.pushes.some((p) => p.push === 'subscription.ended')).toBe(false);
      expect(c.logs.some((l) => l.msg.includes('slow_consumer'))).toBe(false);
    }), 20000);

  it('replays a 5000-event history to a reading client at default caps', () => withServer((c) => replaysEverything(c, 5000)), 20000);

  it('replays a long history to a reading client even with a tiny queue cap', () =>
    withServer((c) => replaysEverything(c, 2000), { maxQueuedFrames: 50, maxQueuedBytes: 64 * 1024 }), 20000);

  it('disconnects a slow consumer while a healthy observer still receives everything', () =>
    withServer(
      async (c) => {
        const driver = await c.connect('driver');
        const s = await newSession(c, driver);
        const healthy = await c.connect('healthy');
        const sub = ((await healthy.call('observe.subscribe', { id: s.id, after: 0 })) as { subscription: string }).subscription;

        // A raw client that subscribes and then never reads.
        const slow = net.connect(c.socketPath);
        const slowClosed = new Promise<void>((r) => slow.once('close', () => r()));
        slow.on('error', () => {});
        slow.pause();
        slow.write(encodeFrame({ hello: 1, protocol: PROTOCOL_VERSION, client: 'slow' }));
        slow.write(encodeFrame({ id: '1', method: 'observe.subscribe', params: { id: s.id, after: 0 } }));
        await waitFor(() => c.server.connections === 3);

        // ~1 KB tool.started events, paced so a reading client drains between bursts.
        const pad = 'x'.repeat(1000);
        const steps = Array.from({ length: 150 }, (_, i) => `tool T${i} {"pad":"${pad}"} | wait_ms 2`);
        await driver.call('session.send', { id: s.id, text: `fake: ${steps.join(' | ')}` });

        await healthy.waitForPush(isTurnDone(sub), 15000);
        const last = c.app.repo.get(s.id).last_event_seq;
        expect(last).toBeGreaterThan(300);
        expect(eventsOf(healthy.pushes, sub).map((e) => e.seq)).toEqual(Array.from({ length: last }, (_, i) => i + 1));

        await waitFor(() => c.server.connections === 2, 5000);
        const dropped = c.logs.filter((l) => l.level === 'warn' && l.msg.includes('slow_consumer'));
        expect(dropped).toHaveLength(1);
        expect(dropped[0]?.data).toMatchObject({ client: expect.stringMatching(/^slow#\d+$/) as unknown });
        slow.resume();
        await slowClosed;
      },
      { maxQueuedFrames: 50 },
    ), 20000);

  describe('observe.subscribe_all', () => {
    const turnDone = (sid: string) => (p: Push): boolean =>
      p.push === 'event' && p.event.session_id === sid && p.event.type === 'turn.completed';
    const eventTypes = (pushes: Push[]): string[] => pushes.flatMap((p) => (p.push === 'event' ? [p.event.type] : []));

    it('delivers events of a session created after subscribing, and change pushes', () =>
      withServer(async (c) => {
        const client = await c.connect('watcher');
        const { subscription } = (await client.call('observe.subscribe_all', {})) as { subscription: string };
        const s = await newSession(c, client);
        await client.call('session.send', { id: s.id, text: 'fake: delta hi' });
        await client.waitForPush(turnDone(s.id));
        expect(client.pushes.some((p) => p.push === 'event' && p.subscription === subscription)).toBe(true);
        expect(client.pushes.some((p) => p.push === 'change' && p.change.kind === 'session' && p.change.op === 'created')).toBe(true);
        expect(eventTypes(client.pushes)).toContain('message.delta');
      }));

    it('filters events by types but never changes', () =>
      withServer(async (c) => {
        const client = await c.connect('watcher');
        await client.call('observe.subscribe_all', { types: ['turn.started', 'turn.completed'] });
        const s = await newSession(c, client);
        await client.call('session.send', { id: s.id, text: 'fake: delta hi' });
        await client.waitForPush(turnDone(s.id));
        const types = new Set(eventTypes(client.pushes));
        expect(types.has('turn.started')).toBe(true);
        for (const t of types) expect(['turn.started', 'turn.completed']).toContain(t);
        expect(client.pushes.some((p) => p.push === 'change' && p.change.kind === 'agent')).toBe(true);
      }));

    it('unsubscribe ends a global subscription; a per-session one on the same connection is unaffected', () =>
      withServer(async (c) => {
        const client = await c.connect('watcher');
        const s = await newSession(c, client);
        const per = ((await client.call('observe.subscribe', { id: s.id, after: 0 })) as { subscription: string }).subscription;
        const global = ((await client.call('observe.subscribe_all', {})) as { subscription: string }).subscription;
        await client.call('observe.unsubscribe', { subscription: global });
        const before = client.pushes.length;
        await client.call('session.send', { id: s.id, text: 'fake: delta hi' });
        await client.waitForPush((p) => p.push === 'event' && p.subscription === per && p.event.type === 'turn.completed');
        const after = client.pushes.slice(before);
        expect(after.some((p) => p.push !== 'subscription.ended' && p.subscription === global)).toBe(false);
        expect(after.some((p) => p.push === 'event' && p.subscription === per)).toBe(true);
        expect(await codeOf(client.call('observe.unsubscribe', { subscription: global }))).toBe('E_NOT_FOUND');
      }));

    it('drops a global subscriber that never reads as slow_consumer', () =>
      withServer(
        async (c) => {
          const driver = await c.connect('driver');
          const s = await newSession(c, driver);
          const slow = await c.connect('slow');
          const { subscription } = (await slow.call('observe.subscribe_all', {})) as { subscription: string };
          slow.pause();
          const chunk = 'x'.repeat(5000); // enough to overflow the kernel socket buffers
          const script = Array.from({ length: 300 }, () => `delta ${chunk}`).join(' | ');
          await driver.call('session.send', { id: s.id, text: `fake: ${script}` });
          await waitFor(() => c.logs.some((l) => l.level === 'warn' && l.msg.includes('slow_consumer')), 5000);
          slow.resume();
          await slow.closed;
          expect(slow.pushes).toContainEqual({ push: 'subscription.ended', subscription, reason: 'slow_consumer' });
        },
        { maxQueuedFrames: 50 },
      ), 20000);

    it('routes events.recent and session.turns', () =>
      withServer(async (c) => {
        const client = await c.connect('caller');
        const s = await newSession(c, client);
        expect(Array.isArray(await client.call('events.recent', {}))).toBe(true);
        expect(Array.isArray(await client.call('session.turns', { id: s.id }))).toBe(true);
        expect(await codeOf(client.call('events.recent', { limit: 0 }))).toBe('E_VALIDATION');
      }));
  });

  it('touches the socket file (lstat, chmod 0600, rm on close) except on win32, where the endpoint is a named pipe', () =>
    withTmpHome(async (home) => {
      const app = createApp(home, {
        runtimes: [new FakeRuntime()],
        config: ConfigSchema.parse({ schema_version: 1, default_harness: 'fake' }),
      });
      const socketPath = home.socketPath();
      const chmod = vi.spyOn(fs, 'chmodSync');
      const rm = vi.spyOn(fs, 'rmSync');
      const lstat = vi.spyOn(fs, 'lstatSync');
      const onSocket = (spy: { mock: { calls: unknown[][] } }): unknown[][] => spy.mock.calls.filter((c) => c[0] === socketPath);
      try {
        for (const platform of ['darwin', 'win32'] as const) {
          chmod.mockClear();
          rm.mockClear();
          lstat.mockClear();
          const server = new SupervisorServer(app, { socketPath, version: 'test', platform });
          await server.listen();
          const client = await TestClient.connect(socketPath);
          expect(server.connections).toBe(1);
          await server.close();
          await client.closed;
          if (platform === 'darwin') {
            // `rmSync` lstats the path too, so only presence is pinned here.
            expect(onSocket(lstat).length).toBeGreaterThan(0);
            expect(onSocket(chmod)).toEqual([[socketPath, 0o600]]);
            expect(onSocket(rm)).toEqual([[socketPath, { force: true }]]);
          } else {
            expect(onSocket(lstat)).toEqual([]);
            expect(onSocket(chmod)).toEqual([]);
            expect(onSocket(rm)).toEqual([]);
          }
        }
      } finally {
        chmod.mockRestore();
        rm.mockRestore();
        lstat.mockRestore();
        await app.shutdown({ force: true });
        app.close();
      }
    }));

  it('creates the socket with mode 0600, replaces a stale socket, and removes it on close', () =>
    withTmpHome(async (home) => {
      const app = createApp(home, {
        runtimes: [new FakeRuntime()],
        config: ConfigSchema.parse({ schema_version: 1, default_harness: 'fake' }),
      });
      const socketPath = home.socketPath();
      try {
        // A stale socket file left by a supervisor that was SIGKILLed.
        const script = `require('node:net').createServer().listen(${JSON.stringify(socketPath)}, () => process.kill(process.pid, 'SIGKILL'))`;
        spawnSync(process.execPath, ['-e', script]);
        expect(fs.lstatSync(socketPath).isSocket()).toBe(true);

        const server = new SupervisorServer(app, { socketPath, version: 'test' });
        await server.listen();
        expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600);
        const client = await TestClient.connect(socketPath);
        expect(server.connections).toBe(1);
        await server.close();
        await client.closed;
        expect(server.connections).toBe(0);
        expect(fs.existsSync(socketPath)).toBe(false);
      } finally {
        await app.shutdown({ force: true });
        app.close();
      }
    }));
});
