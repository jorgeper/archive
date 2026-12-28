import { ProtocolClient } from '@ando/client';
import {
  type AgentRecord,
  type AndoEvent,
  AndoError,
  type AuthStatus,
  type Change,
  type ChangeKind,
  type ConfigShowResult,
  type CostSummary,
  type EventType,
  EventTypeSchema,
  type Harness,
  type InputRequest,
  type InputResponse,
  type McpRecord,
  type McpShowResult,
  type MemoryEntry,
  type ServerLogResult,
  type ServerStatus,
  type SessionListItem,
  type SessionRecord,
  type SessionShowResult,
  type SkillRecord,
  type TurnAttachment,
  type TurnRecord,
} from '@ando/protocol';
import type { Native } from '../native/native.js';
import { eventLine } from './event-line.js';
import { FEED_CAP } from './feed.js';
import { FocusStream } from './focus-stream.js';
import { shortId } from './format.js';
import { FEATURE_CALLS, gated } from './gate.js';
import { reconnectWithBackoff, Sleeper } from './recovery.js';
import { Reloader } from './reloader.js';
import type { DesktopSnapshot, Feature, FeedEntry, FeedFilter, Focused, SessionFilter, Tab, Toast } from './snapshot.js';
import { sortSessions } from './sort.js';

export type DesktopModelOptions = {
  native: Native;
  /** The Ando home; default `native.defaultHome()`. */
  home?: string;
  /** The hello client name (the supervisor appends `#n`); default `desktop`. */
  clientName?: string;
  selectDebounceMs?: number;
  reloadDebounceMs?: number;
  pollMs?: number;
  reconnectDelaysMs?: number[];
  /** The clock the UI reads ages and timers from; default `Date.now`. */
  now?: () => number;
  /** Sent with `cost.summary` so "today" is the user's day; default the local offset. */
  utcOffsetMinutes?: () => number;
  /** Whether native notifications are on (an app setting); default always. */
  notifications?: () => boolean;
};

const FOCUS_EVENTS_CAP = 2000;
const ACTIVITY_SEED = 200;
const TOAST_CAP = 20;
const LOG_LINES = 200;
/** How long `restartServer` waits for the stopped supervisor's disconnect before starting a new one. */
const RESTART_WAIT_MS = 10_000;

/** Events too chatty for the cross-session feed: streaming text, tool plumbing, progress and lease churn. */
const HIDDEN_IN_FEED: ReadonlySet<EventType> = new Set<EventType>([
  'message.delta',
  'message.completed',
  'tool.started',
  'tool.completed',
  'progress.updated',
  'controller.acquired',
  'controller.released',
]);
const NOTABLE_TYPES: EventType[] = EventTypeSchema.options.filter((t) => !HIDDEN_IN_FEED.has(t));
const NOTABLE: ReadonlySet<EventType> = new Set(NOTABLE_TYPES);
/** What the activity line reads; tool starts and messages are hidden from the feed, so subscribed on top of it. */
const ACTIVITY_TYPES: EventType[] = ['turn.started', 'tool.started', 'message.completed'];
const ACTIVITY: ReadonlySet<EventType> = new Set(ACTIVITY_TYPES);
/** The global subscription: every notable type plus the activity types. */
export const SUBSCRIBED_TYPES: EventType[] = [...new Set([...NOTABLE_TYPES, ...ACTIVITY_TYPES])];

/** What one reload refreshes; `focus` is the focused session's `session.show`, `costs` the cost summary. */
type ListKey = 'sessions' | 'inbox' | 'agents' | 'skills' | 'mcp' | 'server' | 'costs' | 'focus';
const LISTS: ListKey[] = ['sessions', 'inbox', 'agents', 'skills', 'mcp', 'server', 'costs'];
const CHANGE_RELOADS: Record<ChangeKind, ListKey[]> = {
  agent: ['agents', 'costs'],
  skill: ['skills'],
  mcp: ['mcp'],
  session: ['sessions', 'inbox', 'costs'],
};
/** Events after which the session list, the inbox and the focused `session.show` may have changed. */
const reloadsOn = (t: EventType): boolean =>
  t.startsWith('turn.') || t.startsWith('session.') || t.startsWith('input.') || t === 'runtime.initialized';
/** Each Phase 3 method's feature (the read methods plus `config.update`). */
const FEATURE_OF: Record<string, Feature> = Object.fromEntries(
  Object.entries(FEATURE_CALLS).flatMap(([f, methods]) => methods.map((m) => [m, f as Feature])),
);

const describe = (err: unknown): string =>
  err instanceof AndoError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
const isCode = (err: unknown, code: string): err is AndoError => err instanceof AndoError && err.code === code;
const byAge = (a: InputRequest, b: InputRequest): number => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);
const tail = <T>(list: T[], cap: number): T[] => (list.length > cap ? list.slice(list.length - cap) : list);
/** `list` with `entry` replacing its session's entry, at the end. */
const latestPer = (list: FeedEntry[], entry: FeedEntry): FeedEntry[] => [...list.filter((t) => t.ev.session_id !== entry.ev.session_id), entry];
const notConnected = (): AndoError => new AndoError('E_SERVER_UNAVAILABLE', 'not connected to the supervisor');
/** Node timers keep the process alive; a poll must not (browsers have no `unref`). */
const unref = (timer: unknown): void => (timer as { unref?: () => void }).unref?.();

/** The snapshot slices that belong to one Ando home (reset when the home changes). */
type PerHome = Pick<
  DesktopSnapshot,
  | 'socketPath'
  | 'serverVersion'
  | 'selected'
  | 'sessions'
  | 'allSessions'
  | 'agents'
  | 'inbox'
  | 'skills'
  | 'mcp'
  | 'server'
  | 'costs'
  | 'costsAgent'
  | 'agentCosts'
  | 'memory'
  | 'detail'
  | 'feed'
  | 'activity'
  | 'focused'
  | 'lease'
  | 'unavailable'
  | 'totals'
>;
const perHome = (): PerHome => ({
  socketPath: null,
  serverVersion: '',
  selected: { overview: null, sessions: null, agents: null, inbox: null, skills: null, mcp: null, memory: null, server: null },
  sessions: [],
  allSessions: [],
  agents: [],
  inbox: [],
  skills: [],
  mcp: [],
  server: { status: null, auth: null, config: null, log: null },
  costs: null,
  costsAgent: null,
  agentCosts: null,
  memory: null,
  detail: { skill: null, mcp: null },
  feed: [],
  activity: [],
  focused: null,
  lease: null,
  unavailable: {},
  totals: { running: 0, needsYou: 0, agents: 0, todayUsd: null },
});

/** Pushes received in one transport batch, applied in one patch at the next microtask. */
type Queued = { feed: FeedEntry[]; activity: FeedEntry[]; focus: AndoEvent[] };

/**
 * The desktop's data layer (a port of the TUI's `TuiModel`): owns the `ProtocolClient`, the global subscription,
 * the focused session's subscription, the lease and every list, and exposes an immutable snapshot for
 * `useSyncExternalStore`. Public actions never throw: supervisor errors become toasts (`CODE: message`).
 * `createSession()`, `request()` and `updateAgent()` are the exceptions: their forms show the failure inline.
 */
export class DesktopModel {
  readonly clientName: string;
  readonly now: () => number;
  private readonly native: Native;
  private readonly selectDebounceMs: number;
  private readonly pollMs: number;
  private readonly reconnectDelaysMs: number[];
  private readonly utcOffsetMinutes: () => number;
  private readonly notificationsOn: () => boolean;
  private readonly reloader: Reloader<ListKey>;
  private readonly listeners = new Set<() => void>();
  private readonly sleeper = new Sleeper();
  private readonly focus = new FocusStream(this.safe((ev: AndoEvent) => this.onFocusEvent(ev)));

  private snap: DesktopSnapshot;
  private homeOverride: string | null;
  private conn: ProtocolClient | null = null;
  private globalSub: string | null = null;
  private agentNames = new Map<string, string>();
  /** The agent whose summary `agentCosts` holds (`loadAgentCosts`); refreshed with every cost reload. */
  private agentCostsFor: string | null = null;
  private allSessions: SessionListItem[] = [];
  /** Feed entries that arrived while the feed was paused. */
  private held: FeedEntry[] = [];
  private queued: Queued | null = null;
  private badge: number | null = null;
  private nextToast = 1;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  /** Bumped by every start, stop, reconnect and recovery; an older one stops at its next step. */
  private token = 0;
  /** The user stopped the supervisor from here: the coming disconnect is expected, not a reason to reconnect. */
  private serverStopped = false;
  /** Between `start()` and `stop()`. */
  private active = false;
  private stopping: Promise<void> | null = null;

  constructor(opts: DesktopModelOptions) {
    this.native = opts.native;
    this.homeOverride = opts.home ?? null;
    this.clientName = opts.clientName ?? 'desktop';
    this.selectDebounceMs = opts.selectDebounceMs ?? 150;
    this.pollMs = opts.pollMs ?? 10_000;
    this.reconnectDelaysMs = opts.reconnectDelaysMs ?? [500, 1000, 2000, 4000, 8000];
    this.now = opts.now ?? (() => Date.now());
    this.utcOffsetMinutes = opts.utcOffsetMinutes ?? (() => -new Date().getTimezoneOffset());
    this.notificationsOn = opts.notifications ?? (() => true);
    this.reloader = new Reloader<ListKey>(opts.reloadDebounceMs ?? 200, (k) => this.load(k), (err) => this.fail(err));
    this.snap = {
      ...perHome(),
      connection: { status: 'connecting' },
      home: opts.home ?? '',
      tab: 'overview',
      sessionFilter: 'active',
      feedFilter: 'all',
      feedPaused: false,
      toasts: [],
    };
  }

  readonly getSnapshot = (): DesktopSnapshot => this.snap;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  // ---- connection: public -------------------------------------------------------------------------------------

  /**
   * Resolves the home, then connects to its supervisor; with none running, starts one (`starting`) and connects.
   * Any failure ends in `disconnected` with the reason. Never throws.
   */
  async start(): Promise<void> {
    if (this.stopping !== null) await this.stopping;
    this.active = true;
    const token = this.supersede();
    this.patch({ connection: { status: 'connecting' } });
    try {
      const home = this.homeOverride ?? (await this.native.defaultHome());
      if (!this.current(token)) return;
      if (home !== this.snap.home) this.patch({ home });
      const probe = await this.native.probe(await this.socketOf(home));
      if (!this.current(token)) return;
      if (probe === 'ok') await this.establish(token);
      else await this.launch(token);
    } catch (err) {
      if (this.current(token)) this.disconnected(describe(err));
    }
  }

  /** Releases the lease, unsubscribes and closes (each best effort); clears every timer. `start()` may follow. */
  stop(): Promise<void> {
    this.stopping ??= this.shutdown().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  /** Connects to a running supervisor (never starts one); with none, `disconnected: supervisor not running`. */
  async reconnect(): Promise<void> {
    if (!this.active) return;
    const token = this.supersede();
    this.patch({ connection: { status: 'connecting' } });
    try {
      const probe = await this.native.probe(await this.socketOf(this.snap.home));
      if (!this.current(token)) return;
      if (probe !== 'ok') return this.disconnected('supervisor not running');
      await this.establish(token);
    } catch (err) {
      if (this.current(token)) this.disconnected(describe(err));
    }
  }

  /** Starts the home's supervisor (`ando server start` through `Native`) and connects; a no-op while connected. */
  async startSupervisor(): Promise<void> {
    if (!this.active || this.snap.connection.status === 'connected') return;
    const token = this.supersede();
    try {
      await this.launch(token);
    } catch (err) {
      if (this.current(token)) this.disconnected(describe(err));
    }
  }

  /** Stops, forgets everything the previous home showed (lists, feed, totals, badge), then starts on `home`. */
  async setHome(home: string): Promise<void> {
    await this.stop();
    this.homeOverride = home;
    this.allSessions = [];
    this.agentNames = new Map();
    this.agentCostsFor = null;
    this.held = [];
    // The next inbox commit sets the dock badge to the new home's count.
    this.badge = null;
    this.patch({ ...perHome(), home });
    await this.start();
  }

  // ---- navigation ---------------------------------------------------------------------------------------------

  setTab(tab: Tab): void {
    if (tab === this.snap.tab) return;
    this.patch({ tab });
    if (tab !== 'sessions' && tab !== 'inbox') this.background(this.releaseLease());
    if (tab === 'server' && this.conn !== null) {
      this.background(this.loadAuth());
      this.background(this.loadConfig());
      this.background(this.loadLog());
    }
    this.scheduleSettle();
  }

  select(tab: Tab, id: string | null): void {
    if (this.snap.selected[tab] === id) return;
    this.patch({ selected: { ...this.snap.selected, [tab]: id } });
    if (tab === this.snap.tab) this.scheduleSettle();
  }

  setSessionFilter(f: SessionFilter): void {
    if (f === this.snap.sessionFilter) return;
    this.patch({ sessionFilter: f, sessions: sortSessions(this.allSessions, f) });
    this.keepSelectionValid('sessions');
  }

  setFeedFilter(f: FeedFilter): void {
    if (f !== this.snap.feedFilter) this.patch({ feedFilter: f });
  }

  /** Pausing holds new feed entries back; resuming adds them. */
  toggleFeedPaused(): void {
    if (!this.snap.feedPaused) return this.patch({ feedPaused: true });
    const feed = tail([...this.snap.feed, ...this.held], FEED_CAP);
    this.held = [];
    this.patch({ feedPaused: false, feed });
  }

  // ---- toasts -------------------------------------------------------------------------------------------------

  toast(kind: Toast['kind'], text: string): number {
    const id = this.nextToast++;
    this.patch({ toasts: tail([...this.snap.toasts, { id, kind, text }], TOAST_CAP) });
    return id;
  }

  dismissToast(id: number): void {
    if (this.snap.toasts.some((t) => t.id === id)) this.patch({ toasts: this.snap.toasts.filter((t) => t.id !== id) });
  }

  // ---- actions ------------------------------------------------------------------------------------------------

  /**
   * Sends a message (and its images, if any) to the selected session, taking its lease first (one lease at a time,
   * kept while selected). Resolves true once sent, false after a failure (already a toast), so the composer keeps
   * the text.
   */
  async send(text: string, attachments: TurnAttachment[] = []): Promise<boolean> {
    return this.guard(async () => {
      const id = this.actionSession();
      const params = attachments.length === 0 ? { id, text } : { id, text, attachments };
      await this.withControl(id, (lease_id) => this.requireClient().call('session.send', { ...params, lease_id }));
      await this.reloader.now('sessions', 'focus');
    });
  }

  /**
   * Answers `request`. On the Sessions tab with its session focused the lease is taken and kept, as for `send`;
   * anywhere else (Overview, Inbox) it is borrowed for the answer and released. Resolves true once answered, false
   * after a failure (already a toast).
   */
  async respond(request: InputRequest, response: InputResponse): Promise<boolean> {
    return this.guard(async () => {
      const sid = request.session_id;
      const answer = (lease_id: string): Promise<unknown> => this.requireClient().call('input.respond', { id: request.id, response, lease_id });
      if (this.snap.tab === 'sessions' && this.focusTarget() === sid) await this.withControl(sid, answer);
      else await this.borrowControl(sid, answer);
      await this.reloader.now('inbox', 'sessions', 'focus');
    });
  }

  /** The lifecycle actions act on `id`, else the selected session (Sessions tab) or the focused one. */
  interrupt(id?: string): Promise<void> {
    return this.lifecycle('interrupt', 'interrupted', id);
  }
  stopSession(id?: string): Promise<void> {
    return this.lifecycle('stop', 'stopped', id);
  }
  resume(id?: string): Promise<void> {
    return this.lifecycle('resume', 'resumed', id);
  }
  complete(id?: string): Promise<void> {
    return this.lifecycle('complete', 'task completed', id);
  }
  reopen(id?: string): Promise<void> {
    return this.lifecycle('reopen', 'task reopened', id);
  }

  async deleteSession(id?: string): Promise<void> {
    await this.guard(async () => {
      const target = this.actionSession(id);
      await this.requireClient().call('session.delete', { id: target, confirmed: true });
      this.toast('ok', `deleted ${shortId(target)}`);
      await this.reloader.now('sessions', 'inbox', 'costs');
    });
  }

  /**
   * Creates a session, selects it on the Sessions tab and returns its row. The workspace must already be
   * absolute (the app has no cwd; the form refuses relative paths). Throws the supervisor's error.
   */
  async createSession(p: {
    agent: string;
    task: string;
    workspace?: string;
    harness?: Harness;
    model?: string;
    effort?: string;
    allow_shared_workspace?: boolean;
  }): Promise<SessionListItem> {
    const given = (v: string | undefined): v is string => v !== undefined && v !== '';
    let rec: SessionRecord;
    try {
      rec = await this.requireClient().call<SessionRecord>('session.create', {
        agent: p.agent,
        task: p.task,
        ...(given(p.workspace) ? { workspace: p.workspace } : {}),
        ...(p.harness === undefined ? {} : { harness: p.harness }),
        ...(given(p.model) ? { model: p.model } : {}),
        ...(given(p.effort) ? { effort: p.effort } : {}),
        ...(p.allow_shared_workspace === undefined ? {} : { allow_shared_workspace: p.allow_shared_workspace }),
      });
    } catch (err) {
      if (isCode(err, 'E_SERVER_UNAVAILABLE')) this.fail(err);
      throw err;
    }
    await this.reloader.now('sessions');
    this.setTab('sessions');
    this.select('sessions', rec.id);
    // The reload normally has the row; if it failed (toasted) fall back to the record with empty aggregates.
    return this.allSessions.find((s) => s.id === rec.id) ?? { ...rec, cost_usd: 0, turn_count: 0, pending_inputs: 0, last_turn: null };
  }

  /**
   * One supervisor call for a form's submit: throws the supervisor's error (the form shows it inline, keeping the
   * inputs; a Phase 3 method on an older supervisor is `E_PROTOCOL_VERSION`); on success every list, the focused
   * session and the selection's detail reload.
   */
  async request<T>(method: string, params: unknown): Promise<T> {
    let res: T;
    try {
      const call = this.requireClient().call<T>(method, params);
      const feature = FEATURE_OF[method];
      res = await (feature === undefined ? call : gated(feature, call));
    } catch (err) {
      if (isCode(err, 'E_SERVER_UNAVAILABLE')) this.fail(err);
      throw err;
    }
    if (method === 'config.update') this.patch({ server: { ...this.snap.server, config: res as ConfigShowResult } });
    await this.reloader.now(...LISTS, 'focus');
    await this.reloadSelectionDetail();
    return res;
  }

  /**
   * `agent.update`, then the `done` toast and the agents reload. Throws the supervisor's error (the agent form shows a
   * validation error under its buttons; the editor hand-off toasts it); a lost connection also starts recovery.
   */
  async updateAgent(ref: string, definition: unknown, done = `updated ${ref}`): Promise<void> {
    try {
      await this.requireClient().call('agent.update', { ref, definition });
    } catch (err) {
      if (isCode(err, 'E_SERVER_UNAVAILABLE')) this.fail(err);
      throw err;
    }
    this.toast('ok', done);
    await this.reloader.now('agents');
  }
  async deleteAgent(ref: string): Promise<void> {
    await this.mutate('agent.delete', { ref, confirmed: true }, `deleted ${ref}`, ['agents']);
  }
  async removeSkill(name: string): Promise<void> {
    await this.mutate('skill.remove', { name }, `removed ${name}`, ['skills']);
  }
  async removeMcp(name: string): Promise<void> {
    await this.mutate('mcp.remove', { name }, `removed ${name}`, ['mcp']);
  }

  /** Stops the supervisor (no force). The disconnect that follows goes straight to `disconnected`. */
  async stopServer(): Promise<void> {
    await this.guard(async () => {
      await this.requireClient().call('server.stop', { force: false });
      this.serverStopped = true;
      this.toast('ok', 'supervisor stopping');
    });
  }

  /** `server.stop`, then (once its disconnect arrived) `startSupervisor`. `E_BUSY` (live workers) is a toast. */
  async restartServer(): Promise<void> {
    let stopped = false;
    await this.guard(async () => {
      await this.requireClient().call('server.stop', { force: false });
      this.serverStopped = true;
      stopped = true;
      this.toast('info', 'restarting the supervisor');
    });
    if (!stopped) return;
    await this.untilDisconnected(RESTART_WAIT_MS);
    await this.startSupervisor();
  }

  // ---- loads on demand ----------------------------------------------------------------------------------------

  async loadTurns(): Promise<void> {
    await this.guard(async () => {
      const f = this.snap.focused;
      if (f === null) return;
      const turns = await this.requireClient().call<TurnRecord[]>('session.turns', { id: f.sessionId });
      this.patchFocused(f.sessionId, { turns });
    });
  }

  /** `auth.status` for the supervisor's default harness (with a fresh `server.status`). */
  async loadAuth(): Promise<void> {
    await this.guard(async () => {
      const client = this.requireClient();
      const status = await client.call<ServerStatus>('server.status', {});
      const auth = await client.call<AuthStatus>('auth.status', { harness: status.config.default_harness });
      this.patch({ server: { ...this.snap.server, status, auth } });
    });
  }

  async loadMemory(agentId: string): Promise<void> {
    await this.guard(async () => {
      const entries = await this.requireClient().call<MemoryEntry[]>('memory.list', { agent: agentId });
      this.patch({ memory: { agentId, entries } });
    });
  }

  /** The entry and its content, or null (the error is a toast). */
  async readMemory(agentId: string, key: string): Promise<{ entry: MemoryEntry; content: string } | null> {
    let res: { entry: MemoryEntry; content: string } | null = null;
    await this.guard(async () => {
      res = await this.requireClient().call<{ entry: MemoryEntry; content: string }>('memory.read', { agent: agentId, key });
    });
    return res;
  }

  async loadDetail(tab: 'skills' | 'mcp', id: string): Promise<void> {
    await this.guard(async () => {
      const client = this.requireClient();
      if (tab === 'skills') {
        const skill = await client.call<SkillRecord>('skill.show', { name: id });
        this.patch({ detail: { ...this.snap.detail, skill } });
      } else {
        const mcp = await client.call<McpShowResult>('mcp.show', { name: id });
        this.patch({ detail: { ...this.snap.detail, mcp } });
      }
    });
  }

  /** `costs` becomes `agent`'s summary (all agents without one); `totals.todayUsd` is always every agent's. */
  async loadCosts(agent?: string): Promise<void> {
    this.patch({ costsAgent: agent ?? null });
    await this.reloader.now('costs');
  }

  /**
   * `agentCosts` becomes `agentId`'s summary (null: forgets it); `costs` stays every agent's. Gated with the `cost`
   * feature: on a supervisor without `cost.summary` it stays null.
   */
  async loadAgentCosts(agentId: string | null): Promise<void> {
    this.agentCostsFor = agentId;
    if (agentId === null) return this.patch({ agentCosts: null });
    await this.reloader.now('costs');
  }

  async loadConfig(): Promise<void> {
    await this.guard(async () => {
      const config = await this.feature('config', (c) => c.call<ConfigShowResult>('config.show', {}));
      if (config !== undefined) this.patch({ server: { ...this.snap.server, config } });
    });
  }

  async loadLog(): Promise<void> {
    await this.guard(async () => {
      const log = await this.feature('log', (c) => c.call<ServerLogResult>('server.log', { lines: LOG_LINES }));
      if (log !== undefined) this.patch({ server: { ...this.snap.server, log } });
    });
  }

  // ---- snapshot -----------------------------------------------------------------------------------------------

  private patch(p: Partial<DesktopSnapshot>): void {
    this.snap = { ...this.snap, ...p };
    for (const l of [...this.listeners]) l();
  }

  private patchFocused(sessionId: string, p: Partial<Focused>): void {
    const f = this.snap.focused;
    if (f !== null && f.sessionId === sessionId) this.patch({ focused: { ...f, ...p } });
  }

  private totals(over: Partial<DesktopSnapshot['totals']> = {}): DesktopSnapshot['totals'] {
    return {
      running: this.allSessions.filter((s) => s.execution_state === 'running' || s.execution_state === 'waiting_for_input').length,
      needsYou: this.snap.inbox.length,
      agents: this.snap.agents.length,
      todayUsd: this.snap.totals.todayUsd,
      ...over,
    };
  }

  private idsOf(tab: Tab): string[] {
    switch (tab) {
      case 'sessions':
        return this.snap.sessions.map((s) => s.id);
      case 'agents':
      case 'memory':
        return this.snap.agents.map((a) => a.id);
      case 'inbox':
        return this.snap.inbox.map((r) => r.id);
      case 'skills':
        return this.snap.skills.map((s) => s.name);
      case 'mcp':
        return this.snap.mcp.map((m) => m.name);
      case 'overview':
      case 'server':
        return [];
    }
  }

  /** After a list changes: a selection that left the list moves to its first row (or null). */
  private keepSelectionValid(tab: Tab): void {
    const ids = this.idsOf(tab);
    const cur = this.snap.selected[tab];
    if (cur === null ? ids.length > 0 : !ids.includes(cur)) this.select(tab, ids[0] ?? null);
  }

  // ---- loading ------------------------------------------------------------------------------------------------

  private async load(key: ListKey): Promise<() => void> {
    const c = this.requireClient();
    switch (key) {
      case 'sessions': {
        const rows = await c.call<SessionListItem[]>('session.list', {});
        return () => this.commitSessions(rows);
      }
      case 'inbox': {
        const rows = [...(await c.call<InputRequest[]>('input.list', { status: 'pending' }))].sort(byAge);
        return () => this.commitInbox(rows);
      }
      case 'agents': {
        const agents = await c.call<AgentRecord[]>('agent.list', {});
        return () => {
          this.patch({ agents });
          this.patch({ totals: this.totals() });
          this.keepSelectionValid('agents');
          this.keepSelectionValid('memory');
        };
      }
      case 'skills': {
        const skills = await c.call<SkillRecord[]>('skill.list', {});
        return () => {
          this.patch({ skills });
          this.keepSelectionValid('skills');
        };
      }
      case 'mcp': {
        const mcp = await c.call<McpRecord[]>('mcp.list', {});
        return () => {
          this.patch({ mcp });
          this.keepSelectionValid('mcp');
        };
      }
      case 'server': {
        const status = await c.call<ServerStatus>('server.status', {});
        return () => this.patch({ server: { ...this.snap.server, status } });
      }
      case 'costs':
        return this.loadCostSummary(c);
      case 'focus': {
        const id = this.snap.focused?.sessionId;
        if (id === undefined) return () => {};
        try {
          const show = await c.call<SessionShowResult>('session.show', { id });
          return () => this.commitShow(id, show);
        } catch (err) {
          // Deleted under us: the session list reload moves the selection; nothing to report.
          if (isCode(err, 'E_NOT_FOUND')) return () => {};
          throw err;
        }
      }
    }
  }

  /**
   * Every agent's summary (for `todayUsd`), plus `costsAgent`'s when one is set and `agentCostsFor`'s into
   * `agentCosts`; gated as the `cost` feature.
   */
  private async loadCostSummary(c: ProtocolClient): Promise<() => void> {
    if (this.snap.unavailable.cost !== undefined) return () => {};
    const utc_offset_minutes = this.utcOffsetMinutes();
    let all: CostSummary;
    try {
      all = await gated('cost', c.call<CostSummary>('cost.summary', { utc_offset_minutes }));
    } catch (err) {
      if (!isCode(err, 'E_PROTOCOL_VERSION')) throw err;
      const reason = describe(err);
      return () =>
        this.patch({ unavailable: { ...this.snap.unavailable, cost: reason }, costs: null, agentCosts: null, totals: this.totals({ todayUsd: null }) });
    }
    // Not gated: the method exists (it just answered); E_NOT_FOUND here is a deleted agent.
    const forAgent = (agent: string): Promise<CostSummary | null> =>
      c.call<CostSummary>('cost.summary', { agent, utc_offset_minutes }).catch((err: unknown) => {
        if (isCode(err, 'E_NOT_FOUND')) return null;
        throw err;
      });
    const agent = this.snap.costsAgent;
    const costs = agent === null ? all : await forAgent(agent);
    const one = this.agentCostsFor;
    const summary = one === null ? null : await forAgent(one);
    const agentCosts = one === null || summary === null ? null : { agentId: one, summary };
    return () => {
      // A newer `loadAgentCosts` asked for another agent while this one loaded: its own reload fills the slot.
      const slot = this.agentCostsFor === one ? { agentCosts } : {};
      this.patch({ costs, costsAgent: costs === null ? null : agent, ...slot, totals: this.totals({ todayUsd: all.today_usd }) });
    };
  }

  private commitSessions(rows: SessionListItem[]): void {
    this.allSessions = rows;
    this.agentNames = new Map(rows.map((s) => [s.id, s.agent_name]));
    // Feed entries that arrived before their session was listed get their agent now.
    const named = (list: FeedEntry[]): FeedEntry[] =>
      list.some((t) => t.agent === '?') ? list.map((t) => (t.agent === '?' ? { ...t, agent: this.agentOf(t.ev.session_id) } : t)) : list;
    this.held = named(this.held);
    this.patch({ sessions: sortSessions(rows, this.snap.sessionFilter), allSessions: rows, feed: named(this.snap.feed), activity: named(this.snap.activity) });
    this.patch({ totals: this.totals() });
    this.keepSelectionValid('sessions');
  }

  private commitInbox(rows: InputRequest[]): void {
    this.patch({ inbox: rows });
    this.patch({ totals: this.totals() });
    this.keepSelectionValid('inbox');
    if (rows.length !== this.badge) {
      this.badge = rows.length;
      this.background(this.native.setBadge(rows.length));
    }
  }

  private commitShow(sessionId: string, show: SessionShowResult): void {
    const c = show.controller;
    const mine = c !== null && this.snap.lease !== null && c.lease_id === this.snap.lease.leaseId;
    this.patchFocused(sessionId, { show, readOnly: c === null || mine ? null : { client: c.client, since: c.acquired_at } });
  }

  private agentOf(sessionId: string): string {
    return this.agentNames.get(sessionId) ?? '?';
  }

  /**
   * One call of `feature`'s method; undefined (with `unavailable[feature]` set to the reason) when the running
   * supervisor predates it, also for every later call on this connection.
   */
  private async feature<T>(feature: Feature, call: (c: ProtocolClient) => Promise<T>): Promise<T | undefined> {
    if (this.snap.unavailable[feature] !== undefined) return undefined;
    try {
      return await gated(feature, call(this.requireClient()));
    } catch (err) {
      if (!isCode(err, 'E_PROTOCOL_VERSION')) throw err;
      this.patch({ unavailable: { ...this.snap.unavailable, [feature]: describe(err) } });
      return undefined;
    }
  }

  private async recentFeed(client: ProtocolClient): Promise<FeedEntry[]> {
    const events = await client.call<AndoEvent[]>('events.recent', { limit: FEED_CAP, types: NOTABLE_TYPES });
    return tail(events, FEED_CAP).map((ev) => ({ ev, agent: this.agentOf(ev.session_id) }));
  }

  private async recentActivity(client: ProtocolClient): Promise<FeedEntry[]> {
    const events = await client.call<AndoEvent[]>('events.recent', { limit: ACTIVITY_SEED, types: ACTIVITY_TYPES });
    return events.reduce<FeedEntry[]>((list, ev) => latestPer(list, { ev, agent: this.agentOf(ev.session_id) }), []);
  }

  // ---- pushes -------------------------------------------------------------------------------------------------

  /** A handler that cannot throw into the transport's delivery loop (one bad event must not stop delivery). */
  private safe<A>(fn: (a: A) => void): (a: A) => void {
    return (a) => {
      try {
        fn(a);
      } catch (err) {
        this.toast('err', describe(err));
      }
    };
  }

  /** The current batch's queue; the first push of a batch schedules its flush. */
  private queue(): Queued {
    if (this.queued === null) {
      this.queued = { feed: [], activity: [], focus: [] };
      queueMicrotask(() => this.flushQueued());
    }
    return this.queued;
  }

  /** Applies one transport batch of pushes in a single patch (Review Focus 2: a delta flood is one patch per batch). */
  private flushQueued(): void {
    const q = this.queued;
    this.queued = null;
    if (q === null) return;
    const p: Partial<DesktopSnapshot> = {};
    if (q.feed.length > 0) {
      if (this.snap.feedPaused) this.held = tail([...this.held, ...q.feed], FEED_CAP);
      else p.feed = tail([...this.snap.feed, ...q.feed], FEED_CAP);
    }
    if (q.activity.length > 0) p.activity = q.activity.reduce(latestPer, this.snap.activity);
    const f = this.snap.focused;
    const events = f === null ? [] : q.focus.filter((ev) => ev.session_id === f.sessionId);
    if (f !== null && events.length > 0) p.focused = { ...f, events: tail([...f.events, ...events], FOCUS_EVENTS_CAP) };
    if (Object.keys(p).length > 0) this.patch(p);
  }

  private onGlobalEvent(ev: AndoEvent): void {
    // Pushes still in flight while `stop()` awaits its release and unsubscribe are dropped.
    if (!this.active) return;
    const entry = { ev, agent: this.agentOf(ev.session_id) };
    if (NOTABLE.has(ev.type)) this.queue().feed.push(entry);
    if (ACTIVITY.has(ev.type)) this.queue().activity.push(entry);
    if (reloadsOn(ev.type)) {
      this.reloader.schedule('sessions', 'inbox');
      if (ev.session_id === this.snap.focused?.sessionId) this.reloader.schedule('focus');
    }
    if (ev.type === 'turn.completed') this.reloader.schedule('costs');
    if (ev.type === 'input.requested') this.background(this.notifyInput(ev));
  }

  private onChange(c: Change): void {
    if (!this.active) return;
    // A kind this app does not know (a newer supervisor) reloads nothing.
    this.reloader.schedule(...(CHANGE_RELOADS[c.kind] ?? []));
    if (c.kind === 'session' && c.id !== null && c.id === this.snap.focused?.sessionId) this.reloader.schedule('focus');
    // The detail pane of the selected skill / MCP server shows its own record: a change to it reloads it.
    // A deleted one has nothing to reload (the list reload moves the selection).
    if (c.op !== 'deleted' && this.conn !== null) {
      if (c.kind === 'skill' && c.name === this.snap.selected.skills) this.background(this.loadDetail('skills', c.name));
      if (c.kind === 'mcp' && c.name === this.snap.selected.mcp) this.background(this.loadDetail('mcp', c.name));
    }
  }

  private onFocusEvent(ev: AndoEvent): void {
    this.queue().focus.push(ev);
    // Lease churn is not on the global stream; it changes the read-only state.
    if (ev.type === 'controller.acquired' || ev.type === 'controller.released') this.reloader.schedule('focus');
  }

  /** Something started waiting for the user while the window is in the background: a native notification. */
  private async notifyInput(ev: AndoEvent): Promise<void> {
    if (!this.notificationsOn() || (await this.native.isFocused())) return;
    // A session created a moment ago may not be listed yet.
    if (this.agentOf(ev.session_id) === '?') await this.reloader.now('sessions');
    const line = eventLine(ev);
    const body = line === null ? 'input' : [line.text, line.detail ?? ''].filter((s) => s !== '').join(' · ');
    await this.native.notify(`${this.agentOf(ev.session_id)} needs you`, body);
  }

  // ---- focus --------------------------------------------------------------------------------------------------

  private scheduleSettle(): void {
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      void this.settle();
    }, this.selectDebounceMs);
  }

  /** What the settled selection's detail pane shows, besides the focused session. */
  private async reloadSelectionDetail(): Promise<void> {
    const { tab, selected } = this.snap;
    const id = selected[tab];
    if (this.conn === null || id === null) return;
    if (tab === 'agents' || tab === 'memory') await this.loadMemory(id);
    else if (tab === 'skills' || tab === 'mcp') await this.loadDetail(tab, id);
  }

  private focusTarget(): string | null {
    const { tab, selected, inbox } = this.snap;
    if (tab === 'sessions') return selected.sessions;
    if (tab === 'inbox') return inbox.find((r) => r.id === selected.inbox)?.session_id ?? null;
    return null;
  }

  /** The selection settled: follow it with the focused session (and its subscription); the lease stays with it. */
  private async settle(): Promise<void> {
    if (!this.active) return;
    this.background(this.reloadSelectionDetail());
    const target = this.focusTarget();
    if (target === (this.snap.focused?.sessionId ?? null)) return;
    if (this.snap.lease !== null && this.snap.lease.sessionId !== target) this.background(this.releaseLease());
    this.focus.drop(this.conn, { reset: true });
    if (target === null) return this.patch({ focused: null });
    this.patch({ focused: { sessionId: target, show: null, events: [], turns: null, readOnly: null } });
    await this.openFocus(target, null);
  }

  /** Opens the focused session's stream from `after` (null: its last 200 events); failures become a toast. */
  private async openFocus(sessionId: string, after: number | null): Promise<void> {
    const client = this.conn;
    if (client === null) return;
    try {
      await this.focus.open(client, sessionId, after, (show) => this.commitShow(sessionId, show));
    } catch (err) {
      this.fail(err);
    }
  }

  // ---- control ------------------------------------------------------------------------------------------------

  /** `id`, else the selected row on Sessions, else the focused session. */
  private actionSession(id?: string): string {
    const target = id ?? (this.snap.tab === 'sessions' ? this.snap.selected.sessions : (this.snap.focused?.sessionId ?? null));
    if (target === null) throw new AndoError('E_VALIDATION', 'no session selected');
    return target;
  }

  /** `control.acquire`; `E_CONTROLLER_HELD` marks the focused session read-only (and is rethrown). */
  private async acquire(sessionId: string): Promise<string> {
    try {
      const { lease_id } = await this.requireClient().call<{ lease_id: string }>('control.acquire', { session: sessionId });
      return lease_id;
    } catch (err) {
      if (isCode(err, 'E_CONTROLLER_HELD')) {
        const d = err.details ?? {};
        const holder = typeof d['client'] === 'string' ? d['client'] : 'another client';
        const since = typeof d['acquired_at'] === 'string' ? d['acquired_at'] : '';
        this.patchFocused(sessionId, { readOnly: { client: holder, since } });
      }
      throw err;
    }
  }

  /** Runs `fn` under this session's lease, acquiring it on first use and keeping it while the session is focused. */
  private async withControl<T>(sessionId: string, fn: (leaseId: string) => Promise<T>): Promise<T> {
    let lease = this.snap.lease;
    if (lease !== null && lease.sessionId !== sessionId) {
      await this.releaseLease();
      lease = null;
    }
    if (lease === null) {
      const lease_id = await this.acquire(sessionId);
      // The selection moved on while acquiring: never keep a lease for a session the user left.
      if (this.focusTarget() !== sessionId) {
        await this.conn?.call('control.release', { lease_id }).catch(() => {});
        throw new AndoError('E_CONFLICT', `the selection moved away from ${shortId(sessionId)}; nothing was sent`);
      }
      lease = { sessionId, leaseId: lease_id };
      this.patch({ lease });
      this.patchFocused(sessionId, { readOnly: null });
    }
    return fn(lease.leaseId);
  }

  /** Runs `fn` under a lease held only for the call (the kept lease when it is this session's). */
  private async borrowControl<T>(sessionId: string, fn: (leaseId: string) => Promise<T>): Promise<T> {
    const lease = this.snap.lease;
    if (lease !== null && lease.sessionId === sessionId) return fn(lease.leaseId);
    await this.releaseLease();
    const lease_id = await this.acquire(sessionId);
    try {
      return await fn(lease_id);
    } finally {
      await this.conn?.call('control.release', { lease_id }).catch(() => {});
    }
  }

  private async releaseLease(): Promise<void> {
    const lease = this.snap.lease;
    if (lease === null) return;
    this.patch({ lease: null });
    await this.conn?.call('control.release', { lease_id: lease.leaseId }).catch(() => {});
  }

  private async lifecycle(method: 'interrupt' | 'stop' | 'resume' | 'complete' | 'reopen', done: string, id?: string): Promise<void> {
    await this.guard(async () => {
      const target = this.actionSession(id);
      await this.requireClient().call(`session.${method}`, { id: target });
      this.toast('ok', `${done} ${shortId(target)}`);
      await this.reloader.now('sessions', 'inbox', 'focus');
    });
  }

  private async mutate(method: string, params: unknown, done: string, reload: ListKey[]): Promise<void> {
    await this.guard(async () => {
      await this.requireClient().call(method, params);
      this.toast('ok', done);
      await this.reloader.now(...reload);
    });
  }

  // ---- errors -------------------------------------------------------------------------------------------------

  private requireClient(): ProtocolClient {
    if (this.conn === null) throw notConnected();
    return this.conn;
  }

  /** Every failure of a public action becomes a toast (or, for a lost connection, a recovery); true when `fn` succeeded. */
  private async guard(fn: () => Promise<void>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  /** Fire-and-forget: a rejection becomes a toast, never an unhandled rejection. */
  private background(p: Promise<unknown>): void {
    p.catch((err: unknown) => this.fail(err));
  }

  private fail(err: unknown): void {
    if (!this.active) return;
    if (isCode(err, 'E_SERVER_UNAVAILABLE') && this.snap.connection.status === 'connected') {
      void this.recover(describe(err));
      return;
    }
    this.toast('err', describe(err));
  }

  // ---- connection: internals ----------------------------------------------------------------------------------

  private current(token: number): boolean {
    return this.active && token === this.token;
  }

  /** Starts a new connection attempt: older attempts and recoveries stop at their next step. */
  private supersede(): number {
    this.token += 1;
    this.sleeper.cancelAll();
    this.dropConnection();
    return this.token;
  }

  /** `run/ready`'s socket, else `<home>/run/supervisor.sock`. */
  private async socketOf(home: string): Promise<string> {
    const ready = await this.native.ready(home);
    const sep = this.native.platform() === 'windows' ? '\\' : '/';
    return ready?.socket ?? [home.replace(/[\\/]+$/, ''), 'run', 'supervisor.sock'].join(sep);
  }

  /** `starting` → `Native.startSupervisor` → connect. A failed start ends in `disconnected` with its error. */
  private async launch(token: number): Promise<void> {
    this.patch({ connection: { status: 'starting' } });
    const res = await this.native
      .startSupervisor(this.snap.home)
      .catch((err: unknown): { ok: false; error: string } => ({ ok: false, error: describe(err) }));
    if (!this.current(token)) return;
    if (!res.ok) return this.disconnected(res.error);
    this.patch({ connection: { status: 'connecting' } });
    await this.establish(token);
  }

  /**
   * Connect, load every list, seed the feed and activity, subscribe to the global stream, resubscribe the focused
   * session from its last seen seq. Throws (with the client closed) on any failure; a newer `token` supersedes it.
   */
  private async establish(token: number): Promise<void> {
    const socketPath = await this.socketOf(this.snap.home);
    if (socketPath !== this.snap.socketPath) this.patch({ socketPath });
    const transport = await this.native.connect(socketPath);
    if (!this.current(token)) {
      transport.close();
      throw notConnected();
    }
    const client = await ProtocolClient.open(transport, { clientName: this.clientName });
    if (!this.current(token)) {
      client.close();
      throw notConnected();
    }
    this.conn = client;
    this.serverStopped = false;
    // A (re)started supervisor may be newer: every feature is tried again.
    this.patch({ unavailable: {} });
    try {
      const commits = await Promise.all(LISTS.map((k) => this.load(k)));
      for (const commit of commits) commit();
      const [feed, activity] = await Promise.all([this.recentFeed(client), this.recentActivity(client)]);
      this.held = [];
      this.patch({ feed, activity });
      this.globalSub = await client.subscribeAll(
        { types: SUBSCRIBED_TYPES },
        {
          onEvent: this.safe((ev: AndoEvent) => this.onGlobalEvent(ev)),
          onChange: this.safe((c: Change) => this.onChange(c)),
          onEnd: this.safe((reason: string) => {
            if (this.conn === client) void this.recover(`connection lost (${reason})`);
          }),
        },
      );
    } catch (err) {
      if (this.conn === client) this.conn = null;
      client.close();
      throw err;
    }
    // Superseded (stop, reconnect) while subscribing: never mark a stale attempt connected or arm its poll.
    if (!this.current(token)) {
      if (this.conn === client) this.conn = null;
      client.close();
      throw notConnected();
    }
    this.patch({ connection: { status: 'connected' }, serverVersion: client.serverVersion });
    this.pollTimer = setInterval(() => {
      if (this.snap.connection.status === 'connected') this.reloader.schedule('sessions', 'inbox', 'focus');
    }, this.pollMs);
    unref(this.pollTimer);
    const focused = this.snap.focused;
    if (focused !== null) await this.openFocus(focused.sessionId, this.focus.seq > 0 ? this.focus.seq : null);
  }

  /** Forgets the connection: subscriptions, lease (leases die with it), poll and pending reloads. */
  private dropConnection(): void {
    const client = this.conn;
    this.conn = null;
    this.globalSub = null;
    this.focus.drop(null, { reset: false });
    this.reloader.clear();
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.snap.lease !== null) this.patch({ lease: null });
    client?.close();
  }

  /** After a lost connection: backoff while a supervisor is running (never starting one), else disconnected. */
  private async recover(reason: string): Promise<void> {
    if (!this.active || this.snap.connection.status !== 'connected') return;
    const token = this.supersede();
    if (this.serverStopped) return this.disconnected('supervisor stopped');
    const out = await reconnectWithBackoff(
      {
        probe: async () => this.native.probe(await this.socketOf(this.snap.home)),
        delays: this.reconnectDelaysMs,
        sleeper: this.sleeper,
        current: () => this.current(token),
        onAttempt: (attempt) => this.patch({ connection: { status: 'reconnecting', attempt } }),
        connect: () => this.establish(token),
        fatal: (err) => isCode(err, 'E_PROTOCOL_VERSION'),
        describe,
      },
      reason,
    );
    if (out.kind === 'disconnected') this.disconnected(out.reason);
  }

  private disconnected(reason: string): void {
    this.patch({ connection: { status: 'disconnected', reason } });
  }

  /** Resolves once the connection is `disconnected`, or after `ms`. */
  private untilDisconnected(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        off();
        resolve();
      };
      const timer = setTimeout(done, ms);
      const off = this.subscribe(() => {
        if (this.snap.connection.status === 'disconnected') done();
      });
      if (this.snap.connection.status === 'disconnected') done();
    });
  }

  private async shutdown(): Promise<void> {
    this.active = false;
    this.token += 1;
    this.sleeper.cancelAll();
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.reloader.clear();
    this.queued = null;
    const client = this.conn;
    const lease = this.snap.lease;
    const globalSub = this.globalSub;
    this.conn = null;
    this.globalSub = null;
    this.focus.drop(client, { reset: true });
    if (client !== null) {
      if (lease !== null) await client.call('control.release', { lease_id: lease.leaseId }).catch(() => {});
      if (globalSub !== null) await client.unsubscribe(globalSub).catch(() => {});
      client.close();
    }
    this.patch({ lease: null, focused: null, connection: { status: 'disconnected', reason: 'stopped' } });
  }
}
