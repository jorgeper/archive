import { type AndoHome } from '@ando/core';
import { AndoError } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { defaultRuntimes, runSupervisor } from '../src/lifecycle.js';
import { TestClient } from './helpers/client.js';
import { withTmpHome } from './helpers/tmp-home.js';

// The env is passed to `defaultRuntimes` rather than set on `process.env`, so nothing leaks into other tests.
const BAD_BINARY = { ANDO_CLAUDE_BINARY: '/nonexistent' };

async function withRuntimes(env: NodeJS.ProcessEnv, fn: (client: TestClient) => Promise<void>): Promise<void> {
  await withTmpHome(async (home: AndoHome) => {
    const sup = await runSupervisor({ home, version: 'runtimes-test', runtimes: defaultRuntimes(env), exit: () => {} });
    const client = await TestClient.connect(home.socketPath(), 'runtimes-test');
    try {
      await fn(client);
    } finally {
      client.end();
      await sup.close();
    }
  });
}

describe('defaultRuntimes', () => {
  it('registers claude-code always and fake only when ANDO_ENABLE_FAKE_RUNTIME=1', () => {
    expect(defaultRuntimes({}).map((r) => r.name)).toEqual(['claude-code']);
    expect(defaultRuntimes({ ANDO_ENABLE_FAKE_RUNTIME: '0' }).map((r) => r.name)).toEqual(['claude-code']);
    expect(defaultRuntimes({ ANDO_ENABLE_FAKE_RUNTIME: '1' }).map((r) => r.name)).toEqual(['claude-code', 'fake']);
  });

  it('without ANDO_ENABLE_FAKE_RUNTIME, auth.status for the fake harness is E_UNSUPPORTED', () =>
    withRuntimes({ ...process.env, ANDO_ENABLE_FAKE_RUNTIME: undefined, ...BAD_BINARY }, async (client) => {
      const err = await client.call('auth.status', { harness: 'fake' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AndoError);
      expect(err).toMatchObject({ code: 'E_UNSUPPORTED' });
    }));

  it('with ANDO_ENABLE_FAKE_RUNTIME=1, auth.status for the fake harness is ok', () =>
    withRuntimes({ ...process.env, ANDO_ENABLE_FAKE_RUNTIME: '1', ...BAD_BINARY }, async (client) => {
      const res = (await client.call('auth.status', { harness: 'fake' })) as Record<string, unknown>;
      expect(typeof res['logged_in']).toBe('boolean');
    }));

  it('auth.status for claude-code with a missing binary reports logged out with instructions, without throwing', () =>
    withRuntimes({ ...process.env, ANDO_ENABLE_FAKE_RUNTIME: '1', ...BAD_BINARY }, async (client) => {
      const res = (await client.call('auth.status', { harness: 'claude-code' })) as Record<string, unknown>;
      expect(res['logged_in']).toBe(false);
      expect(typeof res['instructions']).toBe('string');
    }));
});
