import fs, { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AndoHome } from '@ando/core';
import { type AndoEvent, AndoError, type Change, PROTOCOL_VERSION, type SessionRecord } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { encodeFrame, runSupervisor } from '@ando/supervisor';
import { describe, expect, it } from 'vitest';
import { Client } from '../src/client/connection.js';

const AGENT = { schema_version: 1, name: 'a1', system_prompt: 'You help.', model: { default: 'claude-sonnet-5-5' } };

async function withTmpHome(fn: (home: AndoHome) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ando-cli-'));
  try {
    const home = new AndoHome(path.join(dir, 'home'));
    home.init();
    await fn(home);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`waitFor timed out after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

type Ctx = { home: AndoHome; sup: Awaited<ReturnType<typeof runSupervisor>>; client: Client };

const withClient = (fn: (c: Ctx) => Promise<void>): Promise<void> =>
  withTmpHome(async (home) => {
    const sup = await runSupervisor({ home, version: 'cli-test', runtimes: [new FakeRuntime()], exit: () => {} });
    const client = await Client.connect(home, { autostart: false, clientName: 'cli-test' });
    try {
      await fn({ home, sup, client });
    } finally {
      client.close();
      await sup.close();
    }
  });

async function newSession(c: Ctx): Promise<SessionRecord> {
  const ws = path.join(c.home.root, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  await c.client.call('agent.create', { definition: AGENT });
  return c.client.call<SessionRecord>('session.create', {
    agent: 'a1',
    task: 'test',
    workspace: ws,
    allow_shared_workspace: true,
    harness: 'fake',
  });
}

describe('Client', () => {
  it('calls methods and rebuilds AndoErrors with code, details and exit code', () =>
    withClient(async ({ client }) => {
      expect(await client.call('agent.list', {})).toEqual([]);
      expect(await client.call('server.status', {})).toMatchObject({ pid: process.pid, version: 'cli-test' });
      const err = await client.call('agent.show', { ref: 'nope' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AndoError);
      expect(err).toMatchObject({ code: 'E_NOT_FOUND' });
      expect((err as AndoError).exitCode).toBe(3);
    }));

  it('passes idempotency keys through', () =>
    withClient(async (c) => {
      const s = await newSession(c);
      const a = await c.client.call<{ turn_id: string }>('session.send', { id: s.id, text: 'fake: delta x' }, { idempotencyKey: 'k1' });
      const b = await c.client.call<{ turn_id: string }>('session.send', { id: s.id, text: 'fake: delta x' }, { idempotencyKey: 'k1' });
      expect(b.turn_id).toBe(a.turn_id);
    }));

  it('delivers replayed (pushed before the subscribe response) and live events in seq order', () =>
    withClient(async (c) => {
      const s = await newSession(c);
      await c.client.call('session.send', { id: s.id, text: 'fake: delta one' });
      await waitFor(() => c.sup.app.repo.get(s.id).execution_state === 'idle');
      const events: AndoEvent[] = [];
      const ends: string[] = [];
      const sub = await c.client.subscribe(s.id, 0, (e) => events.push(e), (r) => ends.push(r));
      expect(sub).toMatch(/^sub_/);
      // The full replay arrived before the subscribe response and has already been delivered.
      const replayed = c.sup.app.events.list(s.id).length;
      expect(events.length).toBe(replayed);
      await c.client.call('session.send', { id: s.id, text: 'fake: delta two' });
      await waitFor(() => events.filter((e) => e.type === 'turn.completed').length === 2);
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
      await c.client.unsubscribe(sub);
      const n = events.length;
      await c.client.call('session.send', { id: s.id, text: 'fake: delta three' });
      await waitFor(() => c.sup.app.repo.get(s.id).execution_state === 'idle');
      await new Promise((r) => setTimeout(r, 50));
      expect(events.length).toBe(n);
      expect(ends).toEqual([]);
    }));

  it('a subscribe with a later cursor only gets newer events', () =>
    withClient(async (c) => {
      const s = await newSession(c);
      const events: AndoEvent[] = [];
      await c.client.subscribe(s.id, 1, (e) => events.push(e), () => {});
      await c.client.call('session.send', { id: s.id, text: 'fake: delta one' });
      await waitFor(() => events.some((e) => e.type === 'turn.completed'));
      expect(events[0]?.seq).toBe(2);
    }));

  it('on server shutdown: pending calls reject E_SERVER_UNAVAILABLE and subscriptions end "disconnected"', () =>
    withClient(async (c) => {
      const s = await newSession(c);
      const ends: string[] = [];
      await c.client.subscribe(s.id, 0, () => {}, (r) => ends.push(r));
      await c.sup.close();
      await waitFor(() => ends.length > 0);
      expect(ends).toEqual(['disconnected']);
      const err = await c.client.call('agent.list', {}).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'E_SERVER_UNAVAILABLE' });
    }));

  it('close() rejects in-flight calls with E_SERVER_UNAVAILABLE "connection closed"', () =>
    withClient(async (c) => {
      const s = await newSession(c);
      const pending = c.client.call('session.send', { id: s.id, text: 'fake: wait_ms 300' }).catch((e: unknown) => e);
      const pending2 = c.client.call('agent.list', {}).catch((e: unknown) => e);
      c.client.close();
      const errs = await Promise.all([pending, pending2]);
      // A call may have been answered before close took effect; any that was not is rejected.
      for (const e of errs) {
        if (e instanceof AndoError) expect(e).toMatchObject({ code: 'E_SERVER_UNAVAILABLE', message: 'connection closed' });
      }
      expect(await c.client.call('agent.list', {}).catch((e: unknown) => e)).toMatchObject({ code: 'E_SERVER_UNAVAILABLE' });
    }));

  it('subscribeAll delivers events and changes and ends on close', () =>
    withClient(async (c) => {
      const events: AndoEvent[] = [];
      const changes: Change[] = [];
      const ends: string[] = [];
      const sub = await c.client.subscribeAll({}, { onEvent: (e) => events.push(e), onChange: (ch) => changes.push(ch), onEnd: (r) => ends.push(r) });
      expect(sub).toMatch(/^sub_/);
      const other = await Client.connect(c.home, { autostart: false, clientName: 'cli-test-2' });
      try {
        const s = await newSession({ ...c, client: other });
        await waitFor(() => changes.some((ch) => ch.kind === 'agent' && ch.op === 'created' && ch.name === 'a1'));
        await other.call('session.send', { id: s.id, text: 'fake: delta hi' });
        await waitFor(() => events.some((e) => e.type === 'turn.completed'));
      } finally {
        other.close();
      }
      c.client.close();
      await waitFor(() => ends.length > 0);
      expect(ends).toEqual(['disconnected']);
    }));

  it('rejects a server that answers with a different protocol: E_PROTOCOL_VERSION', () =>
    withTmpHome(async (home) => {
      const sockets = new Set<net.Socket>();
      const server = net.createServer((sock) => {
        sockets.add(sock);
        sock.on('data', () => sock.write(encodeFrame({ hello_ok: true, protocol: PROTOCOL_VERSION + 1, server_version: 'x', pid: 1 })));
      });
      await new Promise<void>((r) => server.listen(home.socketPath(), () => r()));
      try {
        fs.writeFileSync(path.join(home.run, 'ready'), '{}');
        const err = await Client.connect(home, { autostart: false, clientName: 'cli-test' }).catch((e: unknown) => e);
        expect(err).toMatchObject({ code: 'E_PROTOCOL_VERSION' });
      } finally {
        for (const s of sockets) s.destroy();
        await new Promise<void>((r) => server.close(() => r()));
        fs.rmSync(home.socketPath(), { force: true });
      }
    }));

  it('connect without autostart and no server: E_SERVER_UNAVAILABLE', () =>
    withTmpHome(async (home) => {
      const err = await Client.connect(home, { autostart: false, clientName: 'cli-test' }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'E_SERVER_UNAVAILABLE', details: { hint: 'ando server start' } });
    }));
});
