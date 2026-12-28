import type {
  AuthStatus,
  PreparedSession,
  RuntimeAdapter,
  RuntimeCapabilities,
  RuntimeHandle,
  RuntimeHandlers,
  RuntimeTurn,
} from '@ando/core';
import { AndoError, type EventType, type InputResponse } from '@ando/protocol';
import { type FakeStep, parseScript } from './script.js';

export { type FakeStep, parseScript } from './script.js';

type Pending = { resolve: (r: InputResponse) => void };
type ActiveTurn = { turn_id: string; abort: AbortController; done: Promise<void>; crashed: boolean };

class Interrupted extends Error {}

class FakeHandle implements RuntimeHandle {
  private active: ActiveTurn | null = null;
  private pending = new Map<string, Pending>();
  private ended = false;
  private readonly runtimeSessionId: string;

  constructor(
    prep: PreparedSession,
    private readonly h: RuntimeHandlers,
  ) {
    this.runtimeSessionId = `fake-${prep.session.id}`;
    this.emit('runtime.initialized', null, {
      runtime_session_id: this.runtimeSessionId,
      model: 'fake',
      tools: [],
      skills: [],
      mcp_servers: [],
      inherited_settings: false,
    });
  }

  /**
   * Resolves before any handler callback fires: the walk starts on a later macrotask, matching a real
   * adapter whose events arrive asynchronously. Callers must not depend on callbacks preceding this resolve.
   */
  async send(turn: RuntimeTurn): Promise<void> {
    if (this.ended) throw new AndoError('E_STATE', 'Fake runtime has exited', { state: 'exited', action: 'send' });
    if (this.active !== null) throw new AndoError('E_BUSY', 'A turn is already active', { turn_id: this.active.turn_id });
    const steps = parseScript(turn.text);
    // Images are acknowledged, not interpreted: the note tells a test (or a reader of the log) what arrived.
    const images = turn.attachments ?? [];
    if (images.length > 0) {
      this.emit('progress.updated', turn.turn_id, {
        note: `received ${images.length} image${images.length === 1 ? '' : 's'}`,
        attachments: images.map((a) => a.name),
      });
    }
    const abort = new AbortController();
    const active: ActiveTurn = { turn_id: turn.turn_id, abort, done: Promise.resolve(), crashed: false };
    this.active = active;
    active.done = new Promise<void>((r) => setImmediate(r))
      .then(() => this.walk(active, steps))
      .catch(() => {})
      .finally(() => {
        if (this.active === active) this.active = null;
      });
  }

  async respondInput(native_ref: string, response: InputResponse): Promise<void> {
    const p = this.pending.get(native_ref);
    if (p === undefined) throw new AndoError('E_NOT_FOUND', `No pending input request: ${native_ref}`, { native_ref });
    this.pending.delete(native_ref);
    p.resolve(response);
  }

  async interrupt(): Promise<void> {
    const active = this.active;
    if (active === null) return;
    active.abort.abort();
    await active.done;
  }

  async stop(): Promise<void> {
    if (this.ended) return;
    await this.interrupt();
    if (this.ended) return;
    this.ended = true;
    this.h.onExit({ code: 0, reason: 'stopped' });
  }

  /** Test hook: the worker dies now, mid-turn or not. `onExit` fires with no `onTurnCompleted`. */
  crash(code: number): void {
    if (this.ended) return;
    this.ended = true;
    const active = this.active;
    this.active = null;
    this.pending.clear();
    if (active !== null) {
      active.crashed = true;
      active.abort.abort();
    }
    this.h.onExit({ code, reason: 'crashed' });
  }

  private emit(type: EventType, turn_id: string | null, payload: Record<string, unknown>): void {
    this.h.onEvent({ type, turn_id, payload });
  }

  /** Resolves after `ms`, or rejects with Interrupted as soon as the signal aborts. */
  private cancellable<T>(signal: AbortSignal, start: (resolve: (v: T) => void) => () => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal.aborted) return reject(new Interrupted());
      const cleanup = start((v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      });
      const onAbort = (): void => {
        cleanup();
        reject(new Interrupted());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async walk(active: ActiveTurn, steps: FakeStep[]): Promise<void> {
    const { turn_id, abort } = active;
    let completed = false;
    // Release the turn BEFORE notifying, so a send issued from the callback (or right after) is not E_BUSY.
    const release = (): boolean => {
      if (completed) return false;
      completed = true;
      if (this.active === active) this.active = null;
      this.pending.clear();
      return true;
    };
    const outcome = (status: 'success' | 'error' | 'interrupted', error: string | null = null): void => {
      if (!release()) return;
      this.h.onTurnCompleted({
        turn_id,
        status,
        runtime_session_id: this.runtimeSessionId,
        usage: null,
        cost_usd: null,
        error,
      });
    };
    let out = '';
    let seq = 0;
    const ask = async (kind: 'permission' | 'question', prompt: Parameters<RuntimeHandlers['onInputRequested']>[0]['prompt']): Promise<InputResponse> => {
      const native_ref = `fake-${turn_id}-${++seq}`;
      const answer = this.cancellable<InputResponse>(abort.signal, (resolve) => {
        this.pending.set(native_ref, { resolve });
        return () => this.pending.delete(native_ref);
      });
      this.h.onInputRequested({ native_ref, kind, prompt, turn_id });
      return answer;
    };

    // No `turn.started` here: the runner emits it together with the turn row.
    try {
      for (const step of steps) {
        if (abort.signal.aborted) throw new Interrupted();
        switch (step.kind) {
          case 'delta':
            out += step.text;
            this.emit('message.delta', turn_id, { text: step.text });
            break;
          case 'tool':
            this.emit('tool.started', turn_id, { tool_name: step.name, input: step.input });
            this.emit('tool.completed', turn_id, { tool_name: step.name, is_error: step.is_error ?? false });
            break;
          case 'permission': {
            const res = await ask('permission', { tool_name: step.tool_name, input: step.input, suggestions: [] });
            if (res.kind === 'permission' && res.behavior === 'deny') out += '[denied]';
            break;
          }
          case 'question': {
            const res = await ask('question', step.prompt);
            if (res.kind === 'question') out += `\n[answered] ${JSON.stringify(res.answers)}`;
            break;
          }
          case 'wait_ms':
            await this.cancellable<void>(abort.signal, (resolve) => {
              const t = setTimeout(resolve, step.ms);
              return () => clearTimeout(t);
            });
            break;
          case 'fail':
            outcome('error', step.error);
            return;
          case 'exit':
            this.ended = true;
            release();
            this.h.onExit({ code: step.code, reason: 'exited' });
            return;
        }
      }
      this.emit('message.completed', turn_id, { text: out });
      outcome('success');
    } catch (err) {
      if (completed || active.crashed) return;
      if (!(err instanceof Interrupted)) {
        outcome('error', err instanceof Error ? err.message : String(err));
        return;
      }
      try {
        this.emit('turn.interrupted', turn_id, {});
      } finally {
        outcome('interrupted');
      }
    }
  }
}

export class FakeRuntime implements RuntimeAdapter {
  readonly name = 'fake' as const;
  /** Test hook: the PreparedSession most recently passed to `start`. */
  lastPrepared: PreparedSession | null = null;
  private readonly handles = new Map<string, FakeHandle>();

  constructor(private readonly opts: { resumeSupported?: boolean } = {}) {}

  capabilities(): RuntimeCapabilities {
    return { resume: this.opts.resumeSupported ?? true, interrupt: true, permissions: true, questions: true, partial_messages: true, images: true };
  }

  async validate(_prep: PreparedSession): Promise<{ ok: true }> {
    return { ok: true };
  }

  async start(prep: PreparedSession, handlers: RuntimeHandlers): Promise<RuntimeHandle> {
    this.lastPrepared = prep;
    const handle = new FakeHandle(prep, handlers);
    this.handles.set(prep.session.id, handle);
    return handle;
  }

  /** Test hook: kill the most recent worker for `sessionId` as if its process died. */
  crash(sessionId: string, code: number): void {
    this.handles.get(sessionId)?.crash(code);
  }

  async authStatus(): Promise<AuthStatus> {
    return { runtime: 'fake', logged_in: true, source: 'fake', account: 'fake@example.invalid', plan: null, expires_at: null, instructions: '' };
  }
}
