import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AndoError } from '@ando/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { AndoHome } from '../src/home.js';
import { loadConfig } from '../src/config.js';
import { withTmpHome } from './helpers/tmp-home.js';

describe('AndoHome', () => {
  it('resolves ANDO_HOME', () => {
    expect(AndoHome.resolve({ ANDO_HOME: '/x/y' }).root).toBe('/x/y');
  });

  it('defaults to ~/.ando', () => {
    expect(AndoHome.resolve({}).root.endsWith(`${path.sep}.ando`)).toBe(true);
  });

  it('init is idempotent', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ando-home-'));
    try {
      const home = new AndoHome(path.join(dir, 'h'));
      expect(home.init().created.length).toBeGreaterThan(0);
      expect(home.init().created).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes a default config that parses', async () => {
    await withTmpHome((home) => {
      expect(loadConfig(home)).toEqual({
        schema_version: 1,
        max_concurrent_sessions: 3,
        worker_idle_timeout_seconds: 900,
        default_harness: 'claude-code',
      });
    });
  });

  it('creates directories with mode 0o700', async () => {
    await withTmpHome((home) => {
      for (const d of [home.root, home.agents, home.sessions, home.run]) {
        expect(statSync(d).mode & 0o777).toBe(0o700);
      }
    });
  });

  it('uses a short tmpdir socket path for long roots', () => {
    const root = path.join('/', 'a'.repeat(118));
    expect(root).toHaveLength(119);
    const home = new AndoHome(root + 'b');
    expect(home.root).toHaveLength(120);
    const uid = process.getuid?.() ?? 'user';
    expect(path.dirname(home.socketPath())).toBe(path.join(os.tmpdir(), `ando-${uid}`));
    expect(path.basename(home.socketPath())).toMatch(/^[0-9a-f]{8}\.sock$/);
    expect(home.socketPath()).toBe(new AndoHome(root + 'b').socketPath());
  });

  it('gives two long roots distinct tmpdir socket paths', () => {
    const a = new AndoHome(path.join('/', 'a'.repeat(118), 'one'));
    const b = new AndoHome(path.join('/', 'a'.repeat(118), 'two'));
    expect(a.socketPath()).not.toBe(b.socketPath());
    expect(path.dirname(a.socketPath())).toBe(path.dirname(b.socketPath()));
  });

  it('keeps the socket under run/ for short roots', () => {
    const home = new AndoHome('/x/y');
    expect(home.socketPath()).toBe('/x/y/run/supervisor.sock');
  });
});

describe('AndoHome.socketPath(platform)', () => {
  const longRoot = path.join('/', 'a'.repeat(118), 'b');

  it('is a named pipe keyed by the root on win32', () => {
    const one = new AndoHome(String.raw`C:\Users\me\.ando`).socketPath('win32');
    const two = new AndoHome(String.raw`C:\Users\you\.ando`).socketPath('win32');
    expect(one.startsWith('\\\\.\\pipe\\ando-')).toBe(true);
    expect(one).toMatch(/^\\\\\.\\pipe\\ando-[0-9a-f]{16}$/);
    expect(one).not.toBe(two);
    expect(one).toBe(new AndoHome(String.raw`C:\Users\me\.ando`).socketPath('win32'));
  });

  it('stays a named pipe on win32 for a long root (no tmpdir fallback)', () => {
    const pipe = new AndoHome(longRoot).socketPath('win32');
    expect(pipe).toMatch(/^\\\\\.\\pipe\\ando-[0-9a-f]{16}$/);
    expect(pipe).not.toBe(new AndoHome('/x/y').socketPath('win32'));
  });

  it('is unchanged on darwin: run/ for a short root, the tmpdir fallback for a long one', () => {
    expect(new AndoHome('/x/y').socketPath('darwin')).toBe(path.join('/x/y', 'run', 'supervisor.sock'));
    const long = new AndoHome(longRoot).socketPath('darwin');
    expect(path.dirname(long)).toBe(path.join(os.tmpdir(), `ando-${process.getuid?.() ?? 'user'}`));
    expect(path.basename(long)).toMatch(/^[0-9a-f]{8}\.sock$/);
    expect(long).toBe(new AndoHome(longRoot).socketPath());
  });
});

describe('long-root socket dir', () => {
  const origTmp = process.env['TMPDIR'];
  const dirs: string[] = [];
  afterEach(() => {
    if (origTmp === undefined) delete process.env['TMPDIR'];
    else process.env['TMPDIR'] = origTmp;
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function setup(): { home: AndoHome; tmp: string } {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'ando-tmpdir-'));
    dirs.push(tmp);
    process.env['TMPDIR'] = tmp;
    return { home: new AndoHome(path.join(tmp, 'r'.repeat(100))), tmp };
  }

  it('creates the socket dir (0o700) and lists it in created', () => {
    const { home } = setup();
    const sockDir = path.dirname(home.socketPath());
    expect(home.init().created).toContain(sockDir);
    expect(statSync(sockDir).mode & 0o777).toBe(0o700);
  });

  it('tightens a pre-existing permissive socket dir we own', () => {
    const { home } = setup();
    const sockDir = path.dirname(home.socketPath());
    mkdirSync(sockDir, { recursive: true });
    chmodSync(sockDir, 0o755);
    expect(home.init().created).not.toContain(sockDir);
    expect(statSync(sockDir).mode & 0o777).toBe(0o700);
  });

  it('rejects a socket path that is not a directory', () => {
    const { home } = setup();
    const sockDir = path.dirname(home.socketPath());
    mkdirSync(path.dirname(sockDir), { recursive: true });
    writeFileSync(sockDir, '');
    expect(() => home.init()).toThrow(AndoError);
  });
});
