import fs from 'node:fs';
import path from 'node:path';
import type { SessionRecord } from '@ando/protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';

describe('ando server stop', () => {
  let h: Harness;
  let client: Client;
  beforeAll(async () => {
    h = await startHarness();
    client = await Client.connect(h.home, { autostart: false, clientName: 'server-test' });
  });
  afterAll(async () => {
    client.close();
    await h.close();
  });

  it('with a live session: exit 4, E_BUSY with the live count and the --force hint', async () => {
    const ws = path.join(h.home.root, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    await client.call('agent.create', {
      definition: { schema_version: 1, name: 'a1', system_prompt: 'You help.', model: { default: 'claude-sonnet-5-5' } },
    });
    const s = await client.call<SessionRecord>('session.create', {
      agent: 'a1',
      task: 'test',
      workspace: ws,
      allow_shared_workspace: true,
      harness: 'fake',
    });
    await client.call('session.send', { id: s.id, text: 'fake: wait_ms 5000' });
    const r = await h.runCli(['server', 'stop']);
    expect(r.code).toBe(4);
    expect(r.stderr).toContain('E_BUSY');
    expect(r.stderr).toContain('1 live session(s)');
    expect(r.stderr).toContain('--force');
    expect(r.stdout).toBe('');
  });

  it('status shows max concurrent sessions and default harness', async () => {
    const r = await h.runCli(['server', 'status']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/max concurrent\s+\d+/);
    expect(r.stdout).toMatch(/default harness\s+fake/);
    expect(r.stdout).toMatch(/harnesses\s+.*fake/);
    const j = JSON.parse((await h.runCli(['server', 'status', '--json'])).stdout) as { config: { default_harness: string } };
    expect(j.config.default_harness).toBe('fake');
  });

  it('server status against a Phase 1 supervisor: E_PROTOCOL_VERSION with the restart hint, no stack trace', async () => {
    /** Answers `method` with a Phase 1 shaped payload (or an unknown-method error) and everything else for real. */
  const asOldSupervisor = (method: string, answer: unknown): void => {
    const original = Client.prototype.call;
    vi.spyOn(Client.prototype, 'call').mockImplementation(async function (this: Client, m: string, params: unknown, opts?: { idempotencyKey?: string }) {
      if (m === method) {
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return original.call(this, m, params, opts);
    } as typeof Client.prototype.call);
  };
    asOldSupervisor('server.status', { pid: 1, version: '0', protocol: 1, home: '/h', live_sessions: 0, uptime_s: 1, harnesses: [] });
    try {
      const r = await h.runCli(['server', 'status']);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain('E_PROTOCOL_VERSION');
      expect(r.stderr).toContain('server config');
      expect(r.stderr).toContain('ando server stop && ando server start');
      expect(r.stderr).not.toMatch(/\n\s+at /);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
