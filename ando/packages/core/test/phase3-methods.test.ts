import fs from 'node:fs';
import path from 'node:path';
import type { SessionRecord } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { createApp } from '../src/app.js';
import { type AppCtx, closeApp, codeOf, newSession, withApp } from './helpers/app.js';
import { withTmpHome } from './helpers/tmp-home.js';

/** The fake runtime reports `cost_usd: null`, so priced turns are inserted directly. */
const addTurn = (c: AppCtx, id: string, sessionId: string, startedAt: string, cost: number | null): void => {
  c.app.db.raw
    .prepare(
      `INSERT INTO turns (id, session_id, text, status, started_at, ended_at, cost_usd) VALUES (?, ?, 'x', 'success', ?, ?, ?)`,
    )
    .run(id, sessionId, startedAt, startedAt, cost);
};

const sessionFor = (c: AppCtx, agent: string): SessionRecord =>
  c.app.sessions.create({ agent, task: 'test', workspace: c.workspace, allow_shared_workspace: true });

describe('cost.summary', () => {
  it('cost.summary groups turn costs by local day, session and agent, and reports today', () =>
    withApp(async (c) => {
      const s1 = newSession(c);
      const s2 = newSession(c);
      const now = new Date().toISOString();
      addTurn(c, 't1', s1.id, now, 0.1);
      addTurn(c, 't2', s2.id, now, 0.25);
      addTurn(c, 't3', s2.id, now, null);
      const sum = c.app['cost.summary']({});
      expect(sum.total_usd).toBeCloseTo(0.35);
      expect(sum.today_usd).toBeCloseTo(0.35);
      expect(sum.by_day).toHaveLength(1);
      expect(sum.by_day[0]).toMatchObject({ day: now.slice(0, 10), turns: 2 });
      expect(sum.by_session.map((s) => [s.session_id, s.agent_id, s.turns])).toEqual([
        [s2.id, s2.agent_id, 1],
        [s1.id, s1.agent_id, 1],
      ]);
      expect(sum.by_agent).toHaveLength(1);
      expect(sum.by_agent[0]).toMatchObject({ agent_id: s1.agent_id, agent_name: 'a1' });
      expect(sum.by_agent[0]!.usd).toBeCloseTo(0.35);
    }));

  it('cost.summary with agent filters to that agent and rejects an unknown ref with E_NOT_FOUND', () =>
    withApp(async (c) => {
      const a2 = c.app.agents.create({ schema_version: 1, name: 'a2', system_prompt: 'You help.', model: { default: 'm' } });
      const s1 = newSession(c);
      const s2 = sessionFor(c, 'a2');
      const now = new Date().toISOString();
      addTurn(c, 't1', s1.id, now, 0.1);
      addTurn(c, 't2', s2.id, now, 0.5);
      expect(c.app['cost.summary']({}).total_usd).toBeCloseTo(0.6);
      for (const ref of ['a2', a2.id]) {
        const sum = c.app['cost.summary']({ agent: ref });
        expect(sum.total_usd).toBeCloseTo(0.5);
        expect(sum.by_session.map((s) => s.session_id)).toEqual([s2.id]);
        expect(sum.by_agent.map((a) => a.agent_name)).toEqual(['a2']);
      }
      expect(await codeOf(() => c.app['cost.summary']({ agent: 'nope' }))).toBe('E_NOT_FOUND');
    }));

  it('cost.summary shifts the day boundary by utc_offset_minutes', () =>
    withApp(async (c) => {
      const s = newSession(c);
      addTurn(c, 't1', s.id, '2026-01-01T23:30:00.000Z', 0.2);
      addTurn(c, 't2', s.id, '2025-12-30T12:00:00.000Z', 0.1);
      expect(c.app['cost.summary']({}).by_day.map((d) => d.day)).toEqual(['2026-01-01', '2025-12-30']);
      const east = c.app['cost.summary']({ utc_offset_minutes: 120 });
      expect(east.by_day.map((d) => d.day)).toEqual(['2026-01-02', '2025-12-30']);
      expect(east.today_usd).toBe(0);
      expect(c.app['cost.summary']({ utc_offset_minutes: -840 }).by_day[0]!.day).toBe('2026-01-01');
    }));
});

describe('config.show / config.update', () => {
  const withFileConfig = (fn: (c: { app: ReturnType<typeof createApp>; configPath: string }) => void | Promise<void>) =>
    withTmpHome(async (home) => {
      const app = createApp(home, { runtimes: [new FakeRuntime()] });
      try {
        await fn({ app, configPath: home.configPath });
      } finally {
        await app.shutdown({ force: true });
        app.close();
      }
    });

  it('config.show reads the file and flags restart_required after an external edit', () =>
    withFileConfig(({ app, configPath }) => {
      const first = app['config.show']({});
      expect(first).toEqual({ path: configPath, config: app.config, effective: app.config, restart_required: false });
      fs.writeFileSync(configPath, stringify({ schema_version: 1, max_concurrent_sessions: 7 }));
      const second = app['config.show']({});
      expect(second.config.max_concurrent_sessions).toBe(7);
      expect(second.effective.max_concurrent_sessions).toBe(3);
      expect(second.restart_required).toBe(true);
    }));

  it('config.update validates strictly, writes config.yaml atomically and returns restart_required true', () =>
    withFileConfig(({ app, configPath }) => {
      const out = app['config.update']({ config: { schema_version: 1, max_concurrent_sessions: 5 } });
      expect(out.config.max_concurrent_sessions).toBe(5);
      expect(out.effective.max_concurrent_sessions).toBe(3);
      expect(out.restart_required).toBe(true);
      expect(parse(fs.readFileSync(configPath, 'utf8'))).toEqual({
        schema_version: 1,
        max_concurrent_sessions: 5,
        worker_idle_timeout_seconds: 900,
        default_harness: 'claude-code',
      });
      expect(fs.readdirSync(path.dirname(configPath)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    }));

  it('config.update rejects a bad value with E_VALIDATION and leaves the file untouched', () =>
    withFileConfig(({ app, configPath }) => {
      const before = fs.readFileSync(configPath, 'utf8');
      let caught: unknown;
      try {
        app['config.update']({ config: { schema_version: 1, max_concurrent_sessions: 0 } });
      } catch (err) {
        caught = err;
      }
      expect(caught).toMatchObject({ code: 'E_VALIDATION' });
      const issues = (caught as { details: { issues: Array<{ path: string[] }> } }).details.issues;
      expect(issues.map((i) => i.path)).toEqual([['max_concurrent_sessions']]);
      expect(() => app['config.update']({ config: { schema_version: 1, bogus: true } })).toThrow(
        expect.objectContaining({ code: 'E_VALIDATION' }),
      );
      expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
    }));
});

describe('server.log / server.status', () => {
  it('server.log returns the last N lines and [] without a log', () =>
    withApp(async (c) => {
      const logFile = path.join(c.home.logs, 'supervisor.log');
      expect(c.app['server.log']({})).toEqual({ path: logFile, lines: [] });
      // ~250 KB, so the tail spans several read chunks.
      const all = Array.from({ length: 2500 }, (_, i) => `{"n":${i},"msg":"${'x'.repeat(90)}"}`);
      fs.writeFileSync(logFile, `${all.join('\n')}\n`);
      expect(c.app['server.log']({ lines: 3 }).lines).toEqual(all.slice(-3));
      expect(c.app['server.log']({}).lines).toEqual(all.slice(-200));
      expect(c.app['server.log']({ lines: 2000 }).lines).toEqual(all.slice(-2000));
      fs.writeFileSync(logFile, 'one\ntwo');
      expect(c.app['server.log']({}).lines).toEqual(['one', 'two']);
    }));

  it('server.status reports clients from clientCount', () =>
    withTmpHome(async (home) => {
      const counted = createApp(home, { runtimes: [new FakeRuntime()], clientCount: () => 4 });
      expect(counted['server.status']({}).clients).toBe(4);
      await closeApp(counted);
      const plain = createApp(home, { runtimes: [new FakeRuntime()] });
      expect(plain['server.status']({}).clients).toBe(0);
      await closeApp(plain);
    }));
});
