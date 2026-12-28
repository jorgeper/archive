import { describe, expect, it } from 'vitest';
import { closeApp, codeOf, newSession, openApp, waitForState } from './helpers/app.js';
import { withTmpHome } from './helpers/tmp-home.js';

describe('startup recovery and shutdown', () => {
  it('reconciles sessions left live by a crashed supervisor', () =>
    withTmpHome(async (home) => {
      const first = openApp(home);
      const second = { current: null as ReturnType<typeof openApp> | null };
      try {
        const waiting = newSession(first);
        const idle = newSession(first);
        const untouched = newSession(first);
        await first.app.runner.send(waiting.id, 'fake: permission Bash {"command":"ls"}');
        await waitForState(first, waiting.id, 'waiting_for_input');
        await first.app.runner.send(idle.id, 'fake: delta a');
        await waitForState(first, idle.id, 'idle');
        const req = first.app.inputs.list({ session_id: waiting.id, status: 'pending' })[0]!;

        // Simulated crash: a new app on the same home, the first never shut down.
        const c = openApp(home);
        second.current = c;
        expect(c.app.runner.reconcileOnStartup()).toEqual({ recovered: [waiting.id] });

        const w = c.app.repo.get(waiting.id);
        expect(w.execution_state).toBe('recovery_required');
        expect(w.state_reason).toBe('supervisor_restart');
        expect(w.active_turn_id).toBeNull();
        const r = c.app.inputs.get(req.id);
        expect(r.status).toBe('invalidated');
        expect(r.invalidated_reason).toBe('supervisor_restart');
        const turn = c.app.db.raw.prepare('SELECT status, error FROM turns WHERE session_id = ?').get(waiting.id);
        expect(turn).toEqual({ status: 'error', error: 'supervisor_restart' });
        expect(c.app.events.list(waiting.id).map((e) => e.type)).toContain('session.recovery_required');

        const i = c.app.repo.get(idle.id);
        expect(i.execution_state).toBe('stopped');
        expect(i.state_reason).toBe('supervisor_restart');
        expect(c.app.repo.get(untouched.id).execution_state).toBe('created');

        // The recovered session can be driven again from the new app.
        await c.app.runner.send(waiting.id, 'fake: delta back');
        expect(c.fake.lastPrepared?.resume_id).toBe(`fake-${waiting.id}`);
        await waitForState(c, waiting.id, 'idle');
      } finally {
        await closeApp(first.app);
        if (second.current !== null) await closeApp(second.current.app);
      }
    }));

  it('refuses a graceful shutdown with live workers; forced shutdown marks them recovery_required', () =>
    withTmpHome(async (home) => {
      const c = openApp(home);
      try {
        const busy = newSession(c);
        const idle = newSession(c);
        await c.app.runner.send(idle.id, 'fake: delta a');
        await waitForState(c, idle.id, 'idle');
        const { turn_id } = await c.app.runner.send(busy.id, 'fake: wait_ms 5000');

        const err = await codeOf(c.app.runner.shutdown({ force: false }));
        expect(err).toBe('E_BUSY');
        expect(c.app.runner.liveCount()).toBe(2);

        await c.app.runner.shutdown({ force: true });
        expect(c.app.runner.liveCount()).toBe(0);
        const b = c.app.repo.get(busy.id);
        expect(b.execution_state).toBe('recovery_required');
        expect(b.state_reason).toBe('forced_stop');
        const row = c.app.db.raw.prepare('SELECT status FROM turns WHERE id = ?').get(turn_id) as { status: string };
        expect(row.status).not.toBe('success');
        expect(row.status).toBe('error');
        expect(c.app.repo.get(idle.id).execution_state).toBe('stopped');
        await c.app.runner.shutdown({ force: false });
      } finally {
        await closeApp(c.app);
      }
    }));
});
