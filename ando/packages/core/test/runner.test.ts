import fs from 'node:fs';
import path from 'node:path';
import { AndoError, type TurnRecord } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { describe, expect, it, vi } from 'vitest';
import { type AppCtx, codeOf, newSession, testConfig, waitFor, waitForState, withApp } from './helpers/app.js';

const PERMISSION = 'fake: permission Bash {"command":"ls"} | wait_ms 50 | delta done';
const allow = { kind: 'permission', behavior: 'allow', remember: false } as const;

describe('SessionRunner', () => {
  it('runs a turn: running then idle, contiguous events, turn row success', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const { turn_id } = await c.app.runner.send(s.id, 'fake: delta hello | wait_ms 30');
      expect(turn_id).toMatch(/^trn_/);
      expect(c.app.repo.get(s.id).execution_state).toBe('running');
      expect(c.app.repo.get(s.id).active_turn_id).toBe(turn_id);
      await waitForState(c, s.id, 'idle');

      const evs = c.app.events.list(s.id);
      expect(evs.map((e) => e.seq)).toEqual(evs.map((_, i) => i + 1));
      const types = evs.map((e) => e.type);
      expect(types[0]).toBe('session.created');
      expect(types.indexOf('turn.started')).toBeGreaterThan(0);
      expect(types.indexOf('turn.completed')).toBeGreaterThan(types.indexOf('turn.started'));
      expect(types.indexOf('message.completed')).toBeLessThan(types.indexOf('turn.completed'));
      const done = evs.find((e) => e.type === 'turn.completed');
      expect(done?.turn_id).toBe(turn_id);
      expect(done?.payload).toMatchObject({ status: 'success' });

      const rec = c.app.repo.get(s.id);
      expect(rec.active_turn_id).toBeNull();
      expect(rec.runtime_session_id).toBe(`fake-${s.id}`);
      expect(rec.last_event_seq).toBe(evs.length);
      const row = c.app.db.raw.prepare('SELECT * FROM turns WHERE id = ?').get(turn_id) as TurnRecord;
      expect(row.status).toBe('success');
      expect(row.ended_at).not.toBeNull();
    }));

  it('rejects a second send while a turn is running with E_BUSY', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, 'fake: wait_ms 500');
      expect(await codeOf(c.app.runner.send(s.id, 'again'))).toBe('E_BUSY');
    }));

  it('rejects a third concurrent session with E_CAPACITY at limit 2', () =>
    withApp(async (c) => {
      const ids = [newSession(c).id, newSession(c).id, newSession(c).id];
      const results = await Promise.allSettled(ids.map((id) => c.app.runner.send(id, 'fake: wait_ms 500')));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(rejected).toHaveLength(1);
      const err = rejected[0]?.reason as AndoError;
      expect(err.code).toBe('E_CAPACITY');
      expect(err.details?.['limit']).toBe(2);
      expect(c.app.runner.liveCount()).toBe(2);
    }));

  it('handles a permission request: waiting, respond, resolved, conflict and kind mismatch', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, PERMISSION);
      await waitForState(c, s.id, 'waiting_for_input');
      const pending = c.app.inputs.list({ session_id: s.id, status: 'pending' });
      expect(pending).toHaveLength(1);
      const req = pending[0]!;
      expect(req.kind).toBe('permission');

      const resolved = await c.app.runner.respondInput(req.id, allow, 'tester');
      expect(resolved.status).toBe('resolved');
      expect(resolved.resolved_by).toBe('tester');
      expect(c.app.repo.get(s.id).execution_state).toBe('running');
      await waitForState(c, s.id, 'idle');

      const resolvedEv = c.app.events.list(s.id).filter((e) => e.type === 'input.resolved');
      expect(resolvedEv).toHaveLength(1);
      expect(resolvedEv[0]?.payload).toMatchObject({ request_id: req.id, resolved_by: 'tester' });

      expect(await codeOf(c.app.runner.respondInput(req.id, allow, 'tester'))).toBe('E_CONFLICT');
      expect(await codeOf(c.app.runner.respondInput(req.id, { kind: 'question', answers: {} }, 'tester'))).toBe(
        'E_VALIDATION',
      );
      expect(await codeOf(c.app.runner.respondInput('req_missing', allow, 'tester'))).toBe('E_NOT_FOUND');
    }));

  it('lets exactly one of two concurrent responses win (Review Focus 3)', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, PERMISSION);
      await waitForState(c, s.id, 'waiting_for_input');
      const req = c.app.inputs.list({ session_id: s.id, status: 'pending' })[0]!;
      const results = await Promise.allSettled([
        c.app.runner.respondInput(req.id, allow, 'a'),
        c.app.runner.respondInput(req.id, { kind: 'permission', behavior: 'deny', remember: false }, 'b'),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(rejected).toHaveLength(1);
      expect((rejected[0]?.reason as AndoError).code).toBe('E_CONFLICT');
      await waitForState(c, s.id, 'idle');
      expect(c.app.events.list(s.id).filter((e) => e.type === 'input.resolved')).toHaveLength(1);
    }));

  it('invalidates pending input on interrupt so a late approval cannot be recorded', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, PERMISSION);
      await waitForState(c, s.id, 'waiting_for_input');
      const req = c.app.inputs.list({ session_id: s.id, status: 'pending' })[0]!;
      // Do not await: the state change and invalidation must happen synchronously, before the runtime reports back.
      const interrupting = c.app.runner.interrupt(s.id);
      const now = c.app.inputs.get(req.id);
      expect(now.status).toBe('invalidated');
      expect(now.invalidated_reason).toBe('interrupted');
      expect(await codeOf(c.app.runner.respondInput(req.id, allow, 'late'))).toBe('E_CONFLICT');
      await interrupting;
      expect(c.app.repo.get(s.id).execution_state).toBe('interrupted');
      const evs = c.app.events.list(s.id);
      expect(evs.filter((e) => e.type === 'input.resolved')).toHaveLength(0);
      expect(evs.find((e) => e.type === 'input.invalidated')?.payload).toEqual({ request_id: req.id, reason: 'interrupted' });

      await waitFor(() => c.app.repo.get(s.id).active_turn_id === null);
      await c.app.runner.send(s.id, 'fake: delta again');
      await waitForState(c, s.id, 'idle');
    }));

  it('rejects a response on a pending request when the session is not waiting for input', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, 'fake: wait_ms 5000');
      const req = c.app.inputs.create({
        session_id: s.id,
        turn_id: c.app.repo.get(s.id).active_turn_id!,
        kind: 'permission',
        native_ref: 'x',
        prompt: { tool_name: 'Bash', input: {}, suggestions: [] },
      });
      const err = await c.app.runner.respondInput(req.id, allow, 'a').catch((e: unknown) => e);
      expect((err as AndoError).code).toBe('E_STATE');
      expect((err as AndoError).details).toEqual({ state: 'running' });
      expect(c.app.inputs.get(req.id).status).toBe('pending');
    }));

  it('rejects a kind mismatch on a pending request and leaves it pending', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, PERMISSION);
      await waitForState(c, s.id, 'waiting_for_input');
      const req = c.app.inputs.list({ session_id: s.id, status: 'pending' })[0]!;
      const err = await c.app.runner.respondInput(req.id, { kind: 'question', answers: {} }, 'a').catch((e: unknown) => e);
      expect((err as AndoError).code).toBe('E_VALIDATION');
      expect((err as AndoError).details).toEqual({ expected: 'permission', got: 'question' });
      expect(c.app.inputs.get(req.id).status).toBe('pending');
      expect(c.app.repo.get(s.id).execution_state).toBe('waiting_for_input');
    }));

  it('interrupts a running turn, then accepts a new send', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const { turn_id } = await c.app.runner.send(s.id, 'fake: wait_ms 5000');
      await c.app.runner.interrupt(s.id);
      expect(c.app.repo.get(s.id).execution_state).toBe('interrupted');
      await waitFor(() => c.app.repo.get(s.id).active_turn_id === null);
      const interrupted = c.app.events.list(s.id).filter((e) => e.type === 'turn.interrupted');
      expect(interrupted).toHaveLength(1);
      expect(interrupted[0]?.turn_id).toBe(turn_id);
      const row = c.app.db.raw.prepare('SELECT status FROM turns WHERE id = ?').get(turn_id) as { status: string };
      expect(row.status).toBe('interrupted');
      expect(await codeOf(c.app.runner.interrupt(s.id))).toBe('E_STATE');

      await c.app.runner.send(s.id, 'fake: delta again');
      await waitForState(c, s.id, 'idle');
    }));

  it('stops a session and lazily resumes it on the next send', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, 'fake: delta a');
      await waitForState(c, s.id, 'idle');
      expect(c.fake.lastPrepared?.resume_id).toBeNull();
      await c.app.runner.stop(s.id);
      const stopped = c.app.repo.get(s.id);
      expect(stopped.execution_state).toBe('stopped');
      expect(stopped.state_reason).toBe('stopped');
      expect(c.app.runner.hasHandle(s.id)).toBe(false);
      expect(c.app.events.list(s.id).filter((e) => e.type === 'session.stopped')).toHaveLength(1);

      await c.app.runner.send(s.id, 'fake: delta b');
      expect(c.app.runner.hasHandle(s.id)).toBe(true);
      expect(c.fake.lastPrepared?.resume_id).toBe(`fake-${s.id}`);
      await waitForState(c, s.id, 'idle');
    }));

  it('stops a running turn: interrupt first, then stopped', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const { turn_id } = await c.app.runner.send(s.id, 'fake: wait_ms 5000');
      await c.app.runner.stop(s.id);
      expect(c.app.repo.get(s.id).execution_state).toBe('stopped');
      const row = c.app.db.raw.prepare('SELECT status FROM turns WHERE id = ?').get(turn_id) as { status: string };
      expect(row.status).toBe('interrupted');
      expect(await codeOf(c.app.runner.stop(s.id))).toBe('E_STATE');
    }));

  it('resumes without a turn; E_UNSUPPORTED when the runtime cannot resume', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const rec = await c.app.runner.resume(s.id);
      expect(rec.execution_state).toBe('idle');
      expect(c.app.runner.hasHandle(s.id)).toBe(true);
      expect(c.app.events.list(s.id).some((e) => e.type === 'session.resumed')).toBe(true);
      expect((await c.app.runner.resume(s.id)).execution_state).toBe('idle');
      expect(c.app.db.raw.prepare('SELECT COUNT(*) AS n FROM turns').get()).toEqual({ n: 0 });

      c.app.runtimes.register(new FakeRuntime({ resumeSupported: false }));
      expect(await codeOf(c.app.runner.resume(newSession(c).id))).toBe('E_UNSUPPORTED');
    }));

  it('rejects a send with E_VALIDATION when the runtime rejects the session, holding no worker', () =>
    withApp(async (c) => {
      const s = newSession(c);
      c.app.runtimes.register(Object.assign(new FakeRuntime(), { validate: async () => ({ ok: false, errors: ['nope'] }) }));
      const err = await c.app.runner.send(s.id, 'hi').catch((e: unknown) => e);
      expect((err as AndoError).code).toBe('E_VALIDATION');
      expect((err as AndoError).details?.['errors']).toEqual(['nope']);
      expect(c.app.runner.liveCount()).toBe(0);
      expect(c.app.repo.get(s.id).execution_state).toBe('created');
    }));

  it('surfaces E_AUTH_REQUIRED from validate on send and resume, leaving the session as it was', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const stopped = newSession(c);
      await c.app.runner.resume(stopped.id);
      await c.app.runner.stop(stopped.id);
      expect(c.app.repo.get(stopped.id).execution_state).toBe('stopped');
      const authError = new AndoError('E_AUTH_REQUIRED', 'Claude runtime is not logged in', { instructions: 'log in', source: 'none' });
      c.app.runtimes.register(
        Object.assign(new FakeRuntime(), {
          validate: async () => {
            throw authError;
          },
        }),
      );
      const before = c.app.events.list(s.id).length;
      expect(await c.app.runner.send(s.id, 'hi').catch((e: unknown) => e)).toBe(authError);
      expect(c.app.repo.get(s.id)).toMatchObject({ execution_state: 'created', active_turn_id: null });
      expect(c.app.events.list(s.id)).toHaveLength(before);
      expect(c.app.runner.hasHandle(s.id)).toBe(false);

      expect(await c.app.runner.resume(stopped.id).catch((e: unknown) => e)).toBe(authError);
      expect(c.app.repo.get(stopped.id).execution_state).toBe('stopped');
      expect(c.app.runner.liveCount()).toBe(0);
      expect(c.app.db.raw.prepare('SELECT COUNT(*) AS n FROM turns').get()).toEqual({ n: 0 });
    }));

  it('marks recovery_required and invalidates the pending request when the worker dies (Review Focus 4)', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, PERMISSION);
      await waitForState(c, s.id, 'waiting_for_input');
      const req = c.app.inputs.list({ session_id: s.id, status: 'pending' })[0]!;
      c.fake.crash(s.id, 1);
      await waitForState(c, s.id, 'recovery_required');
      const after = c.app.inputs.get(req.id);
      expect(after.status).toBe('invalidated');
      expect(after.invalidated_reason).toBe('worker_exit');
      const types = c.app.events.list(s.id).map((e) => e.type);
      expect(types).not.toContain('input.resolved');
      expect(types).toContain('input.invalidated');
      expect(types).toContain('session.recovery_required');
      expect(c.app.runner.hasHandle(s.id)).toBe(false);
      expect(await codeOf(c.app.runner.respondInput(req.id, allow, 'late'))).toBe('E_CONFLICT');
    }));

  it('marks the session failed when an exit step ends the worker mid-turn', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const { turn_id } = await c.app.runner.send(s.id, 'fake: delta a | exit 1');
      await waitForState(c, s.id, 'failed');
      const ev = c.app.events.list(s.id).find((e) => e.type === 'session.failed');
      expect(ev?.payload).toMatchObject({ code: 1 });
      const row = c.app.db.raw.prepare('SELECT status FROM turns WHERE id = ?').get(turn_id) as { status: string };
      expect(row.status).toBe('error');
      expect(c.app.runner.hasHandle(s.id)).toBe(false);
    }));

  it('coalesces message deltas', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app.runner.send(s.id, `fake: ${Array.from({ length: 100 }, () => 'delta x').join(' | ')}`);
      await waitForState(c, s.id, 'idle');
      const evs = c.app.events.list(s.id);
      const deltas = evs.filter((e) => e.type === 'message.delta');
      expect(deltas.length).toBeGreaterThan(0);
      expect(deltas.length).toBeLessThan(100);
      expect(deltas.map((e) => e.payload['text']).join('')).toBe('x'.repeat(100));
      const completed = evs.find((e) => e.type === 'message.completed');
      expect(completed?.payload['text']).toBe('x'.repeat(100));
      const lastDelta = evs.lastIndexOf(deltas[deltas.length - 1]!);
      expect(lastDelta).toBeLessThan(evs.indexOf(completed!));
    }));

  it('stops an idle worker after worker_idle_timeout_seconds', () =>
    withApp(
      async (c) => {
        const s = newSession(c);
        await c.app.runner.send(s.id, 'fake: delta a');
        await waitForState(c, s.id, 'idle');
        await waitForState(c, s.id, 'stopped', 2000);
        expect(c.app.repo.get(s.id).state_reason).toBe('idle_timeout');
        expect(c.app.runner.hasHandle(s.id)).toBe(false);
        const ev = c.app.events.list(s.id).find((e) => e.type === 'session.stopped');
        expect(ev?.payload).toMatchObject({ reason: 'idle_timeout' });
      },
      testConfig({ worker_idle_timeout_seconds: 1 }),
    ));

  it('emits turn.started exactly once per send, with the turn id and text, before the turn\'s runtime events', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const t1 = await c.app.runner.send(s.id, 'fake: delta one');
      await waitForState(c, s.id, 'idle');
      const t2 = await c.app.runner.send(s.id, 'fake: delta two');
      await waitForState(c, s.id, 'idle');
      const evs = c.app.events.list(s.id);
      const started = evs.filter((e) => e.type === 'turn.started');
      expect(started.map((e) => [e.turn_id, e.payload])).toEqual([
        [t1.turn_id, { text: 'fake: delta one' }],
        [t2.turn_id, { text: 'fake: delta two' }],
      ]);
      for (const { turn_id } of [t1, t2]) {
        const first = evs.find((e) => e.turn_id === turn_id);
        expect(first?.type).toBe('turn.started');
      }
    }));

  it('ignores turn lifecycle events reported by an adapter', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const noisy = new FakeRuntime();
      const start = noisy.start.bind(noisy);
      noisy.start = (prep, h) =>
        start(prep, {
          ...h,
          onTurnCompleted: (o) => {
            h.onEvent({ type: 'turn.started', turn_id: o.turn_id, payload: { text: 'dup' } });
            h.onTurnCompleted(o);
          },
        });
      c.app.runtimes.register(noisy);
      const { turn_id } = await c.app.runner.send(s.id, 'fake: delta a');
      await waitForState(c, s.id, 'idle');
      expect(c.app.events.list(s.id).filter((e) => e.type === 'turn.started' && e.turn_id === turn_id)).toHaveLength(1);
    }));

  it('checks capacity on a send to an idle live worker', () =>
    withApp(
      async (c) => {
        const a = newSession(c);
        const b = newSession(c);
        await c.app.runner.send(a.id, 'fake: delta a');
        await waitForState(c, a.id, 'idle');
        expect(c.app.runner.hasHandle(a.id)).toBe(true);
        // Nothing else running: the idle worker takes another turn.
        await c.app.runner.send(a.id, 'fake: delta again');
        await waitForState(c, a.id, 'idle');

        await c.app.runner.send(b.id, 'fake: wait_ms 5000');
        const err = await c.app.runner.send(a.id, 'fake: delta blocked').catch((e: unknown) => e);
        expect((err as AndoError).code).toBe('E_CAPACITY');
        expect((err as AndoError).details).toEqual({ limit: 1, running: 1 });
        expect(c.app.repo.get(a.id).execution_state).toBe('idle');
        expect(c.app.repo.get(a.id).active_turn_id).toBeNull();
      },
      testConfig({ max_concurrent_sessions: 1 }),
    ));

  describe('shared workspace on send', () => {
    const create = (c: AppCtx, agent = 'a1', allow = false) =>
      c.app.sessions.create({ agent, task: 't', workspace: c.workspace, allow_shared_workspace: allow });

    it('rejects a send while another session writes to the same workspace', () =>
      withApp(async (c) => {
        const a = create(c);
        const b = create(c);
        await c.app.runner.send(a.id, 'fake: wait_ms 5000');
        const err = await c.app.runner.send(b.id, 'fake: delta b').catch((e: unknown) => e);
        expect((err as AndoError).code).toBe('E_CONFLICT');
        expect((err as AndoError).details).toEqual({ workspace: c.workspace, sessions: [a.id] });
        expect(c.app.repo.get(b.id).execution_state).toBe('created');
        expect(c.app.runner.hasHandle(b.id)).toBe(false);
      }));

    it('counts a session whose worker is still starting for a send', () =>
      withApp(async (c) => {
        const a = create(c);
        const b = create(c);
        const first = c.app.runner.send(a.id, 'fake: wait_ms 5000');
        expect(await codeOf(c.app.runner.send(b.id, 'fake: delta b'))).toBe('E_CONFLICT');
        await first;
      }));

    it('allows it when the session was created with allow_shared_workspace', () =>
      withApp(async (c) => {
        const a = create(c);
        const b = create(c, 'a1', true);
        expect(b).not.toHaveProperty('allow_shared_workspace'); // an internal column, not part of SessionRecord
        await c.app.runner.send(a.id, 'fake: wait_ms 5000');
        await c.app.runner.send(b.id, 'fake: delta b');
        await waitForState(c, b.id, 'idle');
      }));

    it('allows it when the agent sets workspace.allow_shared', () =>
      withApp(async (c) => {
        c.app.agents.create({
          schema_version: 1,
          name: 'sharer',
          system_prompt: 'You help.',
          model: { default: 'claude-sonnet-5-5' },
          workspace: { allow_shared: true },
        });
        const a = create(c);
        const b = create(c, 'sharer');
        await c.app.runner.send(a.id, 'fake: wait_ms 5000');
        await c.app.runner.send(b.id, 'fake: delta b');
        await waitForState(c, b.id, 'idle');
      }));

    it('allows it for a plan-mode session', () =>
      withApp(async (c) => {
        c.app.agents.create({
          schema_version: 1,
          name: 'planner',
          system_prompt: 'You plan.',
          model: { default: 'claude-sonnet-5-5' },
          permissions: { mode: 'plan' },
        });
        const a = create(c);
        const b = create(c, 'planner');
        await c.app.runner.send(a.id, 'fake: wait_ms 5000');
        await c.app.runner.send(b.id, 'fake: delta b');
        await waitForState(c, b.id, 'idle');
      }));
  });
});

describe('EventLog', () => {
  it('lists with after/limit and fans out to subscribers after commit', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const seen: number[] = [];
      const unsub = c.app.events.subscribe(s.id, (e) => seen.push(e.seq));
      c.app.events.subscribe(s.id, () => {
        throw new Error('bad subscriber');
      });
      const evs = c.app.events.appendMany(s.id, [
        { type: 'progress.updated', turn_id: null, payload: { n: 1 } },
        { type: 'progress.updated', turn_id: null, payload: { n: 2 } },
      ]);
      expect(evs.map((e) => e.seq)).toEqual([2, 3]);
      expect(seen).toEqual([2, 3]);
      unsub();
      c.app.events.append(s.id, { type: 'progress.updated', turn_id: null, payload: {} });
      expect(seen).toEqual([2, 3]);
      expect(c.app.events.list(s.id, { after: 1, limit: 2 }).map((e) => e.seq)).toEqual([2, 3]);
      expect(c.app.events.list(s.id)[0]).toMatchObject({ schema_version: 1, seq: 1, type: 'session.created' });
      expect(() => c.app.events.append('ses_missing', { type: 'progress.updated', turn_id: null, payload: {} })).toThrow(
        AndoError,
      );
    }));

  it('records session.completed and session.reopened', () =>
    withApp(async (c) => {
      const s = newSession(c);
      c.app.sessions.complete(s.id);
      c.app.sessions.reopen(s.id);
      const types = c.app.events.list(s.id).map((e) => e.type);
      expect(types).toEqual(['session.created', 'session.completed', 'session.reopened']);
    }));
});

describe('SessionRunner attachments', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
  const shot = { kind: 'image', media_type: 'image/png', name: 'shot.png', data: PNG } as const;

  it('saves the images under the session directory, records them on the turn and its event, and hands them to the runtime', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const { turn_id } = await c.app.runner.send(s.id, 'fake: delta ok', [shot, { ...shot, media_type: 'image/jpeg', name: 'two.jpg' }]);
      await waitForState(c, s.id, 'idle');
      const dir = path.join(c.home.sessions, s.id, 'attachments');
      expect(fs.readdirSync(dir).sort()).toEqual([`${turn_id}-1.png`, `${turn_id}-2.jpg`]);
      expect(fs.readFileSync(path.join(dir, `${turn_id}-1.png`))).toEqual(Buffer.from(PNG, 'base64'));

      const records = [
        { kind: 'image', name: 'shot.png', media_type: 'image/png', bytes: 16, path: `attachments/${turn_id}-1.png` },
        { kind: 'image', name: 'two.jpg', media_type: 'image/jpeg', bytes: 16, path: `attachments/${turn_id}-2.jpg` },
      ];
      expect(c.app.repo.turns(s.id).find((t) => t.id === turn_id)?.attachments).toEqual(records);
      const started = c.app.events.list(s.id).find((e) => e.type === 'turn.started');
      expect(started?.payload).toEqual({ text: 'fake: delta ok', attachments: records });
      // The fake runtime acknowledges what it was handed.
      const note = c.app.events.list(s.id).find((e) => e.type === 'progress.updated' && e.payload['attachments'] !== undefined);
      expect(note?.payload).toEqual({ note: 'received 2 images', attachments: ['shot.png', 'two.jpg'] });
    }));

  it('a turn without images has an empty attachments list and no attachments key on its event', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const { turn_id } = await c.app.runner.send(s.id, 'fake: delta ok');
      await waitForState(c, s.id, 'idle');
      expect(c.app.repo.turns(s.id).find((t) => t.id === turn_id)?.attachments).toEqual([]);
      expect(c.app.events.list(s.id).find((e) => e.type === 'turn.started')?.payload).toEqual({ text: 'fake: delta ok' });
      expect(fs.existsSync(path.join(c.home.sessions, s.id, 'attachments'))).toBe(false);
    }));

  it('refuses images for a harness without the capability before any work (E_UNSUPPORTED)', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const caps = c.fake.capabilities();
      const spy = vi.spyOn(c.fake, 'capabilities').mockReturnValue({ ...caps, images: false });
      try {
        const err = await c.app.runner.send(s.id, 'hi', [shot]).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(AndoError);
        expect((err as AndoError).code).toBe('E_UNSUPPORTED');
        expect((err as AndoError).message).toMatch(/fake does not take image attachments/);
        expect(c.app.repo.get(s.id).execution_state).toBe('created');
        expect(c.app.repo.turns(s.id)).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    }));
});
