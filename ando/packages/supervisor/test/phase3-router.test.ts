import fs from 'node:fs';
import path from 'node:path';
import { type AndoApp, createApp } from '@ando/core';
import { FakeRuntime } from '@ando/runtime-fake';
import { describe, expect, it } from 'vitest';
import { runSupervisor } from '../src/lifecycle.js';
import { type RouterContext, createRouter } from '../src/router.js';
import type { ConnectionSubscriptions } from '../src/subscriptions.js';
import { TestClient } from './helpers/client.js';
import { withTmpHome } from './helpers/tmp-home.js';

/** None of the four methods touches subscriptions. */
const ctx: RouterContext = { client: 'router-test', subscriptions: {} as ConnectionSubscriptions };

const withRouter = (fn: (app: AndoApp, router: ReturnType<typeof createRouter>) => Promise<void>): Promise<void> =>
  withTmpHome(async (home) => {
    const app = createApp(home, { runtimes: [new FakeRuntime()] });
    try {
      await fn(app, createRouter(app));
    } finally {
      await app.shutdown({ force: true });
      app.close();
    }
  });

const codeOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: { code?: string }) => e.code);

const VALID: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
  ['cost.summary', { utc_offset_minutes: -300 }, { total_usd: 0, today_usd: 0, by_day: [] }],
  ['config.show', {}, { restart_required: false }],
  ['config.update', { config: { schema_version: 1, worker_idle_timeout_seconds: 60 } }, { restart_required: true }],
  ['server.log', { lines: 10 }, { lines: [] }],
];

describe('phase 3 router methods', () => {
  for (const [method, params, expected] of VALID) {
    it(`${method} dispatches valid params and rejects unknown keys with E_VALIDATION`, () =>
      withRouter(async (_app, router) => {
        await expect(router.dispatch({ method, params }, ctx)).resolves.toMatchObject(expected);
        expect(await codeOf(router.dispatch({ method, params: { bogus: 1 } }, ctx))).toBe('E_VALIDATION');
      }));
  }

  it('session.send validates attachments: image types only, base64 data, at most ten', () =>
    withRouter(async (app, router) => {
      app.agents.create({ schema_version: 1, name: 'a1', system_prompt: 'You help.', model: { default: 'claude-sonnet-5-5' } });
      const ws = path.join(app.home.root, 'ws');
      fs.mkdirSync(ws, { recursive: true });
      const { id } = app['session.create']({ agent: 'a1', task: 't', workspace: ws, harness: 'fake' });
      const shot = { kind: 'image', media_type: 'image/png', name: 'shot.png', data: 'iVBORw0KGgo=' };
      const send = (attachments: unknown): Promise<unknown> => router.dispatch({ method: 'session.send', params: { id, text: 'fake: delta ok', attachments } }, ctx);
      expect(await codeOf(send([{ ...shot, media_type: 'application/pdf' }]))).toBe('E_VALIDATION');
      expect(await codeOf(send([{ ...shot, data: 'not base64!' }]))).toBe('E_VALIDATION');
      expect(await codeOf(send(Array.from({ length: 11 }, () => shot)))).toBe('E_VALIDATION');
      expect(await codeOf(send([{ ...shot, extra: 1 }]))).toBe('E_VALIDATION');
      await expect(send([shot])).resolves.toMatchObject({ turn_id: expect.stringMatching(/^trn_/) });
    }));

  it('bounds utc_offset_minutes and server.log lines', () =>
    withRouter(async (_app, router) => {
      expect(await codeOf(router.dispatch({ method: 'cost.summary', params: { utc_offset_minutes: 841 } }, ctx))).toBe('E_VALIDATION');
      expect(await codeOf(router.dispatch({ method: 'cost.summary', params: { utc_offset_minutes: 1.5 } }, ctx))).toBe('E_VALIDATION');
      expect(await codeOf(router.dispatch({ method: 'server.log', params: { lines: 2001 } }, ctx))).toBe('E_VALIDATION');
      expect(await codeOf(router.dispatch({ method: 'config.update', params: {} }, ctx))).toBe('E_VALIDATION');
    }));

  it('server.status over a real supervisor reports clients: 1 with one connection', () =>
    withTmpHome(async (home) => {
      const sup = await runSupervisor({ home, version: 'test', runtimes: [new FakeRuntime()], exit: () => {} });
      const client = await TestClient.connect(home.socketPath(), 'phase3-test');
      try {
        expect(await client.call('server.status', {})).toMatchObject({ clients: 1 });
      } finally {
        client.end();
        await sup.close();
      }
    }));
});
