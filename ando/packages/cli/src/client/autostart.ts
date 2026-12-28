import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import type { AndoHome } from '@ando/core';
import { AndoError } from '@ando/protocol';
import { isAlive, readLockPid, readPid } from '@ando/supervisor';

const POLL_MS = 100;
const LOG_TAIL_LINES = 20;

type Probe = 'ok' | 'refused' | 'missing';

/** One quick connect: resolves on `connect` (then drops the socket), classifies refused/missing, rejects otherwise. */
export function probeSocket(socketPath: string): Promise<Probe> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(socketPath);
    sock.once('connect', () => {
      sock.destroy();
      resolve('ok');
    });
    sock.once('error', (err: NodeJS.ErrnoException) => {
      sock.destroy();
      if (err.code === 'ECONNREFUSED') resolve('refused');
      else if (err.code === 'ENOENT') resolve('missing');
      else {
        reject(
          new AndoError('E_SERVER_UNAVAILABLE', `cannot connect to ${socketPath}: ${err.message}`, {
            socket: socketPath,
            ...(err.code === undefined ? {} : { errno: err.code }),
          }),
        );
      }
    });
  });
}

const logFile = (home: AndoHome): string => path.join(home.logs, 'supervisor.log');

function logTail(home: AndoHome): string[] {
  try {
    const lines = fs.readFileSync(logFile(home), 'utf8').split('\n').filter((l) => l !== '');
    return lines.slice(-LOG_TAIL_LINES);
  } catch {
    return [];
  }
}

function lockHolderAlive(home: AndoHome): boolean {
  return [readPid(home), readLockPid(home)].some((pid) => pid !== null && isAlive(pid));
}

function spawnSupervisor(home: AndoHome): { exited: () => { code: number | null; signal: string | null } | null } {
  const bin = createRequire(import.meta.url).resolve('@ando/supervisor/bin/ando-supervisor.js');
  fs.mkdirSync(home.logs, { recursive: true, mode: 0o700 });
  const logFd = fs.openSync(logFile(home), 'a', 0o600);
  let exit: { code: number | null; signal: string | null } | null = null;
  try {
    const child = spawn(process.execPath, [bin], {
      detached: true,
      cwd: home.root,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env, ANDO_HOME: home.root },
    });
    child.once('error', (err) => {
      exit = { code: null, signal: err.message };
    });
    child.once('exit', (code, signal) => {
      exit = { code, signal };
    });
    child.unref();
  } finally {
    fs.closeSync(logFd);
  }
  return { exited: () => exit };
}

/**
 * Makes sure a supervisor is answering on `home.socketPath()`. A stale socket (refused, no live pid) is removed.
 * Without `autostart` a missing supervisor is E_SERVER_UNAVAILABLE; with it, the supervisor bin is spawned
 * detached and polled (ready file + connect, every 100 ms) until `timeoutMs`.
 */
export async function ensureSupervisor(home: AndoHome, opts: { autostart: boolean; timeoutMs: number }): Promise<void> {
  const socketPath = home.socketPath();
  const first = await probeSocket(socketPath);
  if (first === 'ok') return;
  // A stale Unix socket file is removed; a Windows named pipe vanishes with its server.
  if (first === 'refused' && process.platform !== 'win32' && !lockHolderAlive(home)) fs.rmSync(socketPath, { force: true });
  if (!opts.autostart) {
    throw new AndoError('E_SERVER_UNAVAILABLE', 'supervisor is not running', { hint: 'ando server start' });
  }
  home.init();
  const child = spawnSupervisor(home);
  const readyFile = path.join(home.run, 'ready');
  const deadline = Date.now() + opts.timeoutMs;
  for (;;) {
    if (fs.existsSync(readyFile) && (await probeSocket(socketPath).catch(() => 'missing' as const)) === 'ok') return;
    const exited = child.exited();
    // Our child is gone and no other supervisor holds the lock: nothing is going to come up.
    if (exited !== null && !lockHolderAlive(home)) {
      throw new AndoError('E_SERVER_UNAVAILABLE', 'supervisor exited during startup', {
        exit_code: exited.code,
        signal: exited.signal,
        log: logFile(home),
        log_tail: logTail(home),
      });
    }
    if (Date.now() >= deadline) {
      throw new AndoError('E_SERVER_UNAVAILABLE', `supervisor did not become ready within ${opts.timeoutMs} ms`, {
        log: logFile(home),
        log_tail: logTail(home),
      });
    }
    await new Promise((r) => setTimeout(r, Math.min(POLL_MS, Math.max(1, deadline - Date.now()))));
  }
}
