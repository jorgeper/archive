import { fileURLToPath } from 'node:url';
import type { AndoEvent, Change } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { ChangeFeed } from '../src/changes.js';
import { MAX_RECENT } from '../src/events/log.js';
import { newSession, waitForState, withApp } from './helpers/app.js';

const skillDir = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));

describe('EventLog global fan-out', () => {
  it('subscribeAll sees events of two sessions in commit order', () =>
    withApp(async (c) => {
      const seen: AndoEvent[] = [];
      const off = c.app.events.subscribeAll((e) => seen.push(e));
      const s1 = newSession(c);
      const s2 = newSession(c);
      await c.app.runner.send(s1.id, 'fake: delta a');
      await c.app.runner.send(s2.id, 'fake: delta a');
      await waitForState(c, s1.id, 'idle');
      await waitForState(c, s2.id, 'idle');
      const ids = new Set(seen.map((e) => e.session_id));
      expect(ids.has(s1.id) && ids.has(s2.id)).toBe(true);
      for (const id of [s1.id, s2.id]) {
        const seqs = seen.filter((e) => e.session_id === id).map((e) => e.seq);
        for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1] as number);
      }
      off();
      const n = seen.length;
      const s3 = newSession(c);
      await c.app.runner.send(s3.id, 'fake: delta a');
      await waitForState(c, s3.id, 'idle');
      expect(seen.length).toBe(n);
    }));

  it('recent returns the newest events across sessions oldest-first, filtered by type and capped', () =>
    withApp(async (c) => {
      const s1 = newSession(c);
      const s2 = newSession(c);
      await c.app.runner.send(s1.id, 'fake: delta a');
      await c.app.runner.send(s2.id, 'fake: delta a');
      await waitForState(c, s1.id, 'idle');
      await waitForState(c, s2.id, 'idle');
      const all = c.app.events.recent({ limit: 10_000 });
      expect(all.length).toBeLessThanOrEqual(MAX_RECENT);
      const three = c.app.events.recent({ limit: 3 });
      expect(three).toHaveLength(3);
      expect(three).toEqual(all.slice(-3));
      const ts = three.map((e) => e.ts);
      expect([...ts].sort()).toEqual(ts);
      const done = c.app.events.recent({ types: ['turn.completed'] });
      expect(done.length).toBeGreaterThan(0);
      expect(done.every((e) => e.type === 'turn.completed')).toBe(true);
      expect(c.app.events.recent({ types: [] }).length).toBe(Math.min(all.length, 50));
      expect(c.app['events.recent']({ limit: 3 })).toEqual(three);
    }));
});

describe('ChangeFeed', () => {
  it('stamps ts and a listener that throws does not stop the others', () => {
    const feed = new ChangeFeed();
    const got: Change[] = [];
    feed.subscribe(() => {
      throw new Error('boom');
    });
    const off = feed.subscribe((c) => got.push(c));
    const ch = feed.emit({ kind: 'agent', op: 'created', id: 'ag_1', name: 'x' });
    expect(got).toEqual([ch]);
    expect(new Date(ch.ts).toISOString()).toBe(ch.ts);
    off();
    feed.emit({ kind: 'agent', op: 'deleted', id: 'ag_1', name: 'x' });
    expect(got).toHaveLength(1);
  });

  it('the façade emits one change per registry mutation', () =>
    withApp(async (c) => {
      const app = c.app;
      const got: Change[] = [];
      app.changes.subscribe((ch) => got.push(ch));
      const def = (name: string) => ({ schema_version: 1, name, system_prompt: 'p', model: { default: 'claude-sonnet-5-5' } });
      const b1 = app['agent.create']({ definition: def('b1') });
      app['agent.update']({ ref: 'b1', definition: { ...def('b1'), system_prompt: 'q' } });
      const b2 = app['agent.clone']({ ref: 'b1', new_name: 'b2' });
      app['skill.add']({ name: 'note-taking', path: skillDir });
      app['skill.add']({ name: 'note-taking', path: skillDir, replace: true });
      app['skill.remove']({ name: 'note-taking' });
      app['mcp.add']({ name: 'm1', definition: { schema_version: 1, type: 'stdio', command: 'echo', args: [], env: {} } });
      app['mcp.remove']({ name: 'm1' });
      const s = app['session.create']({ agent: 'b2', task: 't', workspace: c.workspace, allow_shared_workspace: true });
      await app['session.delete']({ id: s.id, confirmed: true });
      app['agent.delete']({ ref: 'b2', confirmed: true });
      expect(got.map((x) => [x.kind, x.op, x.name])).toEqual([
        ['agent', 'created', 'b1'],
        ['agent', 'updated', 'b1'],
        ['agent', 'created', 'b2'],
        ['skill', 'created', 'note-taking'],
        ['skill', 'updated', 'note-taking'],
        ['skill', 'deleted', 'note-taking'],
        ['mcp', 'created', 'm1'],
        ['mcp', 'deleted', 'm1'],
        ['session', 'created', 'b2'],
        ['session', 'deleted', 'b2'],
        ['agent', 'deleted', 'b2'],
      ]);
      expect(got[0]?.id).toBe(b1.id);
      expect(got[2]?.id).toBe(b2.id);
      expect(got[3]?.id).toBeNull();
      expect(got[8]?.id).toBe(s.id);
      expect(got[9]?.id).toBe(s.id);
      for (const ch of got) expect(new Date(ch.ts).toISOString()).toBe(ch.ts);
    }));
});
