import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeRuntime } from '@ando/runtime-fake';
import { ANDO_METHODS, createApp } from '../src/app.js';
import { unlockTree } from '../src/fs/atomic.js';
import { closeApp, codeOf, newSession, testConfig, waitForState, withApp } from './helpers/app.js';
import { withTmpHome } from './helpers/tmp-home.js';

const agentDef = (name: string, extra: Record<string, unknown> = {}) => ({
  schema_version: 1,
  name,
  system_prompt: 'x',
  model: { default: 'claude-sonnet-5-5' },
  ...extra,
});

describe('AndoApp facade', () => {
  it('exposes every method as a function', () =>
    withApp(async (c) => {
      for (const m of ANDO_METHODS) expect(typeof c.app[m]).toBe('function');
    }));

  it('events.recent is a façade method returning the newest events oldest-first', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app['session.send']({ id: s.id, text: 'fake: delta a', client: 'x' });
      const evs = c.app['events.recent']({ limit: 2 });
      expect(evs).toHaveLength(2);
      expect(evs[0]?.ts <= (evs[1]?.ts ?? '')).toBe(true);
    }));

  it('agent.delete requires confirmation, refuses busy agents, retains sessions and memory', () =>
    withApp(async (c) => {
      const a = c.app.agents.get('a1');
      expect(await codeOf(async () => c.app['agent.delete']({ ref: 'a1', confirmed: false }))).toBe('E_CONFIRMATION_REQUIRED');
      const s = newSession(c);
      c.app.memory.write(a.id, 'k', 'hello', {});
      await c.app['session.send']({ id: s.id, text: 'fake: wait_ms 300', client: 'A' });
      expect(await codeOf(async () => c.app['agent.delete']({ ref: 'a1', confirmed: true }))).toBe('E_BUSY');
      await waitForState(c, s.id, 'idle');
      const res = c.app['agent.delete']({ ref: 'a1', confirmed: true });
      expect(res).toMatchObject({ id: a.id, retained: ['sessions', 'memory'] });
      const shown = c.app['session.show']({ id: s.id });
      expect(c.app.repo.snapshot(s.id).agent.id).toBe(a.id);
      expect(shown.session.id).toBe(s.id);
      expect(c.app['memory.list']({ agent: a.id }).map((e) => e.key)).toEqual(['k']);
    }));

  it('session.show carries the frozen snapshot and, once a worker reported in, the runtime inventory', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const before = c.app['session.show']({ id: s.id });
      expect(before.snapshot.agent.definition.name).toBe('a1');
      expect(before.snapshot.model).toBe(s.model);
      expect(before.runtime).toBeNull();
      await c.app['session.send']({ id: s.id, text: 'fake: delta x', client: 'A' });
      await waitForState(c, s.id, 'idle');
      const after = c.app['session.show']({ id: s.id });
      expect(after.runtime).toMatchObject({ model: 'fake', tools: [], skills: [], mcp_servers: [], plugins: [], slash_commands: [], inherited_settings: false });
      expect(typeof after.runtime?.at).toBe('string');
    }));

  it('pinned skill copies are read-only, drift is reported by session.show and noted at worker start, delete still works', () =>
    withApp(async (c) => {
      const src = path.join(c.home.root, 'skillsrc2');
      fs.mkdirSync(src, { recursive: true });
      fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: sk2\ndescription: d\n---\nbody\n');
      c.app['skill.add']({ name: 'sk2', path: src, replace: false });
      c.app['agent.create']({ definition: agentDef('a2', { skills: ['sk2'] }) });
      const s = c.app.sessions.create({ agent: 'a2', task: 't', workspace: c.workspace, allow_shared_workspace: true });
      const copy = path.join(c.home.sessions, s.id, 'skills', 'sk2');

      const errno = (fn: () => void): string | undefined => {
        try {
          fn();
          return undefined;
        } catch (e) {
          return (e as NodeJS.ErrnoException).code;
        }
      };
      expect(errno(() => fs.writeFileSync(path.join(copy, 'SKILL.md'), 'changed'))).toBe('EACCES');
      expect(errno(() => fs.writeFileSync(path.join(copy, 'data.json'), '{}'))).toBe('EACCES');
      expect(c.app['session.show']({ id: s.id }).skill_drift).toEqual([]);

      unlockTree(copy);
      fs.writeFileSync(path.join(copy, 'data.json'), '{}');
      const drift = c.app['session.show']({ id: s.id }).skill_drift;
      expect(drift).toHaveLength(1);
      expect(drift[0]).toMatchObject({ name: 'sk2' });
      expect(typeof drift[0]?.actual).toBe('string');

      await c.app['session.send']({ id: s.id, text: 'fake: delta x', client: 'A' });
      await waitForState(c, s.id, 'idle');
      const notes = c.app.events
        .list(s.id)
        .filter((e) => e.type === 'progress.updated')
        .map((e) => String(e.payload['note']));
      expect(notes.some((n) => n.startsWith('skill sk2: pinned copy differs'))).toBe(true);

      await c.app['session.delete']({ id: s.id, confirmed: true });
      expect(fs.existsSync(path.join(c.home.sessions, s.id))).toBe(false);
    }));

  it('skill.remove and mcp.remove are E_REFERENCED when an agent uses them', () =>
    withApp(async (c) => {
      const dir = path.join(c.home.root, 'skillsrc');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: sk\ndescription: d\n---\nbody\n');
      c.app['skill.add']({ name: 'sk', path: dir, replace: false });
      c.app['mcp.add']({
        name: 'm1',
        definition: { schema_version: 1, type: 'stdio', command: 'echo', args: [], env: {} },
        replace: false,
      });
      c.app['agent.create']({ definition: agentDef('uses', { skills: ['sk'], mcp_servers: ['m1'] }) });
      for (const method of ['skill.remove', 'mcp.remove'] as const) {
        try {
          c.app[method]({ name: method === 'skill.remove' ? 'sk' : 'm1' });
          expect.unreachable();
        } catch (e) {
          expect((e as { code: string }).code).toBe('E_REFERENCED');
          expect((e as { details: unknown }).details).toEqual({ agents: ['uses'] });
        }
      }
    }));

  it('session.send honors controller leases and onClientDisconnect releases them', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const { lease_id } = c.app['control.acquire']({ session: s.id, client: 'clientA' });
      expect(c.app['session.show']({ id: s.id }).controller).toMatchObject({ client: 'clientA', lease_id });
      expect(await codeOf(c.app['session.send']({ id: s.id, text: 'fake: delta x', client: 'clientB' }))).toBe('E_CONTROLLER_HELD');
      expect(await codeOf(c.app['session.send']({ id: s.id, text: 'fake: delta x', client: 'clientA', lease_id }))).toBeUndefined();
      await waitForState(c, s.id, 'idle');
      c.app.onClientDisconnect('clientA');
      expect(c.app.leases.holder(s.id)).toBeNull();
      expect(await codeOf(c.app['session.send']({ id: s.id, text: 'fake: delta y', client: 'clientB' }))).toBeUndefined();
      await waitForState(c, s.id, 'idle');
    }));

  it('session.delete stops an idle live worker first', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app['session.send']({ id: s.id, text: 'fake: delta x', client: 'A' });
      await waitForState(c, s.id, 'idle');
      await c.app['session.delete']({ id: s.id, confirmed: true });
      expect(await codeOf(async () => c.app['session.show']({ id: s.id }))).toBe('E_NOT_FOUND');
    }));

  it('session.delete checks confirmation before stopping a live idle worker', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app['session.send']({ id: s.id, text: 'fake: delta x', client: 'A' });
      await waitForState(c, s.id, 'idle');
      expect(c.app.runner.hasHandle(s.id)).toBe(true);
      expect(await codeOf(c.app['session.delete']({ id: s.id, confirmed: false }))).toBe('E_CONFIRMATION_REQUIRED');
      expect(c.app.runner.hasHandle(s.id)).toBe(true);
      await c.app['session.delete']({ id: s.id, confirmed: true });
      expect(c.app.runner.hasHandle(s.id)).toBe(false);
      expect(await codeOf(async () => c.app['session.show']({ id: s.id }))).toBe('E_NOT_FOUND');
    }));

  it('server.status reports process facts', () =>
    withApp(async (c) => {
      expect(c.app['server.status']({})).toMatchObject({ pid: process.pid, home: c.home.root, live_sessions: 0 });
    }));

  it('server.stop shuts down then calls onStopRequested; refuses with live workers unless forced', () =>
    withTmpHome(async (home) => {
      let stops = 0;
      const app = createApp(home, { runtimes: [new FakeRuntime()], config: testConfig(), onStopRequested: () => (stops += 1) });
      const c = { home, app, fake: new FakeRuntime(), workspace: path.join(home.root, 'ws') };
      fs.mkdirSync(c.workspace, { recursive: true });
      try {
        app.agents.create(agentDef('a1'));
        const s = newSession(c);
        await app['session.send']({ id: s.id, text: 'fake: delta x', client: 'A' });
        await waitForState(c, s.id, 'idle');
        const busy = await app['server.stop']({ force: false }).catch((e: unknown) => e);
        expect(busy).toMatchObject({ code: 'E_BUSY', details: { live_sessions: 1 } });
        expect(stops).toBe(0);
        expect(await app['server.stop']({ force: true })).toEqual({ stopping: true });
        expect(stops).toBe(1);
        expect(app.runner.liveCount()).toBe(0);
        expect(await app['server.stop']({ force: false })).toEqual({ stopping: true });
        expect(stops).toBe(2);
      } finally {
        await app.shutdown({ force: true });
        app.close();
      }
    }));

  it('session.list rows carry cost, turn count, pending inputs and the last turn', () =>
    withApp(async (c) => {
      const a = newSession(c);
      const b = newSession(c);
      const w = newSession(c);
      await c.app['session.send']({ id: a.id, text: 'fake: delta x', client: 'x' });
      await waitForState(c, a.id, 'idle');
      await c.app['session.send']({ id: a.id, text: 'fake: delta y', client: 'x' });
      await waitForState(c, a.id, 'idle');
      await c.app['session.send']({ id: w.id, text: 'fake: permission Bash {"command":"ls"}', client: 'x' });
      await waitForState(c, w.id, 'waiting_for_input');
      const rows = c.app['session.list']();
      expect(rows.map((r) => r.id)).toEqual([a.id, b.id, w.id]);
      const [ra, rb, rw] = rows;
      const turns = c.app['session.turns']({ id: a.id });
      expect(ra?.turn_count).toBe(2);
      expect(ra?.cost_usd).toBe(0);
      expect(ra?.pending_inputs).toBe(0);
      expect(ra?.last_turn).toEqual({
        id: turns[1]?.id,
        status: 'success',
        started_at: turns[1]?.started_at,
        ended_at: turns[1]?.ended_at,
      });
      expect(rb).toMatchObject({ turn_count: 0, cost_usd: 0, pending_inputs: 0, last_turn: null });
      expect(rw?.pending_inputs).toBe(1);
    }));

  it('session.turns lists turns oldest first with status and cost', () =>
    withApp(async (c) => {
      const s = newSession(c);
      await c.app['session.send']({ id: s.id, text: 'fake: delta x', client: 'x' });
      await waitForState(c, s.id, 'idle');
      await c.app['session.send']({ id: s.id, text: 'fake: delta y', client: 'x' });
      await waitForState(c, s.id, 'idle');
      const turns = c.app['session.turns']({ id: s.id });
      expect(turns.map((t) => t.text)).toEqual(['fake: delta x', 'fake: delta y']);
      expect(turns.every((t) => t.status === 'success' && t.ended_at !== null)).toBe(true);
      expect(turns.every((t) => t.session_id === s.id && 'cost_usd' in t)).toBe(true);
    }));

  it('server.status reports the loaded config and the registered harnesses', () =>
    withApp(
      async (c) => {
        const st = c.app['server.status']();
        expect(st.config).toEqual({ max_concurrent_sessions: 2, default_harness: 'fake' });
        expect(st.harnesses).toEqual(['fake']);
      },
      testConfig({ max_concurrent_sessions: 2 }),
    ));

  it("mcp.show reports env presence from the app's env, never values", () =>
    withTmpHome(async (home) => {
      const app = createApp(home, { runtimes: [new FakeRuntime()], config: testConfig(), env: { TOKEN_A: 'secret' } });
      try {
        app['mcp.add']({
          name: 'm1',
          definition: {
            schema_version: 1,
            type: 'stdio',
            command: 'echo',
            args: [],
            env: { A: { from_env: 'TOKEN_A' }, B: { from_env: 'TOKEN_B' } },
          },
          replace: false,
        });
        const r = app['mcp.show']({ name: 'm1' });
        expect(r.env_present).toEqual({ TOKEN_A: true, TOKEN_B: false });
        expect(JSON.stringify(r)).not.toContain('secret');
      } finally {
        await closeApp(app);
      }
    }));
});
