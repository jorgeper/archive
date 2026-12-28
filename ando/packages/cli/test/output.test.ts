import { PassThrough } from 'node:stream';
import { AndoError } from '@ando/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExitSignal, exitWith } from '../src/errors.js';
import { Output } from '../src/output.js';
import { type Harness, runCli, startHarness } from './helpers/cli-harness.js';
import { withTmpHome } from './helpers/tmp-home.js';

describe('output contract', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('--json: stdout of agent list parses and stderr is empty', async () => {
    const r = await h.runCli(['agent', 'list', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([]);
    expect(r.stderr).toBe('');
  });

  it('--json errors are one JSON line on stderr, nothing on stdout', async () => {
    const r = await h.runCli(['agent', 'show', 'nope', '--json']);
    expect(r.code).toBe(3);
    expect(r.stdout).toBe('');
    const e = JSON.parse(r.stderr.trim()) as { error: { code: string; message: string } };
    expect(e.error.code).toBe('E_NOT_FOUND');
  });

  it('E_AUTH_REQUIRED prints its login instructions as the hint and exits 7', () => {
    const stderr = new PassThrough();
    const out = new Output({ json: false, stdout: new PassThrough(), stderr, color: false });
    const err = new AndoError('E_AUTH_REQUIRED', 'Claude runtime is not logged in', {
      instructions: 'Run `claude login` to sign in.',
      source: 'none',
    });
    let code: number | undefined;
    try {
      exitWith(err, out);
    } catch (e) {
      code = (e as ExitSignal).code;
    }
    expect(code).toBe(7);
    expect(String(stderr.read())).toBe('error[E_AUTH_REQUIRED]: Claude runtime is not logged in\nhint: Run `claude login` to sign in.\n');
  });

  it('--help exits 0 and lists the commands', async () => {
    const r = await h.runCli(['--help']);
    expect(r.code).toBe(0);
    for (const c of ['init', 'server', 'agent', 'auth']) expect(r.stdout).toContain(c);
  });

  it('bare ando prints the banner and help', async () => {
    const r = await h.runCli([]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('local-first agent sessions');
    expect(r.stdout).toContain('Usage');
  });

  it('bare ando --json: help on stderr, nothing on stdout, exit 2', async () => {
    const r = await h.runCli(['--json']);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('Usage');
    expect(r.stderr).not.toContain('local-first agent sessions');
  });

  it('server status reports the in-process supervisor', async () => {
    const r = await h.runCli(['server', 'status', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ pid: process.pid, version: 'test', home: h.home.root });
    const human = await h.runCli(['server', 'status']);
    expect(human.stdout).toContain(String(process.pid));
  });

  it('server start with a running supervisor reports it without spawning', async () => {
    const r = await h.runCli(['server', 'start', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ pid: process.pid, started: false });
  });

  it('auth status uses default_harness from config (fake)', async () => {
    const r = await h.runCli(['auth', 'status', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ runtime: 'fake', logged_in: true });
    const human = await h.runCli(['auth', 'status']);
    expect(human.stdout).toContain('fake@example.invalid');
    expect(human.stdout).toContain('API keys');
    expect(human.stdout).not.toMatch(/\u001b\[/);
  });

  it('auth setup prints both options with exact commands, no network', () =>
    withTmpHome(async (home) => {
      const r = await runCli(['auth', 'setup', '--no-autostart'], { home });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('claude login');
      expect(r.stdout).toContain('export ANTHROPIC_API_KEY=');
      expect(r.stdout).not.toMatch(/\u001b\[/);
    }));

  it('--no-autostart with no server: exit 6, E_SERVER_UNAVAILABLE with the hint', () =>
    withTmpHome(async (home) => {
      const r = await runCli(['agent', 'list', '--no-autostart'], { home });
      expect(r.code).toBe(6);
      expect(r.stderr).toContain('E_SERVER_UNAVAILABLE');
      expect(r.stderr).toContain('hint: ando server start');
    }));

  it('server status never autostarts', () =>
    withTmpHome(async (home) => {
      const r = await runCli(['server', 'status'], { home });
      expect(r.code).toBe(6);
      expect(r.stderr).toContain('hint: ando server start');
    }));
});
