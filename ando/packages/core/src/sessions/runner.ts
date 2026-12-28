import fs from 'node:fs';
import path from 'node:path';
import {
  AndoError,
  type AttachmentRecord,
  type ExecutionState,
  type InputRequest,
  type InputResponse,
  type RuntimeEvent,
  type SessionRecord,
  type TurnAttachment,
  base64Bytes,
  imageExtension,
  newId,
} from '@ando/protocol';
import type { AndoConfig } from '../config.js';
import type { Database } from '../db/database.js';
import type { EventLog } from '../events/log.js';
import type { AndoHome } from '../home.js';
import type { PreparedSession, RuntimeAttachment, RuntimeHandle, RuntimeHandlers, TurnOutcome } from '../runtime/adapter.js';
import type { RuntimeRegistry } from '../runtime/registry.js';
import { nowIso } from '../time.js';
import { driftNote, skillDrift } from './drift.js';
import type { InputRequests } from './inputs.js';
import type { SessionRepo } from './repo.js';
import type { SessionService } from './service.js';
import { type SessionAction, TRANSITIONS, transition } from './state-machine.js';

export const DELTA_FLUSH_MS = 50;
export const DELTA_FLUSH_BYTES = 2048;

export type SessionRunnerDeps = {
  config: AndoConfig;
  home: AndoHome;
  repo: SessionRepo;
  service: SessionService;
  runtimes: RuntimeRegistry;
  log: EventLog;
  inputs: InputRequests;
  db: Database;
  /** Errors raised inside runtime callbacks and timers, which have no caller to throw to. Defaults to stderr. */
  onError?: (err: unknown, context: string) => void;
};

type Live = {
  session_id: string;
  /** null while the worker is starting. */
  handle: RuntimeHandle | null;
  /** Why the worker is starting; a `send` start holds a concurrency slot before the session is `running`. */
  starting: 'send' | 'resume' | null;
  idleTimer: NodeJS.Timeout | null;
  delta: { turn_id: string | null; text: string; timer: NodeJS.Timeout | null };
  stopping: Promise<void> | null;
  /** Set once the runner has let go of the worker; its later callbacks are ignored. */
  detached: boolean;
};

type TurnEnd = Pick<TurnOutcome, 'status' | 'usage' | 'cost_usd' | 'error'>;

const BUSY: ReadonlySet<ExecutionState> = new Set(['running', 'waiting_for_input']);

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Owns every live runtime worker. All execution-state changes after creation go through here, each applied
 * through the transition table inside a DB transaction together with its event.
 */
export class SessionRunner {
  private readonly live = new Map<string, Live>();

  constructor(private readonly deps: SessionRunnerDeps) {}

  liveCount(): number {
    return this.live.size;
  }

  hasHandle(sessionId: string): boolean {
    const e = this.live.get(sessionId);
    return e !== undefined && e.handle !== null && !e.detached;
  }

  /**
   * Starts a turn with `text` and the images in `attachments` (none by default). The images are checked against
   * the harness (`images` capability, `E_UNSUPPORTED`) before any work, saved under the session directory with
   * the turn row, and handed to the runtime with the text.
   */
  async send(sessionId: string, text: string, attachments: TurnAttachment[] = []): Promise<{ turn_id: string }> {
    const { repo, db } = this.deps;
    const s = repo.get(sessionId);
    if (attachments.length > 0 && !this.deps.runtimes.get(s.harness).capabilities().images) {
      throw new AndoError('E_UNSUPPORTED', `Runtime ${s.harness} does not take image attachments`, { harness: s.harness });
    }
    let entry = this.live.get(sessionId);
    if (entry !== undefined && (entry.handle === null || entry.stopping !== null)) {
      throw new AndoError('E_BUSY', `Session ${sessionId} worker is ${entry.handle === null ? 'starting' : 'stopping'}`, {
        state: s.execution_state,
      });
    }
    transition(s.execution_state, 'send'); // E_BUSY / E_STATE before any work
    if (s.active_turn_id !== null) {
      throw new AndoError('E_BUSY', `Session ${sessionId} is still finishing turn ${s.active_turn_id}`, {
        state: s.execution_state,
        turn_id: s.active_turn_id,
      });
    }
    // Both checks run on every send, also to an idle live worker: the limit and the writer rule are about turns.
    this.assertCapacity(sessionId);
    this.assertWorkspaceFree(s);
    if (entry === undefined) {
      entry = (await this.startWorker(sessionId, 'send')).entry;
    }
    const live = entry;
    const turn_id = newId('trn');
    let handle: RuntimeHandle;
    let saved: RuntimeAttachment[] = [];
    try {
      if (!this.isCurrent(live) || live.handle === null) {
        throw new AndoError('E_RUNTIME', `Worker for session ${sessionId} exited during start`, { session_id: sessionId });
      }
      handle = live.handle;
      saved = this.saveAttachments(sessionId, turn_id, attachments);
      const records = saved.map(
        (a): AttachmentRecord => ({
          kind: 'image',
          name: a.name,
          media_type: a.media_type,
          bytes: base64Bytes(a.data),
          path: path.relative(path.join(this.deps.home.sessions, sessionId), a.path),
        }),
      );
      db.transaction(() => {
        const cur = repo.get(sessionId);
        const next = transition(cur.execution_state, 'send');
        db.raw
          .prepare(`INSERT INTO turns (id, session_id, text, attachments, status, started_at) VALUES (?, ?, ?, ?, 'active', ?)`)
          .run(turn_id, sessionId, text, JSON.stringify(records), nowIso());
        repo.update(sessionId, { execution_state: next, active_turn_id: turn_id, state_reason: null });
        this.deps.log.append(sessionId, {
          type: 'turn.started',
          turn_id,
          payload: records.length === 0 ? { text } : { text, attachments: records },
        });
      });
    } catch (err) {
      for (const a of saved) fs.rmSync(a.path, { force: true });
      if (live.starting !== null || !this.isCurrent(live)) await this.discard(live);
      throw err;
    } finally {
      live.starting = null;
    }
    this.clearIdle(live);
    try {
      await handle.send({ turn_id, text, attachments: saved });
    } catch (err) {
      this.finishTurn(sessionId, turn_id, { status: 'error', usage: null, cost_usd: null, error: errorText(err) });
      this.armIdle(live);
      throw err;
    }
    return { turn_id };
  }

  /** Writes the turn's images under `<session dir>/attachments/<turn>-<n>.<ext>`; returns them with their paths. */
  private saveAttachments(sessionId: string, turnId: string, attachments: TurnAttachment[]): RuntimeAttachment[] {
    if (attachments.length === 0) return [];
    const dir = path.join(this.deps.home.sessions, sessionId, 'attachments');
    fs.mkdirSync(dir, { recursive: true });
    return attachments.map((a, i) => {
      const file = path.join(dir, `${turnId}-${i + 1}.${imageExtension(a.media_type)}`);
      fs.writeFileSync(file, Buffer.from(a.data, 'base64'));
      return { kind: 'image', media_type: a.media_type, name: a.name, data: a.data, path: file };
    });
  }

  async interrupt(sessionId: string): Promise<void> {
    const s = this.deps.repo.get(sessionId);
    const next = transition(s.execution_state, 'interrupt'); // E_STATE unless running/waiting
    const entry = this.live.get(sessionId);
    if (entry === undefined || entry.handle === null || entry.detached) {
      throw new AndoError('E_STATE', 'session has no live worker; resume first', { session_id: sessionId });
    }
    // Invalidate in the same transaction: an approval racing the (possibly slow) runtime interrupt must not be
    // recorded as resolved when nothing will deliver it.
    this.deps.db.transaction(() => {
      this.deps.repo.update(sessionId, { execution_state: next, state_reason: 'interrupted' });
      this.deps.inputs.invalidateForSession(sessionId, 'interrupted');
    });
    await entry.handle.interrupt();
  }

  stop(sessionId: string): Promise<void> {
    return this.stopWith(sessionId, 'stopped');
  }

  async resume(sessionId: string): Promise<SessionRecord> {
    const { repo, runtimes, db, log } = this.deps;
    const existing = this.live.get(sessionId);
    if (existing !== undefined) {
      if (existing.handle !== null && existing.stopping === null) return repo.get(sessionId);
      throw new AndoError('E_BUSY', `Session ${sessionId} worker is ${existing.handle === null ? 'starting' : 'stopping'}`, {
        session_id: sessionId,
      });
    }
    const s = repo.get(sessionId);
    if (!runtimes.get(s.harness).capabilities().resume) {
      throw new AndoError('E_UNSUPPORTED', `Runtime ${s.harness} does not support resume`, { harness: s.harness });
    }
    transition(s.execution_state, 'resume'); // E_STATE before starting anything
    const { entry, prep } = await this.startWorker(sessionId, 'resume');
    try {
      if (!this.isCurrent(entry)) {
        throw new AndoError('E_RUNTIME', `Worker for session ${sessionId} exited during start`, { session_id: sessionId });
      }
      db.transaction(() => {
        const next = transition(repo.get(sessionId).execution_state, 'resume');
        repo.update(sessionId, { execution_state: next, state_reason: null });
        log.append(sessionId, { type: 'session.resumed', turn_id: null, payload: { resume_id: prep.resume_id } });
      });
    } catch (err) {
      await this.discard(entry);
      throw err;
    } finally {
      entry.starting = null;
    }
    this.armIdle(entry);
    return repo.get(sessionId);
  }

  async respondInput(requestId: string, response: InputResponse, resolvedBy: string): Promise<InputRequest> {
    const { inputs, db } = this.deps;
    const req = inputs.get(requestId);
    const entry = this.live.get(req.session_id);
    const handle = entry !== undefined && !entry.detached && entry.stopping === null ? entry.handle : null;
    // Only a still-pending request gets these checks; a settled one falls through to claim's E_CONFLICT.
    if (req.status === 'pending') {
      if (handle === null) {
        throw new AndoError('E_STATE', 'session has no live worker; resume first', { session_id: req.session_id });
      }
      const state = this.deps.repo.get(req.session_id).execution_state;
      if (state !== 'waiting_for_input') {
        throw new AndoError('E_STATE', `session is not waiting for input (state: ${state})`, { state });
      }
    }
    // No await between the checks above and the claim: the guarded UPDATE decides any race (Review Focus 3).
    const claimed = db.transaction(() => {
      const c = inputs.claim(requestId, response, resolvedBy);
      if (inputs.list({ session_id: c.session_id, status: 'pending' }).length === 0) {
        this.tryApply(c.session_id, 'input_resolved');
      }
      return c;
    });
    if (handle === null || claimed.response === null) {
      throw new AndoError('E_INTERNAL', 'claimed a request without a live worker', { request_id: requestId });
    }
    await handle.respondInput(claimed.native_ref, claimed.response);
    return claimed;
  }

  reconcileOnStartup(): { recovered: string[] } {
    const { db, repo, inputs, log } = this.deps;
    const recovered: string[] = [];
    const ids = (
      db.raw
        .prepare(
          `SELECT id FROM sessions WHERE execution_state IN ('running', 'waiting_for_input', 'idle') OR active_turn_id IS NOT NULL
           ORDER BY created_at, id`,
        )
        .all() as Array<{ id: string }>
    ).map((r) => r.id);
    for (const id of ids) {
      if (this.live.has(id)) continue;
      db.transaction(() => {
        const s = repo.get(id);
        const reason = 'supervisor_restart';
        inputs.invalidateForSession(id, reason);
        this.abortActiveTurns(id, reason);
        if (s.execution_state !== 'running' && s.execution_state !== 'waiting_for_input' && s.execution_state !== 'idle') {
          repo.update(id, { active_turn_id: null });
          return;
        }
        const next = transition(s.execution_state, 'supervisor_restart');
        repo.update(id, { execution_state: next, active_turn_id: null, state_reason: reason });
        log.append(id, {
          type: next === 'recovery_required' ? 'session.recovery_required' : 'session.stopped',
          turn_id: null,
          payload: { reason },
        });
        if (next === 'recovery_required') recovered.push(id);
      });
    }
    return { recovered };
  }

  async shutdown(opts: { force: boolean }): Promise<void> {
    if (!opts.force && this.live.size > 0) {
      throw new AndoError('E_BUSY', `${this.live.size} session worker(s) still live; stop them or force shutdown`, {
        live_sessions: this.live.size,
      });
    }
    const entries = [...this.live.values()];
    this.live.clear();
    for (const e of entries) {
      e.detached = true;
      this.guard(`shutdown ${e.session_id}`, () => this.flush(e));
      this.clearTimers(e);
      this.guard(`shutdown ${e.session_id}`, () => this.markForcedStop(e.session_id));
    }
    await Promise.allSettled(
      entries.map(async (e) => {
        try {
          await e.handle?.stop();
        } catch (err) {
          this.report(err, `shutdown ${e.session_id}: stop`);
        }
      }),
    );
  }

  // ---- worker lifecycle -------------------------------------------------------------------------------------

  private assertCapacity(sessionId: string): void {
    const limit = this.deps.config.max_concurrent_sessions;
    const busy = new Set(
      (
        this.deps.db.raw
          .prepare(`SELECT id FROM sessions WHERE execution_state IN ('running', 'waiting_for_input')`)
          .all() as Array<{ id: string }>
      ).map((r) => r.id),
    );
    // Workers being started for a send hold a slot before their session turns `running`.
    for (const [id, e] of this.live) if (e.starting === 'send') busy.add(id);
    busy.delete(sessionId);
    if (busy.size >= limit) {
      throw new AndoError('E_CAPACITY', `Concurrency limit reached (${limit} running sessions)`, { limit, running: busy.size });
    }
  }

  /**
   * Refuses a send while another session writes to the same workspace, unless this session cannot write (`plan`)
   * or sharing was allowed (agent `workspace.allow_shared`, or `allow_shared_workspace` at create).
   */
  private assertWorkspaceFree(s: SessionRecord): void {
    const { repo } = this.deps;
    if (s.permission_mode === 'plan') return;
    if (repo.allowsSharedWorkspace(s.id) || repo.snapshot(s.id).agent.definition.workspace.allow_shared) return;
    const others = new Set(repo.activeWritersOn(s.workspace).map((w) => w.id));
    // Workers being started for a send are about to run; count them as writers too.
    for (const [id, e] of this.live) {
      if (e.starting !== 'send' || others.has(id)) continue;
      // The row can vanish if the session is deleted while its worker is starting; a missing row is not a writer.
      let o: SessionRecord;
      try {
        o = repo.get(id);
      } catch {
        continue;
      }
      if (o.workspace === s.workspace && o.permission_mode !== 'plan') others.add(id);
    }
    others.delete(s.id);
    if (others.size > 0) {
      throw new AndoError(
        'E_CONFLICT',
        // session.create's hint, phrased for a send: the flag is only honoured when given at create.
        `Workspace ${s.workspace} already has active writing sessions; wait for them, or create the session with --allow-shared-workspace`,
        { workspace: s.workspace, sessions: [...others] },
      );
    }
  }

  /** Reserves the session's slot synchronously, then prepares, validates and starts the worker. */
  private async startWorker(sessionId: string, why: 'send' | 'resume'): Promise<{ entry: Live; prep: PreparedSession }> {
    const entry: Live = {
      session_id: sessionId,
      handle: null,
      starting: why,
      idleTimer: null,
      delta: { turn_id: null, text: '', timer: null },
      stopping: null,
      detached: false,
    };
    this.live.set(sessionId, entry);
    try {
      const prep = this.deps.service.prepare(sessionId);
      for (const d of skillDrift(prep.session_dir, prep.snapshot)) {
        this.deps.log.append(sessionId, { type: 'progress.updated', turn_id: null, payload: { note: driftNote(d) } });
      }
      const adapter = this.deps.runtimes.get(prep.session.harness);
      const verdict = await adapter.validate(prep);
      if (!verdict.ok) {
        throw new AndoError('E_VALIDATION', `Runtime ${adapter.name} rejected the session: ${verdict.errors.join('; ')}`, {
          errors: verdict.errors,
        });
      }
      const handle = await adapter.start(prep, this.handlersFor(entry));
      entry.handle = handle;
      if (!this.isCurrent(entry)) {
        throw new AndoError('E_RUNTIME', `Worker for session ${sessionId} exited during start`, { session_id: sessionId });
      }
      return { entry, prep };
    } catch (err) {
      await this.discard(entry);
      throw err;
    }
  }

  /** Lets go of a worker without touching session state (used when a start cannot complete). */
  private async discard(entry: Live): Promise<void> {
    entry.detached = true;
    entry.starting = null;
    if (this.live.get(entry.session_id) === entry) this.live.delete(entry.session_id);
    this.clearTimers(entry);
    try {
      await entry.handle?.stop();
    } catch (err) {
      this.report(err, `discard ${entry.session_id}: stop`);
    }
  }

  private stopWith(sessionId: string, reason: string): Promise<void> {
    const entry = this.live.get(sessionId);
    if (entry?.stopping) return entry.stopping;
    if (entry !== undefined && entry.handle === null) {
      return Promise.reject(new AndoError('E_BUSY', `Session ${sessionId} worker is starting`, { session_id: sessionId }));
    }
    let s: SessionRecord;
    try {
      s = this.deps.repo.get(sessionId);
      transition(s.execution_state, 'stop'); // E_STATE (e.g. created, stopped)
    } catch (err) {
      return Promise.reject(err);
    }
    if (entry === undefined) {
      try {
        this.finalizeStop(sessionId, reason);
        return Promise.resolve();
      } catch (err) {
        return Promise.reject(err);
      }
    }
    entry.stopping = this.stopLive(entry, reason);
    return entry.stopping;
  }

  private async stopLive(entry: Live, reason: string): Promise<void> {
    const { repo } = this.deps;
    const id = entry.session_id;
    const handle = entry.handle as RuntimeHandle;
    this.clearIdle(entry);
    try {
      const s = repo.get(id);
      if (s.active_turn_id !== null) {
        if (BUSY.has(s.execution_state)) this.apply(id, 'interrupt', { state_reason: 'interrupted' });
        try {
          await handle.interrupt();
        } catch (err) {
          this.report(err, `stop ${id}: interrupt`);
        }
      }
      this.flush(entry);
      entry.detached = true;
      this.clearTimers(entry);
      try {
        await handle.stop();
      } catch (err) {
        this.report(err, `stop ${id}: stop`);
      }
      this.finalizeStop(id, reason);
    } finally {
      entry.detached = true;
      this.clearTimers(entry);
      if (this.live.get(id) === entry) this.live.delete(id);
    }
  }

  /** Ends any turn the runtime did not report, invalidates inputs, applies `stop` and records it. */
  private finalizeStop(id: string, reason: string): void {
    const { db, repo, inputs, log } = this.deps;
    db.transaction(() => {
      const s = repo.get(id);
      if (s.active_turn_id !== null) {
        this.finishTurn(id, s.active_turn_id, { status: 'interrupted', usage: null, cost_usd: null, error: null });
      }
      inputs.invalidateForSession(id, reason);
      const next = TRANSITIONS[repo.get(id).execution_state].stop;
      if (next === undefined) return; // e.g. the worker already exited and the session is stopped
      repo.update(id, { execution_state: next, active_turn_id: null, state_reason: reason });
      log.append(id, { type: 'session.stopped', turn_id: null, payload: { reason } });
    });
  }

  private markForcedStop(id: string): void {
    const { db, repo, inputs, log } = this.deps;
    const reason = 'forced_stop';
    db.transaction(() => {
      const s = repo.get(id);
      inputs.invalidateForSession(id, reason);
      this.abortActiveTurns(id, reason);
      if (BUSY.has(s.execution_state)) {
        const next = transition(s.execution_state, 'supervisor_restart'); // → recovery_required
        repo.update(id, { execution_state: next, active_turn_id: null, state_reason: reason });
        log.append(id, { type: 'session.recovery_required', turn_id: null, payload: { reason } });
        return;
      }
      const next = TRANSITIONS[s.execution_state].stop;
      if (next === undefined) {
        repo.update(id, { active_turn_id: null });
        return;
      }
      repo.update(id, { execution_state: next, active_turn_id: null, state_reason: reason });
      log.append(id, { type: 'session.stopped', turn_id: null, payload: { reason } });
    });
  }

  // ---- runtime callbacks ------------------------------------------------------------------------------------

  private handlersFor(entry: Live): RuntimeHandlers {
    const on =
      <A>(name: string, fn: (arg: A) => void) =>
      (arg: A): void => {
        if (!this.isCurrent(entry)) return;
        this.guard(`${name} ${entry.session_id}`, () => fn(arg));
      };
    return {
      onEvent: on('onEvent', (ev: RuntimeEvent) => this.onEvent(entry, ev)),
      onInputRequested: on('onInputRequested', (req: Parameters<RuntimeHandlers['onInputRequested']>[0]) =>
        this.onInputRequested(entry, req),
      ),
      onTurnCompleted: on('onTurnCompleted', (o: TurnOutcome) => this.onTurnCompleted(entry, o)),
      onExit: on('onExit', (info: { code: number | null; reason: string }) => this.onExit(entry, info)),
    };
  }

  private onEvent(entry: Live, ev: RuntimeEvent): void {
    if (ev.type === 'message.delta' && typeof ev.payload['text'] === 'string') {
      // Late deltas from a turn that already ended (e.g. after an interrupt) are dropped.
      if (ev.turn_id !== null && this.deps.repo.get(entry.session_id).active_turn_id !== ev.turn_id) return;
      this.bufferDelta(entry, ev.turn_id, ev.payload['text']);
      return;
    }
    this.flush(entry);
    // The runner is the single source of turn lifecycle events: `turn.started` is emitted by `send` with the turn
    // row, the terminal ones by onTurnCompleted / onExit. An adapter that still reports them would double-emit.
    if (ev.type === 'turn.started' || ev.type === 'turn.completed' || ev.type === 'turn.interrupted') return;
    this.deps.log.append(entry.session_id, ev);
    if (ev.type === 'runtime.initialized') this.setRuntimeSessionId(entry.session_id, ev.payload['runtime_session_id']);
  }

  private onInputRequested(entry: Live, req: Parameters<RuntimeHandlers['onInputRequested']>[0]): void {
    this.flush(entry);
    const id = entry.session_id;
    this.deps.db.transaction(() => {
      this.deps.inputs.create({ session_id: id, turn_id: req.turn_id, kind: req.kind, native_ref: req.native_ref, prompt: req.prompt });
      this.tryApply(id, 'input_requested');
    });
  }

  private onTurnCompleted(entry: Live, o: TurnOutcome): void {
    this.flush(entry);
    this.setRuntimeSessionId(entry.session_id, o.runtime_session_id);
    this.finishTurn(entry.session_id, o.turn_id, o);
    if (entry.stopping === null) this.armIdle(entry);
  }

  private onExit(entry: Live, info: { code: number | null; reason: string }): void {
    const { db, repo, inputs, log } = this.deps;
    const id = entry.session_id;
    try {
      this.flush(entry);
    } finally {
      entry.detached = true;
      this.clearTimers(entry);
      this.live.delete(id);
    }
    db.transaction(() => {
      const s = repo.get(id);
      inputs.invalidateForSession(id, 'worker_exit');
      const hadTurn = s.active_turn_id !== null;
      if (hadTurn) this.abortActiveTurns(id, info.reason);
      const next = TRANSITIONS[s.execution_state].worker_exit;
      if (next === undefined) {
        if (hadTurn) repo.update(id, { active_turn_id: null });
        return;
      }
      repo.update(id, { execution_state: next, active_turn_id: null, state_reason: 'worker_exit' });
      const type =
        next === 'failed' ? 'session.failed' : next === 'recovery_required' ? 'session.recovery_required' : 'session.stopped';
      log.append(id, { type, turn_id: null, payload: { code: info.code, reason: hadTurn ? info.reason : 'worker_exit' } });
    });
  }

  // ---- turns ------------------------------------------------------------------------------------------------

  /**
   * Records the end of an active turn: invalidates its leftover inputs, updates the row, applies the transition
   * and emits `turn.completed` / `turn.interrupted`. No-op when the turn is no longer active.
   */
  private finishTurn(id: string, turnId: string, end: TurnEnd): void {
    const { db, repo, inputs, log } = this.deps;
    db.transaction(() => {
      const row = db.raw.prepare('SELECT status, started_at FROM turns WHERE id = ? AND session_id = ?').get(turnId, id) as
        | { status: string; started_at: string }
        | undefined;
      if (row === undefined || row.status !== 'active') return;
      inputs.invalidateForSession(id, end.status === 'interrupted' ? 'interrupted' : 'turn_ended');
      const endedAt = nowIso();
      db.raw
        .prepare('UPDATE turns SET status = ?, ended_at = ?, usage = ?, cost_usd = ?, error = ? WHERE id = ?')
        .run(end.status, endedAt, end.usage == null ? null : JSON.stringify(end.usage), end.cost_usd, end.error, turnId);

      const s = repo.get(id);
      const patch: Partial<SessionRecord> = {};
      if (s.active_turn_id === turnId) patch.active_turn_id = null;
      const state = s.execution_state;
      if (end.status === 'interrupted') {
        // interrupt() already moved the session to `interrupted`; only a runtime-initiated interrupt lands here busy.
        if (BUSY.has(state)) Object.assign(patch, { execution_state: transition(state, 'interrupt'), state_reason: 'interrupted' });
      } else if (state !== 'interrupted') {
        const action: SessionAction = end.status === 'success' ? 'turn_success' : 'turn_error';
        // A success reported while we still show waiting_for_input: its inputs are gone, so it is running again.
        const from = state === 'waiting_for_input' && action === 'turn_success' ? 'running' : state;
        const next = TRANSITIONS[from][action];
        if (next !== undefined) Object.assign(patch, { execution_state: next, state_reason: action === 'turn_error' ? 'turn_error' : null });
      }
      if (Object.keys(patch).length > 0) repo.update(id, patch);
      log.append(id, {
        type: end.status === 'interrupted' ? 'turn.interrupted' : 'turn.completed',
        turn_id: turnId,
        payload: {
          status: end.status,
          usage: end.usage ?? null,
          cost_usd: end.cost_usd,
          error: end.error,
          duration_ms: Date.parse(endedAt) - Date.parse(row.started_at),
        },
      });
    });
  }

  /** Marks every still-active turn of the session `error` (worker exit, restart, forced stop). */
  private abortActiveTurns(id: string, error: string): void {
    const { db, log } = this.deps;
    const active = db.raw.prepare(`SELECT id, started_at FROM turns WHERE session_id = ? AND status = 'active'`).all(id) as Array<{
      id: string;
      started_at: string;
    }>;
    const endedAt = nowIso();
    for (const t of active) {
      db.raw.prepare(`UPDATE turns SET status = 'error', ended_at = ?, error = ? WHERE id = ?`).run(endedAt, error, t.id);
      log.append(id, {
        type: 'turn.completed',
        turn_id: t.id,
        payload: { status: 'error', usage: null, cost_usd: null, error, duration_ms: Date.parse(endedAt) - Date.parse(t.started_at) },
      });
    }
  }

  // ---- message.delta coalescing -----------------------------------------------------------------------------

  private bufferDelta(entry: Live, turnId: string | null, text: string): void {
    const buf = entry.delta;
    if (buf.text !== '' && buf.turn_id !== turnId) this.flush(entry);
    buf.turn_id = turnId;
    buf.text += text;
    if (Buffer.byteLength(buf.text) >= DELTA_FLUSH_BYTES) {
      this.flush(entry);
    } else if (buf.timer === null) {
      buf.timer = setTimeout(() => {
        buf.timer = null;
        this.guard(`flush ${entry.session_id}`, () => this.flush(entry));
      }, DELTA_FLUSH_MS);
      buf.timer.unref();
    }
  }

  private flush(entry: Live): void {
    const buf = entry.delta;
    if (buf.timer !== null) {
      clearTimeout(buf.timer);
      buf.timer = null;
    }
    if (buf.text === '') return;
    const { turn_id, text } = buf;
    buf.text = '';
    buf.turn_id = null;
    this.deps.log.append(entry.session_id, { type: 'message.delta', turn_id, payload: { text } });
  }

  // ---- timers and helpers -----------------------------------------------------------------------------------

  private armIdle(entry: Live): void {
    this.clearIdle(entry);
    const seconds = this.deps.config.worker_idle_timeout_seconds;
    if (seconds <= 0 || !this.isCurrent(entry)) return;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      if (!this.isCurrent(entry)) return;
      this.stopWith(entry.session_id, 'idle_timeout').catch((err: unknown) => this.report(err, `idle stop ${entry.session_id}`));
    }, seconds * 1000);
    entry.idleTimer.unref();
  }

  private clearIdle(entry: Live): void {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private clearTimers(entry: Live): void {
    this.clearIdle(entry);
    if (entry.delta.timer !== null) {
      clearTimeout(entry.delta.timer);
      entry.delta.timer = null;
    }
  }

  private isCurrent(entry: Live): boolean {
    return !entry.detached && this.live.get(entry.session_id) === entry;
  }

  private setRuntimeSessionId(id: string, value: unknown): void {
    if (typeof value !== 'string' || value === '') return;
    if (this.deps.repo.get(id).runtime_session_id !== value) this.deps.repo.update(id, { runtime_session_id: value });
  }

  private apply(id: string, action: SessionAction, patch: Partial<SessionRecord> = {}): SessionRecord {
    const next = transition(this.deps.repo.get(id).execution_state, action);
    return this.deps.repo.update(id, { ...patch, execution_state: next });
  }

  /** Applies `action` when the table allows it from the current state; otherwise leaves the session alone. */
  private tryApply(id: string, action: SessionAction): boolean {
    const next = TRANSITIONS[this.deps.repo.get(id).execution_state][action];
    if (next === undefined) return false;
    this.deps.repo.update(id, { execution_state: next });
    return true;
  }

  private guard(context: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.report(err, context);
    }
  }

  private report(err: unknown, context: string): void {
    if (this.deps.onError !== undefined) this.deps.onError(err, context);
    else process.stderr.write(`ando runner: ${context}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  }
}
