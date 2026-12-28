import fs from 'node:fs';
import path from 'node:path';
import { claudeAuthStatus, resolveClaudeBinary } from '../src/index.js';
import { makeTmpDir } from './fixtures.js';

const LOGIN_HINT = 'Run `claude login` (or `ando auth setup`) to sign in with your Claude subscription.';

let tmp: string;
beforeEach(() => {
  tmp = makeTmpDir();
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Writes an executable fake `claude` that prints `stdout` for `auth status` and exits with `code`. */
function fakeBinary(stdout: string, code = 0, extra = ''): string {
  const file = path.join(tmp, 'claude');
  fs.writeFileSync(file, `#!/bin/sh\n[ "$1 $2" = "auth status" ] || exit 64\n${extra}cat <<'JSON'\n${stdout}\nJSON\nexit ${code}\n`, { mode: 0o755 });
  return file;
}

describe('resolveClaudeBinary', () => {
  it('honours ANDO_CLAUDE_BINARY when it points at an existing file', () => {
    const bin = fakeBinary('{}');
    expect(resolveClaudeBinary({ ANDO_CLAUDE_BINARY: bin })).toBe(bin);
  });

  it('returns null when ANDO_CLAUDE_BINARY points at a missing file', () => {
    expect(resolveClaudeBinary({ ANDO_CLAUDE_BINARY: path.join(tmp, 'missing-claude') })).toBeNull();
  });

  it('resolves the bundled binary to an existing file or returns null', () => {
    const resolved = resolveClaudeBinary({});
    expect(resolved === null || fs.existsSync(resolved)).toBe(true);
  });
});

describe('claudeAuthStatus', () => {
  it('maps a logged-in probe', async () => {
    const bin = fakeBinary(
      JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', planTier: 'max_20x', loginExpiresAt: '2027-01-01T00:00:00.000Z' }),
    );
    expect(await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin })).toEqual({
      runtime: 'claude-code',
      logged_in: true,
      source: 'claude.ai',
      account: null,
      plan: 'max_20x',
      expires_at: '2027-01-01T00:00:00.000Z',
      instructions: '',
    });
  });

  it('maps a logged-out probe', async () => {
    const bin = fakeBinary(JSON.stringify({ loggedIn: false }));
    expect(await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin })).toEqual({
      runtime: 'claude-code',
      logged_in: false,
      source: 'none',
      account: null,
      plan: null,
      expires_at: null,
      instructions: LOGIN_HINT,
    });
  });

  it('maps a logged-out probe that exits non-zero', async () => {
    const bin = fakeBinary(JSON.stringify({ loggedIn: false }), 1);
    const status = await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin });
    expect(status.logged_in).toBe(false);
    expect(status.source).not.toBe('unavailable');
    expect(status.source).toBe('none');
    expect(status.instructions).toBe(LOGIN_HINT);
  });

  it('falls back to subscriptionType for the plan', async () => {
    const bin = fakeBinary(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }));
    expect((await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin })).plan).toBe('pro');
  });

  it.each([
    ['non-JSON output', () => fakeBinary('not json at all')],
    ['empty output', () => fakeBinary('')],
    ['a non-zero exit without JSON', () => fakeBinary('boom', 3)],
    ['a missing binary', () => '/nonexistent/ando-rc/claude'],
  ])('reports unavailable on %s', async (_label, make) => {
    const status = await claudeAuthStatus({ ANDO_CLAUDE_BINARY: make() });
    expect(status).toMatchObject({ runtime: 'claude-code', logged_in: false, source: 'unavailable', account: null, plan: null, expires_at: null });
    expect(status.instructions).toContain(LOGIN_HINT);
    expect(status.instructions.length).toBeGreaterThan(LOGIN_HINT.length);
  });

  it('reports unavailable on timeout', async () => {
    const bin = fakeBinary(JSON.stringify({ loggedIn: true }), 0, 'exec sleep 5\n');
    const status = await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin }, 200);
    expect(status.source).toBe('unavailable');
    expect(status.instructions).toMatch(/timed out after 200 ms/);
  });

  it('times out promptly when the binary ignores SIGTERM', async () => {
    const bin = fakeBinary(JSON.stringify({ loggedIn: true }), 0, "trap '' TERM\nexec sleep 5\n");
    const started = Date.now();
    const status = await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin }, 200);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(status.source).toBe('unavailable');
    expect(status.instructions).toMatch(/timed out after 200 ms/);
  });

  it('reports oversized output as too large, not as a timeout', async () => {
    const bin = fakeBinary('', 0, "head -c 2000000 /dev/zero | tr '\\0' a\n");
    const status = await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin });
    expect(status.source).toBe('unavailable');
    expect(status.instructions).toMatch(/output too large/);
  });

  it('never puts the binary stderr into the instructions', async () => {
    const bin = fakeBinary('', 0, 'echo stderr-detail-789 >&2\nkill -9 $$\n');
    const status = await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin });
    expect(status.source).toBe('unavailable');
    expect(status.instructions).not.toContain('stderr-detail-789');
    expect(status.instructions).toContain('SIGKILL');
  });

  it('keeps the status when loginExpiresAt is an out-of-range number', async () => {
    const bin = fakeBinary(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', loginExpiresAt: 1e20 }));
    expect(await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin })).toMatchObject({ logged_in: true, source: 'claude.ai', expires_at: null });
  });

  it('converts an epoch-millisecond loginExpiresAt to ISO', async () => {
    const bin = fakeBinary(JSON.stringify({ loggedIn: true, loginExpiresAt: Date.UTC(2027, 0, 1) }));
    expect((await claudeAuthStatus({ ANDO_CLAUDE_BINARY: bin })).expires_at).toBe('2027-01-01T00:00:00.000Z');
  });
});
