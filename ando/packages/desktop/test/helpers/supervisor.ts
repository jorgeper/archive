import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AndoHome, ConfigSchema, removeTree, writeYamlAtomic } from '@ando/core';
import { AndoError } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { type RunningSupervisor, runSupervisor } from '@ando/supervisor';

/** The Phase 3 methods a `legacy` supervisor does not know. */
export const PHASE3_METHODS: ReadonlySet<string> = new Set(['cost.summary', 'config.show', 'config.update', 'server.log']);

export type FakeSupervisor = {
  home: AndoHome;
  /** The supervisor running now (replaced by `restart`). */
  readonly sup: RunningSupervisor;
  /** A workspace directory for sessions. */
  ws: string;
  /** Closes the current supervisor (idempotent) and starts a new one on the same home. */
  restart(): Promise<void>;
  /** Closes the supervisor and removes the home. */
  close(): Promise<void>;
};

/**
 * Makes `sup` answer the Phase 3 methods as a supervisor that predates them does: the router's own
 * unknown-method error. `SupervisorServer` dispatches every request through `server.router.dispatch`, so wrapping
 * that one function is the seam (no copied schema map needed).
 */
function makeLegacy(sup: RunningSupervisor): void {
  const router = sup.server.router;
  const dispatch = router.dispatch.bind(router);
  router.dispatch = (req, ctx) =>
    PHASE3_METHODS.has(req.method)
      ? Promise.reject(new AndoError('E_NOT_FOUND', `Unknown method: ${req.method}`, { method: req.method }))
      : dispatch(req, ctx);
}

/** A tmp home (`default_harness: fake`) with an in-process supervisor on the fake runtime. */
export async function startFakeSupervisor(opts: { legacy?: boolean } = {}): Promise<FakeSupervisor> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ando-desktop-'));
  const home = new AndoHome(path.join(dir, 'home'));
  home.init();
  writeYamlAtomic(home.configPath, ConfigSchema.parse({ schema_version: 1, default_harness: 'fake' }));
  const ws = path.join(dir, 'ws');
  mkdirSync(ws, { recursive: true });
  const run = async (): Promise<RunningSupervisor> => {
    const s = await runSupervisor({ home, version: 'test', runtimes: [new FakeRuntime()], exit: () => {} });
    if (opts.legacy === true) makeLegacy(s);
    return s;
  };
  let sup = await run();
  return {
    home,
    get sup() {
      return sup;
    },
    ws,
    restart: async () => {
      await sup.close();
      sup = await run();
    },
    close: async () => {
      await sup.close();
      removeTree(dir);
    },
  };
}
