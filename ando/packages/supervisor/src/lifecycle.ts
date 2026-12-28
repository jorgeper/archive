import fs from 'node:fs';
import path from 'node:path';
import { type AndoApp, type AndoHome, type RuntimeAdapter, createApp, nowIso, writeFileAtomic } from '@ando/core';
import { AndoError } from '@ando/protocol';
import { ClaudeRuntime } from '@ando/runtime-claude';
import { FakeRuntime } from '@ando/runtime-fake';
import type { LogFn, LogLevel } from './router.js';
import { SupervisorServer } from './server.js';

export type SupervisorLog = { log: LogFn; close: () => void };

export type RunSupervisorOptions = {
  home: AndoHome;
  version: string;
  /** Defaults to `defaultRuntimes(process.env)`: the Claude runtime, plus the fake one when `ANDO_ENABLE_FAKE_RUNTIME=1`. */
  runtimes?: RuntimeAdapter[];
  /** Called after a stop (signal or `server.stop`) has closed everything (default `process.exit`). */
  exit?: (code: number) => void;
  /** A log the caller owns (left open by `close`); by default `logs/supervisor.log` is opened and closed here. */
  log?: LogFn;
};

export type RunningSupervisor = {
  app: AndoApp;
  server: SupervisorServer;
  log: LogFn;
  /** Idempotent: server close → force shutdown → app close → removes ready, pid, lock. Does not exit. */
  close: () => Promise<void>;
};

/**
 * The runtimes a real supervisor registers: `ClaudeRuntime` (with `env` as its worker env) always, and
 * `FakeRuntime` only when `ANDO_ENABLE_FAKE_RUNTIME=1` (tests and demos), so a stray `harness: fake` is rejected.
 */
export function defaultRuntimes(env: NodeJS.ProcessEnv): RuntimeAdapter[] {
  const runtimes: RuntimeAdapter[] = [new ClaudeRuntime({ env })];
  if (env['ANDO_ENABLE_FAKE_RUNTIME'] === '1') runtimes.push(new FakeRuntime());
  return runtimes;
}

const lockPath = (home: AndoHome): string => path.join(home.run, 'supervisor.lock');
const pidPath = (home: AndoHome): string => path.join(home.run, 'supervisor.pid');
export const readyPath = (home: AndoHome): string => path.join(home.run, 'ready');
export const logPath = (home: AndoHome): string => path.join(home.logs, 'supervisor.log');

const debug = (): boolean => process.env['ANDO_DEBUG'] === '1';
const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** True when a process with this pid exists (EPERM: it exists but belongs to someone else). */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function parsePid(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const pid = Number(t);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

function readPidFile(file: string): number | null {
  try {
    return parsePid(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** The pid recorded in `run/supervisor.pid`, or null when missing or unreadable as a pid. */
export function readPid(home: AndoHome): number | null {
  return readPidFile(pidPath(home));
}

/** The pid recorded in `run/supervisor.lock`, or null when missing, empty, or unreadable as a pid. */
export function readLockPid(home: AndoHome): number | null {
  return readPidFile(lockPath(home));
}

/** The pid inside `run/ready`, or null when missing or malformed. */
function readReadyPid(home: AndoHome): number | null {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(readyPath(home), 'utf8'));
    const pid = typeof v === 'object' && v !== null ? (v as Record<string, unknown>)['pid'] : undefined;
    return typeof pid === 'number' ? pid : null;
  } catch {
    return null;
  }
}

function removeIfPresent(file: string): void {
  try {
    fs.unlinkSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/**
 * Append-only JSON-lines log. Entries carry method names and ids only, never request params or event
 * payloads; a `stack` in `data` is dropped unless `ANDO_DEBUG=1`. Write failures are swallowed.
 */
export function openSupervisorLog(home: AndoHome): SupervisorLog {
  fs.mkdirSync(home.logs, { recursive: true, mode: 0o700 });
  let fd: number | null = fs.openSync(logPath(home), 'a', 0o600);
  const log: LogFn = (level: LogLevel, msg: string, data?: unknown) => {
    if (fd === null) return;
    let payload = data;
    if (!debug() && typeof data === 'object' && data !== null && !Array.isArray(data) && 'stack' in data) {
      const { stack: _stack, ...rest } = data as Record<string, unknown>;
      payload = rest;
    }
    const entry = payload === undefined ? { ts: nowIso(), level, msg } : { ts: nowIso(), level, msg, data: payload };
    try {
      fs.writeSync(fd, `${JSON.stringify(entry)}\n`);
    } catch {
      // logging must never take the supervisor down
    }
  };
  return {
    log,
    close: () => {
      if (fd === null) return;
      const f = fd;
      fd = null;
      try {
        fs.closeSync(f);
      } catch {
        // already closed
      }
    },
  };
}

/** A lock without a readable pid this young may be mid-acquisition (created, pid not yet written): live. */
export const FRESH_LOCK_MS = 2000;
/** Bounded retries of the `wx` open after a reclaim or a lock that vanished under us. */
const LOCK_ATTEMPTS = 3;

/** Which file a starter judged: its identity, so a reclaim can tell whether the path still holds that file. */
export type LockObservation = { dev: number; ino: number; pid: number | null; mtimeMs: number };

/** Reads the lock through one fd (content and identity of the same file), or null when it does not exist. */
export function observeLock(lockFile: string): LockObservation | null {
  let fd: number;
  try {
    fd = fs.openSync(lockFile, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    const st = fs.fstatSync(fd);
    return { dev: st.dev, ino: st.ino, pid: parsePid(fs.readFileSync(fd, 'utf8')), mtimeMs: st.mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Atomically moves the stale lock `observed` out of the way; true only for the one caller that moved exactly
 * that file. The lock path is never unlinked: it is renamed to `<lock>.stale-<pid>`, so of two starters racing
 * on the same stale lock only one rename can take it (the other gets ENOENT). A rename that instead caught a
 * different file (a starter that already re-created the lock) is put back with `link` (which never overwrites)
 * and reported as lost. The winner then creates the lock with `wx` as usual.
 */
export function tryReclaimStale(lockFile: string, observed: Pick<LockObservation, 'dev' | 'ino'>): boolean {
  const aside = `${lockFile}.stale-${process.pid}`;
  try {
    fs.renameSync(lockFile, aside);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  let moved: fs.Stats | null = null;
  try {
    moved = fs.statSync(aside);
  } catch {
    // vanished: nothing to restore
  }
  if (moved !== null && moved.dev === observed.dev && moved.ino === observed.ino) {
    fs.rmSync(aside, { force: true });
    return true;
  }
  if (moved !== null) {
    try {
      fs.linkSync(aside, lockFile);
    } catch {
      // EEXIST: yet another starter holds the path now; the caller's `wx` will see it and back off
    }
  }
  fs.rmSync(aside, { force: true });
  return false;
}

/**
 * Creates `run/supervisor.lock` exclusively. An existing lock is live when its pid is alive, or when it has no
 * readable pid but was modified within `FRESH_LOCK_MS` (another starter between `open` and `write`). Otherwise
 * it is stale and reclaimed with `tryReclaimStale`. Once the lock is ours, a leftover `ready` is removed (any
 * ready present while we hold the lock is stale; the pid file is rewritten right after).
 */
function acquireLock(home: AndoHome, log: LogFn): void {
  const file = lockPath(home);
  const giveUp = (): AndoError => new AndoError('E_CONFLICT', 'could not acquire the supervisor lock', { path: file });
  for (let attempt = 1; ; attempt += 1) {
    let fd: number;
    try {
      fd = fs.openSync(file, 'wx', 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const seen = observeLock(file);
      if (seen === null) {
        // Released between our open and read: try again, removing nothing.
        if (attempt >= LOCK_ATTEMPTS) throw giveUp();
        continue;
      }
      if (seen.pid !== null && isAlive(seen.pid)) {
        throw new AndoError('E_CONFLICT', `supervisor already running (pid ${seen.pid})`, { pid: seen.pid });
      }
      if (seen.pid === null && Date.now() - seen.mtimeMs < FRESH_LOCK_MS) {
        throw new AndoError('E_CONFLICT', 'supervisor lock is being acquired by another process', { pid: null });
      }
      if (attempt >= LOCK_ATTEMPTS) throw giveUp();
      if (tryReclaimStale(file, seen)) log('warn', 'reclaimed stale supervisor lock', { stale_pid: seen.pid });
      continue;
    }
    try {
      fs.writeSync(fd, `${process.pid}\n`);
    } finally {
      fs.closeSync(fd);
    }
    removeIfPresent(readyPath(home));
    return;
  }
}

/**
 * Runs one supervisor on `home`: lock → pid → app → startup reconciliation → listen → ready (written last).
 * SIGTERM/SIGINT stop gracefully; with live sessions the first is refused (logged) and a second forces.
 */
export async function runSupervisor(opts: RunSupervisorOptions): Promise<RunningSupervisor> {
  const { home, version } = opts;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  home.init();
  const ownedLog = opts.log === undefined ? openSupervisorLog(home) : null;
  const log: LogFn = opts.log ?? ownedLog?.log ?? (() => {});

  try {
    acquireLock(home, log);
  } catch (err) {
    ownedLog?.close();
    throw err;
  }

  let app: AndoApp | null = null;
  let server: SupervisorServer | null = null;
  let closing: Promise<void> | null = null;
  let signalling = false;
  let forceNext = false;

  /** Removes ready, pid and lock, each only while it still names this process; another owner's file is kept. */
  const removeRunFiles = (): void => {
    const files: Array<[string, () => number | null]> = [
      [readyPath(home), () => readReadyPid(home)],
      [pidPath(home), () => readPid(home)],
      [lockPath(home), () => readLockPid(home)],
    ];
    for (const [f, owner] of files) {
      try {
        if (!fs.existsSync(f)) continue;
        const pid = owner();
        if (pid !== process.pid) {
          log('warn', `leaving ${f}: it belongs to pid ${String(pid)}, not this supervisor`, { file: f, pid });
          continue;
        }
        removeIfPresent(f);
      } catch (err) {
        log('error', `cannot remove ${f}: ${errMessage(err)}`);
      }
    }
  };

  const close = (): Promise<void> => {
    closing ??= (async () => {
      process.off('SIGTERM', onSignal);
      process.off('SIGINT', onSignal);
      try {
        if (server !== null) await server.close();
        if (app !== null) {
          await app.shutdown({ force: true });
          app.close();
        }
      } finally {
        removeRunFiles();
        log('info', 'supervisor stopped', { pid: process.pid });
        ownedLog?.close();
      }
    })();
    return closing;
  };

  const stopAndExit = (code: number): void => {
    close().then(
      () => exit(code),
      (err: unknown) => {
        log('error', `close failed: ${errMessage(err)}`);
        exit(70);
      },
    );
  };

  function onSignal(signal: NodeJS.Signals): void {
    if (signalling || closing !== null || app === null) return;
    signalling = true;
    const force = forceNext;
    log('info', `received ${signal}`, { signal, force });
    app.shutdown({ force }).then(
      () => stopAndExit(0),
      (err: unknown) => {
        signalling = false;
        if (err instanceof AndoError && err.code === 'E_BUSY') {
          forceNext = true;
          log('warn', `shutdown refused: live sessions; send ${signal} again to force`, {
            live_sessions: err.details?.['live_sessions'],
          });
          return;
        }
        log('error', `shutdown failed: ${errMessage(err)}`);
        stopAndExit(70);
      },
    );
  }

  try {
    fs.writeFileSync(pidPath(home), `${process.pid}\n`, { mode: 0o600 });
    const onError = (err: unknown, context: string): void => {
      const data: Record<string, unknown> = { context, message: errMessage(err) };
      if (debug() && err instanceof Error && err.stack !== undefined) data['stack'] = err.stack;
      log('error', `${context}: ${errMessage(err)}`, data);
    };
    app = createApp(home, {
      runtimes: opts.runtimes ?? defaultRuntimes(process.env),
      version,
      onError,
      clientCount: () => server?.connections ?? 0,
      onStopRequested: () => {
        log('info', 'server.stop accepted');
        // Let the `server.stop` response frame be written before the connections are torn down.
        setImmediate(() => stopAndExit(0));
      },
    });
    const { recovered } = app.runner.reconcileOnStartup();
    log('info', 'startup reconciliation done', { recovered });
    const socketPath = home.socketPath();
    server = new SupervisorServer(app, { socketPath, version, log });
    await server.listen();
    process.on('SIGTERM', onSignal);
    process.on('SIGINT', onSignal);
    writeFileAtomic(
      readyPath(home),
      `${JSON.stringify({ socket: socketPath, pid: process.pid, version, started_at: nowIso() })}\n`,
      0o600,
    );
    log('info', 'supervisor ready', { pid: process.pid, version });
  } catch (err) {
    log('error', `startup failed: ${errMessage(err)}`);
    await close().catch(() => {});
    throw err;
  }

  return { app, server, log, close };
}
