import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AndoError, type AndoEvent, type SessionRecord } from '@ando/protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';

type Line = AndoEvent | { change: { kind: string; op: string; name: string } };

const parse = (s: string): Line[] =>
  s
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Line);

describe('ando events', () => {
  let h: Harness;
  let session: SessionRecord;

  const waitFor = async (cond: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!(await cond())) {
      if (Date.now() > deadline) throw new Error('waitFor timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  beforeAll(async () => {
    h = await startHarness();
    const def = path.join(h.home.root, 'a1.yaml');
    writeFileSync(def, 'schema_version: 1\nname: a1\nsystem_prompt: You help.\nmodel:\n  default: claude-sonnet-5-5\n');
    expect((await h.runCli(['agent', 'create', 'a1', '--from', def])).code).toBe(0);
    const ws = path.join(h.home.root, 'ws');
    mkdirSync(ws, { recursive: true });
    session = JSON.parse((await h.runCli(['session', 'create', '--agent', 'a1', '--task', 't', '--workspace', ws, '--json'])).stdout) as SessionRecord;
    await h.runCli(['session', 'send', session.id, 'fake: delta hi']);
    await waitFor(async () => {
      const r = await h.runCli(['session', 'turns', session.id, '--json']);
      return (JSON.parse(r.stdout) as Array<{ status: string }>).every((t) => t.status !== 'active');
    });
  });
  afterAll(async () => {
    await h.close();
  });

  it('--json prints NDJSON events; default excludes message.delta, --all includes it', async () => {
    const r = await h.runCli(['events', '--json']);
    expect(r.code).toBe(0);
    const lines = parse(r.stdout);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => 'type' in l || 'change' in l)).toBe(true);
    const types = lines.flatMap((l) => ('type' in l ? [l.type] : []));
    expect(types).toContain('turn.completed');
    expect(types).not.toContain('message.delta');
    const all = parse((await h.runCli(['events', '--all', '--json'])).stdout);
    expect(all.some((l) => 'type' in l && l.type === 'message.delta')).toBe(true);
  });

  it('--limit bounds the history and is validated', async () => {
    const r = await h.runCli(['events', '--limit', '2', '--json']);
    expect(parse(r.stdout)).toHaveLength(2);
    for (const bad of ['0', '501', 'x', '1.5']) {
      const b = await h.runCli(['events', '--limit', bad]);
      expect(b.code).toBe(5);
      expect(b.stderr).toContain('E_VALIDATION');
    }
  });

  it('human lines carry time, agent and short id', async () => {
    const r = await h.runCli(['events']);
    const lines = r.stdout.split('\n').filter((l) => /^\S/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/^\d{2}:\d{2}:\d{2} a1 +ses_[0-9a-z]{8}  /);
  });

  it('--follow streams a live turn.completed and a change, and SIGINT detaches with exit 0', async () => {
    const before = process.listenerCount('SIGINT');
    const following = h.runCli(['events', '--follow', '--json', '--limit', '1']);
    await waitFor(() => process.listenerCount('SIGINT') > before);
    const ours = process.listeners('SIGINT').at(-1);
    await h.runCli(['session', 'send', session.id, 'fake: delta again']);
    const def2 = path.join(h.home.root, 'a2.yaml');
    writeFileSync(def2, 'schema_version: 1\nname: a2\nsystem_prompt: You help.\nmodel:\n  default: claude-sonnet-5-5\n');
    expect((await h.runCli(['agent', 'create', 'a2', '--from', def2])).code).toBe(0);
    await new Promise((r) => setTimeout(r, 400));
    ours?.('SIGINT');
    const r = await following;
    expect(r.code).toBe(0);
    expect(process.listenerCount('SIGINT')).toBe(before);
    const lines = parse(r.stdout);
    expect(lines.filter((l) => 'type' in l && l.type === 'turn.completed').length).toBeGreaterThanOrEqual(1);
    expect(lines.some((l) => 'change' in l)).toBe(true);
  });

  it('events against a Phase 1 supervisor (events.recent unknown): E_PROTOCOL_VERSION with the restart hint, no stack trace', async () => {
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
    asOldSupervisor('events.recent', new AndoError('E_NOT_FOUND', 'unknown method: events.recent'));
    try {
      const r = await h.runCli(['events']);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain('E_PROTOCOL_VERSION');
      expect(r.stderr).toContain('events.recent');
      expect(r.stderr).toContain('ando server stop && ando server start');
      expect(r.stderr).not.toMatch(/\n\s+at /);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('events --follow against a Phase 1 supervisor (observe.subscribe_all unknown): E_PROTOCOL_VERSION with the restart hint', async () => {
    vi.spyOn(Client.prototype, 'subscribeAll').mockRejectedValue(new AndoError('E_NOT_FOUND', 'unknown method: observe.subscribe_all'));
    try {
      const r = await h.runCli(['events', '--follow']);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain('E_PROTOCOL_VERSION');
      expect(r.stderr).toContain('observe.subscribe_all');
      expect(r.stderr).toContain('ando server stop && ando server start');
      expect(r.stderr).not.toMatch(/\n\s+at /);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
