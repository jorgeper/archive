import fs from 'node:fs';
import path from 'node:path';
import type { ExecutionState, SessionRecord } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { type AndoApp, createApp } from '../../src/app.js';
import { type AndoConfig, ConfigSchema } from '../../src/config.js';
import type { AndoHome } from '../../src/home.js';
import { withTmpHome } from './tmp-home.js';

export type AppCtx = { home: AndoHome; app: AndoApp; fake: FakeRuntime; workspace: string };

export const testConfig = (extra: Partial<AndoConfig> = {}): AndoConfig =>
  ConfigSchema.parse({ schema_version: 1, default_harness: 'fake', max_concurrent_sessions: 2, ...extra });

/** Builds an app (and its own FakeRuntime) on `home`; the agent and workspace are created once per home. */
export function openApp(home: AndoHome, config: AndoConfig = testConfig()): AppCtx {
  const fake = new FakeRuntime();
  const app = createApp(home, { runtimes: [fake], config });
  const workspace = path.join(home.root, 'ws');
  fs.mkdirSync(workspace, { recursive: true });
  if (!app.agents.list().some((a) => a.definition.name === 'a1')) {
    app.agents.create({ schema_version: 1, name: 'a1', system_prompt: 'You help.', model: { default: 'claude-sonnet-5-5' } });
  }
  return { home, app, fake, workspace };
}

export async function closeApp(app: AndoApp): Promise<void> {
  await app.shutdown({ force: true });
  app.close();
}

export const withApp = (fn: (c: AppCtx) => Promise<void>, config?: AndoConfig): Promise<void> =>
  withTmpHome(async (home) => {
    const ctx = openApp(home, config);
    try {
      await fn(ctx);
    } finally {
      await closeApp(ctx.app);
    }
  });

export const newSession = (c: AppCtx): SessionRecord =>
  c.app.sessions.create({ agent: 'a1', task: 'test', workspace: c.workspace, allow_shared_workspace: true });

export async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`waitFor timed out after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export const waitForState = (c: AppCtx, id: string, state: ExecutionState, timeoutMs = 2000): Promise<void> =>
  waitFor(() => c.app.repo.get(id).execution_state === state, timeoutMs);

export async function codeOf(p: Promise<unknown> | (() => unknown)): Promise<string | undefined> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (err) {
    return (err as { code?: string }).code ?? 'other';
  }
  return undefined;
}
