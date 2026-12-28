import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AndoHome } from '@ando/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DesktopModel } from '../src/model/model.js';
import { stubNative } from './helpers/stub-native.js';

/*
 * The Windows check: a supervisor started by the real CLI listens on a named pipe; the CLI
 * creates an agent and a session over it; a `DesktopModel` connects through the Node transport over the same pipe and
 * lists them. Runs only on Windows after `pnpm build`; skipped everywhere else.
 */

const CLI = fileURLToPath(new URL('../../cli/bin/ando.js', import.meta.url));
const CLI_TIMEOUT_MS = 60_000;

describe.skipIf(process.platform !== 'win32')('windows spike: named pipe end to end', { timeout: 120_000 }, () => {
  let dir = '';
  let home = '';
  let model: DesktopModel | null = null;
  let started = false;

  /**
   * Runs the CLI with `--home` and `--json`; returns its parsed stdout. Output goes to files, not pipes: the
   * supervisor `server start` spawns inherits the CLI's inheritable handles on Windows, and a pipe it held open would
   * keep `spawnSync` waiting until the supervisor exits.
   */
  const ando = (args: string[]): unknown => {
    const out = path.join(dir, 'cli.out');
    const err = path.join(dir, 'cli.err');
    const outFd = openSync(out, 'w');
    const errFd = openSync(err, 'w');
    let res: ReturnType<typeof spawnSync>;
    try {
      res = spawnSync(process.execPath, [CLI, '--home', home, '--json', ...args], {
        env: { ...process.env, ANDO_ENABLE_FAKE_RUNTIME: '1' },
        stdio: ['ignore', outFd, errFd],
        timeout: CLI_TIMEOUT_MS,
      });
    } finally {
      closeSync(outFd);
      closeSync(errFd);
    }
    const stdout = readFileSync(out, 'utf8');
    if (res.status !== 0) {
      throw new Error(`ando ${args.join(' ')} exited ${String(res.status)} (${String(res.error ?? '')}): ${readFileSync(err, 'utf8')}${stdout}`);
    }
    return JSON.parse(stdout) as unknown;
  };

  // Hooks get their own timeouts: the describe's `timeout` covers only the tests.
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'ando-winspike-'));
    home = path.join(dir, 'home');
    const ws = path.join(dir, 'ws');
    mkdirSync(ws, { recursive: true });
    const agentFile = path.join(dir, 'spike.yaml');
    writeFileSync(agentFile, 'schema_version: 1\nname: spike\nsystem_prompt: You help.\nmodel:\n  default: claude-sonnet-5-5\n');

    // Before the call: a `server start` that times out leaves its detached supervisor running, and teardown must
    // still stop it.
    started = true;
    ando(['server', 'start']);
    ando(['agent', 'create', 'spike', '--from', agentFile]);
    ando(['session', 'create', '--agent', 'spike', '--task', 'say hi', '--workspace', ws, '--harness', 'fake']);
  }, 120_000);

  // Each step runs even when an earlier one failed; the first failure is rethrown once all of them have run.
  afterAll(async () => {
    const failures: unknown[] = [];
    try {
      await model?.stop();
    } catch (err) {
      failures.push(err);
    }
    if (started) {
      // The supervisor removes `run/ready` as it exits.
      const ready = path.join(home, 'run', 'ready');
      try {
        ando(['server', 'stop', '--force']);
        const deadline = Date.now() + 10_000;
        while (existsSync(ready) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      } catch (err) {
        // With no supervisor up (a failed start) `server stop` fails harmlessly and never autostarts: not a failure.
        if (existsSync(ready)) failures.push(err);
      }
    }
    try {
      if (dir !== '') rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (err) {
      failures.push(err);
    }
    if (failures.length > 0) throw failures[0];
  }, 60_000);

  it('the supervisor listens on a named pipe keyed by the home', () => {
    const ready = JSON.parse(readFileSync(path.join(home, 'run', 'ready'), 'utf8')) as { socket: string };
    expect(ready.socket).toBe(new AndoHome(home).socketPath());
    expect(ready.socket.startsWith('\\\\.\\pipe\\ando-')).toBe(true);
  });

  it('a DesktopModel connects over the pipe and lists the agent and the session', async () => {
    const socketPath = new AndoHome(home).socketPath();
    model = new DesktopModel({ native: stubNative({ home, socketPath }), home, pollMs: 60_000 });
    await model.start();
    const snap = model.getSnapshot();
    expect(snap.connection.status, JSON.stringify(snap.connection)).toBe('connected');
    expect(snap.socketPath).toBe(socketPath);
    expect(snap.agents.length).toBe(1);
    expect(snap.sessions.length).toBe(1);
  });
});
