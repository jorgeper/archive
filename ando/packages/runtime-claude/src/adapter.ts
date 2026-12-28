import * as child_process from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AuthStatus, PreparedSession, RuntimeAdapter, RuntimeCapabilities, RuntimeHandle, RuntimeHandlers, RuntimeTurn } from '@ando/core';
import { AndoError, type InputResponse } from '@ando/protocol';
import { claudeAuthStatus } from './auth.js';
import { resolveMcpEnv } from './mcp-env.js';
import type { WorkerCommand, WorkerEvent } from './worker-protocol.js';

const READY_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 5_000;
const AUTH_CACHE_MS = 60_000;

export type ClaudeRuntimeOptions = {
  /** Worker entry to fork; defaults to the compiled `worker.js` next to this module. */
  workerPath?: string;
  fork?: typeof child_process.fork;
  readyTimeoutMs?: number;
  /** Env for the worker (and, minus `ANDO_*`, for the Claude child); defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Login probe; defaults to `claudeAuthStatus(env)` (`claude auth status`, no inference). */
  authStatus?: () => Promise<AuthStatus>;
  /** How long `validate` trusts a logged-in probe before probing again; default 60 s. */
  authCacheMs?: number;
};

class ClaudeHandle implements RuntimeHandle {
  private exited = false;
  private fatalError: string | null = null;
  private readonly exitWaiters: Array<() => void> = [];

  constructor(
    private readonly child: child_process.ChildProcess,
    private readonly h: RuntimeHandlers,
  ) {}

  /** Routes one worker event to the handlers (`ready` and `fatal` are handled by `start` and the exit reason). */
  dispatch(ev: WorkerEvent): void {
    switch (ev.t) {
      case 'event':
        return this.h.onEvent(ev.ev);
      case 'warning':
        return this.h.onEvent({ type: 'progress.updated', turn_id: null, payload: { note: ev.message } });
      case 'input':
        return this.h.onInputRequested({ native_ref: ev.native_ref, kind: ev.kind, prompt: ev.prompt, turn_id: ev.turn_id });
      case 'turn_done':
        return this.h.onTurnCompleted(ev.outcome);
      case 'fatal':
        this.fatalError = ev.error;
        return;
      case 'ready':
        return;
    }
  }

  /** The worker process ended: notify once and release `stop()` waiters. */
  exitedWith(code: number | null, signal: NodeJS.Signals | null, notify: boolean): void {
    if (this.exited) return;
    this.exited = true;
    for (const w of this.exitWaiters.splice(0)) w();
    if (!notify) return;
    const reason = this.fatalError !== null ? `fatal: ${this.fatalError}` : signal ? `signal ${signal}` : 'exit';
    this.h.onExit({ code, reason });
  }

  get failure(): string | null {
    return this.fatalError;
  }

  post(cmd: WorkerCommand, action: string): Promise<void> {
    if (this.exited || !this.child.connected) {
      return Promise.reject(new AndoError('E_STATE', 'Claude worker has exited', { state: 'exited', action }));
    }
    return new Promise((resolve, reject) => {
      this.child.send(cmd, (err) => {
        if (err) reject(new AndoError('E_RUNTIME', `could not reach the claude worker: ${err.message}`, { action }));
        else resolve();
      });
    });
  }

  send(turn: RuntimeTurn): Promise<void> {
    return this.post({ t: 'send', turn_id: turn.turn_id, text: turn.text, attachments: turn.attachments ?? [] }, 'send');
  }

  respondInput(native_ref: string, response: InputResponse): Promise<void> {
    return this.post({ t: 'respond', native_ref, response }, 'respond');
  }

  async interrupt(): Promise<void> {
    if (this.exited) return;
    await this.post({ t: 'interrupt' }, 'interrupt');
  }

  /** Asks the worker to stop; resolves when it exits, or SIGKILLs it after 5 s. */
  async stop(): Promise<void> {
    if (this.exited) return;
    const exited = new Promise<void>((resolve) => this.exitWaiters.push(resolve));
    const delivered = await this.post({ t: 'stop' }, 'stop').then(
      () => true,
      () => false,
    );
    if (!delivered) {
      // The worker cannot hear us: kill it now instead of waiting out the timeout.
      this.child.kill('SIGKILL');
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), STOP_TIMEOUT_MS);
    });
    const late = await Promise.race([exited.then(() => false), timedOut]);
    clearTimeout(timer);
    if (late && !this.exited) this.child.kill('SIGKILL');
  }
}

/** Claude Code runtime: one forked worker process per live session, driving the Agent SDK. */
export class ClaudeRuntime implements RuntimeAdapter {
  readonly name = 'claude-code' as const;
  private readonly workerPath: string;
  private readonly forkFn: typeof child_process.fork;
  private readonly readyTimeoutMs: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly probeAuth: () => Promise<AuthStatus>;
  private readonly authCacheMs: number;
  /** Until when a logged-in probe result is reused (only successes are cached, so a fresh login is seen at once). */
  private authOkUntil = 0;

  constructor(opts: ClaudeRuntimeOptions = {}) {
    this.workerPath = opts.workerPath ?? fileURLToPath(new URL('./worker.js', import.meta.url));
    this.forkFn = opts.fork ?? child_process.fork;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? READY_TIMEOUT_MS;
    this.env = opts.env ?? process.env;
    this.probeAuth = opts.authStatus ?? (() => claudeAuthStatus(this.env));
    this.authCacheMs = opts.authCacheMs ?? AUTH_CACHE_MS;
  }

  capabilities(): RuntimeCapabilities {
    return { resume: true, interrupt: true, permissions: true, questions: true, partial_messages: true, images: true };
  }

  /**
   * Runs before every worker start (send or resume). Throws `E_AUTH_REQUIRED` when Claude is not logged in and no
   * `ANTHROPIC_API_KEY` is set, instead of letting the first turn fail with an opaque worker error.
   */
  async validate(prep: PreparedSession): Promise<{ ok: true } | { ok: false; errors: string[] }> {
    const errors = resolveMcpEnv(prep.snapshot.mcp_servers, this.env).missing.map((m) => `MCP server ${m.server} needs env ${m.var}`);
    // Model check: needs a cached `supportedModels()` list, which costs a Claude session to fetch. Left for a
    // follow-up; until then an unknown model surfaces as a fatal worker error on the first turn.
    if (errors.length > 0) return { ok: false, errors };
    await this.assertLoggedIn();
    return { ok: true };
  }

  private async assertLoggedIn(): Promise<void> {
    if ((this.env['ANTHROPIC_API_KEY'] ?? '') !== '') return;
    if (Date.now() < this.authOkUntil) return;
    const status = await this.probeAuth();
    if (!status.logged_in) {
      throw new AndoError('E_AUTH_REQUIRED', 'Claude runtime is not logged in', {
        instructions: status.instructions,
        source: status.source,
      });
    }
    this.authOkUntil = Date.now() + this.authCacheMs;
  }

  start(prep: PreparedSession, handlers: RuntimeHandlers): Promise<RuntimeHandle> {
    const child = this.forkFn(this.workerPath, [], { serialization: 'json', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: this.env });
    const handle = new ClaudeHandle(child, handlers);
    return new Promise<RuntimeHandle>((resolve, reject) => {
      let settled = false;
      let started = false;
      const settle = (err: AndoError | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err === null) {
          started = true;
          return resolve(handle);
        }
        child.kill('SIGKILL');
        reject(err);
      };
      const timer = setTimeout(
        () => settle(new AndoError('E_RUNTIME', `claude worker did not become ready within ${this.readyTimeoutMs} ms`)),
        this.readyTimeoutMs,
      );
      child.on('message', (m) => {
        // A start that already failed (timeout, fatal) has no caller left to hear from this worker.
        if (settled && !started) return;
        const ev = m as WorkerEvent;
        handle.dispatch(ev);
        if (ev.t === 'ready') settle(null);
        else if (ev.t === 'fatal' && !settled) settle(new AndoError('E_RUNTIME', `claude worker failed to start: ${ev.error}`));
      });
      child.on('exit', (code, signal) => {
        if (!settled) {
          const why = handle.failure ?? (signal ? `signal ${signal}` : `code ${code}`);
          settle(new AndoError('E_RUNTIME', `claude worker exited before it was ready (${why})`));
        }
        // Before `start` resolved the caller has no handle, so the rejection is the only report.
        handle.exitedWith(code, signal, started);
      });
      child.on('error', (err) => {
        if (!settled) settle(new AndoError('E_RUNTIME', `could not start the claude worker: ${err.message}`));
      });
      child.send({ t: 'start', prep, env: { ...this.env } } satisfies WorkerCommand, (err) => {
        if (err) settle(new AndoError('E_RUNTIME', `could not reach the claude worker: ${err.message}`));
      });
    });
  }

  authStatus(): Promise<AuthStatus> {
    return this.probeAuth();
  }
}
