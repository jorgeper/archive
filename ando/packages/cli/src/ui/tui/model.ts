import path from 'node:path';
import type { AndoHome, AuthStatus } from '@ando/core';
import {
  type AgentRecord,
  type AndoEvent,
  AndoError,
  type Change,
  type ChangeKind,
  type EventType,
  type InputRequest,
  type InputResponse,
  type McpRecord,
  type McpShowResult,
  type ServerStatus,
  type SessionListItem,
  type SessionRecord,
  type SkillRecord,
  type TurnRecord,
} from '@ando/protocol';
import { Client } from '../../client/connection.js';
import type { SessionShow } from '../../commands/session.js';
import { NOTABLE_TYPES, shortId } from '../notable.js';
import { type CommandResult, runCommand as runCommandLine } from './commands.js';
import { sortSessions } from './glyphs.js';
import { FocusStream } from './focus-stream.js';
import { reconnectWithBackoff, Sleeper } from './recovery.js';
import { Reloader } from './reloader.js';

export type Tab = 'sessions' | 'agents' | 'inbox' | 'skills' | 'mcp' | 'server';
export const TABS: readonly Tab[] = ['sessions', 'agents', 'inbox', 'skills', 'mcp', 'server'];

export type Connection =
  | { status: 'connected' }
  | { status: 'reconnecting'; attempt: number }
  | { status: 'disconnected'; reason: string };

export type Focused = {
  sessionId: string;
  /** From `session.show`, reloaded on the session's events. */
  show: SessionShow | null;
  /** Replay (after = last_event_seq − 200) plus live events, capped at 2000 (oldest dropped). */
  events: AndoEvent[];
  /** `session.turns`, loaded on demand (info view). */
  turns: TurnRecord[] | null;
  /** Another client holds the controller lease (from `session.show` or `E_CONTROLLER_HELD`). */
  readOnly: { client: string; since: string } | null;
};

export type MemoryEntry = {
  key: string;
  revision: number;
  sha256: string;
  bytes: number;
  created_at: string;
  updated_at: string;
  source_session_id: string | null;
};

export type TickerEntry = { ev: AndoEvent; agent: string };
export type Message = { kind: 'ok' | 'err'; text: string };

export type TuiSnapshot = {
  connection: Connection;
  tab: Tab;
  /** Sorted by `sortSessions()` (needs-you first, §4.11); completed tasks hidden when `hideCompleted`. */
  sessions: SessionListItem[];
  agents: AgentRecord[];
  /** Pending input requests, oldest first. */
  inbox: InputRequest[];
  skills: SkillRecord[];
  mcp: McpRecord[];
  server: { status: ServerStatus | null; auth: AuthStatus | null };
  /** The selected agent's memory keys (`memory.list`), loaded when the Agents selection settles. */
  memory: { agentId: string; entries: MemoryEntry[] } | null;
  /** `skill.show` / `mcp.show` of the selected row on those tabs, loaded when the selection settles. */
  detail: { skill: SkillRecord | null; mcp: McpShowResult | null };
  /** Session id, agent id, request id, skill name, mcp name; server: null. */
  selected: Record<Tab, string | null>;
  hideCompleted: boolean;
  /** Oldest first, capped at 200. */
  ticker: TickerEntry[];
  /** Each session's latest turn start, tool start or completed message, oldest first: the board's activity (§4.11). */
  activity: TickerEntry[];
  /** The settled selection on the Sessions tab, or the selected Inbox request's session. */
  focused: Focused | null;
  lease: { sessionId: string; leaseId: string } | null;
  message: Message | null;
  totals: { running: number; pending: number; cost_usd: number };
  serverVersion: string;
};

export type ConnectFn = (home: AndoHome, opts: { autostart: boolean; clientName: string }) => Promise<Client>;

export type TuiModelOptions = {
  home: AndoHome;
  autostart: boolean;
  clientName?: string;
  env?: NodeJS.ProcessEnv;
  selectDebounceMs?: number;
  reloadDebounceMs?: number;
  pollMs?: number;
  reconnectDelaysMs?: number[];
  /** Test hook: how a `Client` is obtained (default `Client.connect`). */
  connect?: ConnectFn;
};

const TICKER_CAP = 200;
const FOCUS_EVENTS_CAP = 2000;

/** What one reload refreshes; `focus` is the focused session's `session.show`. */
type ListKey = 'sessions' | 'inbox' | 'agents' | 'skills' | 'mcp' | 'server' | 'focus';
const LISTS: ListKey[] = ['sessions', 'inbox', 'agents', 'skills', 'mcp', 'server'];
const CHANGE_RELOADS: Record<ChangeKind, ListKey[]> = {
  agent: ['agents'],
  skill: ['skills'],
  mcp: ['mcp'],
  session: ['sessions', 'inbox'],
};
const NOTABLE: ReadonlySet<EventType> = new Set(NOTABLE_TYPES);
/** What the board's activity line reads; tool starts and messages are hidden from the ticker, so subscribed on top of it. */
const ACTIVITY_TYPES: EventType[] = ['turn.started', 'tool.started', 'message.completed'];
const ACTIVITY: ReadonlySet<EventType> = new Set(ACTIVITY_TYPES);
const SUBSCRIBED_TYPES: EventType[] = [...new Set([...NOTABLE_TYPES, ...ACTIVITY_TYPES])];
/** Events after which the session list, the inbox and the focused `session.show` may have changed. */
const reloadsOn = (t: EventType): boolean =>
  t.startsWith('turn.') || t.startsWith('session.') || t.startsWith('input.') || t === 'runtime.initialized';

const describe = (err: unknown): string =>
  err instanceof AndoError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
const isCode = (err: unknown, code: string): err is AndoError => err instanceof AndoError && err.code === code;
const byAge = (a: InputRequest, b: InputRequest): number => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);
const capped = <T>(list: T[], item: T, cap: number): T[] => (list.length >= cap ? [...list.slice(list.length - cap + 1), item] : [...list, item]);
/** `list` with `entry` replacing its session's entry, at the end. */
const latestPer = (list: TickerEntry[], entry: TickerEntry): TickerEntry[] => [...list.filter((t) => t.ev.session_id !== entry.ev.session_id), entry];

/** Methods a supervisor older than Phase 2 does not know: E_NOT_FOUND from them means "restart the supervisor". */
async function needsPhase2<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (!isCode(err, 'E_NOT_FOUND')) throw err;
    throw new AndoError('E_PROTOCOL_VERSION', 'the running supervisor is older than this CLI', { hint: 'ando server stop && ando server start' });
  }
}

const notConnected = (): AndoError => new AndoError('E_SERVER_UNAVAILABLE', 'not connected to the supervisor');

/**
 * The TUI's data layer (§6.9): owns the `Client`, the global subscription, the focused session's subscription, the
 * lease and every list, and exposes an immutable snapshot for `useSyncExternalStore`. Public actions never throw
 * for supervisor errors: they set `message` (`CODE: message`) and resolve. `start()` and `createSession()` are the
 * exceptions: their callers need the failure.
 */
export class TuiModel {
  readonly clientName: string;
  private readonly home: AndoHome;
  /** Whether a key-press reconnect may start a supervisor (the `--no-autostart` option). */
  readonly autostart: boolean;
  private readonly env: NodeJS.ProcessEnv;
  private readonly selectDebounceMs: number;
  private readonly pollMs: number;
  private readonly reconnectDelaysMs: number[];
  private readonly connectFn: ConnectFn;
  private readonly reloader: Reloader<ListKey>;
  private readonly listeners = new Set<() => void>();
  private readonly sleeper = new Sleeper();
  private readonly focus = new FocusStream((ev) => this.onFocusEvent(ev));

  private snap: TuiSnapshot;
  private conn: Client | null = null;
  private globalSub: string | null = null;
  private agentNames = new Map<string, string>();
  private allSessions: SessionListItem[] = [];
  private settleTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  /** Bumped by each recovery or manual reconnect; an older one stops at its next step. */
  private recoveryToken = 0;
  /** The user stopped the supervisor from here: the coming disconnect is expected, not a reason to reconnect. */
  private serverStopped = false;
  private stopped = false;
  private stopping: Promise<void> | null = null;

  constructor(opts: TuiModelOptions) {
    this.home = opts.home;
    this.autostart = opts.autostart;
    this.clientName = opts.clientName ?? 'ui';
    this.env = opts.env ?? process.env;
    this.selectDebounceMs = opts.selectDebounceMs ?? 150;
    this.pollMs = opts.pollMs ?? 10_000;
    this.reconnectDelaysMs = opts.reconnectDelaysMs ?? [500, 1000, 2000, 4000, 8000];
    this.connectFn = opts.connect ?? ((home, o) => Client.connect(home, o));
    this.reloader = new Reloader<ListKey>(opts.reloadDebounceMs ?? 200, (k) => this.load(k), (err) => this.fail(err));
    this.snap = {
      connection: { status: 'disconnected', reason: 'not started' },
      tab: 'sessions',
      sessions: [],
      agents: [],
      inbox: [],
      skills: [],
      mcp: [],
      server: { status: null, auth: null },
      memory: null,
      detail: { skill: null, mcp: null },
      selected: { sessions: null, agents: null, inbox: null, skills: null, mcp: null, server: null },
      hideCompleted: true,
      ticker: [],
      activity: [],
      focused: null,
      lease: null,
      message: null,
      totals: { running: 0, pending: 0, cost_usd: 0 },
      serverVersion: '',
    };
  }

  /** The live connection, or null while disconnected (tests reach the socket through it). */
  get client(): Client | null {
    return this.conn;
  }

  readonly getSnapshot = (): TuiSnapshot => this.snap;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Connects (autostart per options), loads every list, seeds the ticker and subscribes to the global stream. */
  async start(): Promise<void> {
    if (this.stopped) throw new Error('TuiModel.start() after stop()');
    await this.establish(this.autostart, this.recoveryToken);
  }

  /** Releases the lease, unsubscribes and closes (each best effort); clears every timer. Idempotent. */
  stop(): Promise<void> {
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  setTab(tab: Tab): void {
    if (tab === this.snap.tab) return;
    this.patch({ tab });
    if (tab !== 'sessions' && tab !== 'inbox') this.background(this.releaseLease());
    if (tab === 'server') this.background(this.loadAuth());
    this.scheduleSettle();
  }

  select(tab: Tab, id: string | null): void {
    if (this.snap.selected[tab] === id) return;
    this.patch({ selected: { ...this.snap.selected, [tab]: id } });
    if (tab === this.snap.tab) this.scheduleSettle();
  }

  /** Moves the selection by `delta` rows over the visible list, clamped at both ends. */
  move(tab: Tab, delta: number): void {
    const ids = this.idsOf(tab);
    if (ids.length === 0) return this.select(tab, null);
    const i = ids.indexOf(this.snap.selected[tab] ?? '');
    const next = i === -1 ? (delta < 0 ? ids.length - 1 : 0) : Math.min(ids.length - 1, Math.max(0, i + delta));
    this.select(tab, ids[next] ?? null);
  }

  toggleHideCompleted(): void {
    const hideCompleted = !this.snap.hideCompleted;
    this.patch({ hideCompleted, sessions: sortSessions(this.allSessions, hideCompleted) });
    this.keepSelectionValid('sessions');
  }

  setMessage(m: Message | null): void {
    this.patch({ message: m });
  }

  /** Fire-and-forget: `guard` rethrows non-Ando errors, which must become the footer message, never an unhandled rejection. */
  background(p: Promise<unknown>): void {
    p.catch((err: unknown) => this.setMessage({ kind: 'err', text: describe(err) }));
  }

  /** Sends a message to the selected session, taking its lease first (§6.7). */
  async send(text: string): Promise<void> {
    await this.guard(async () => {
      const id = this.actionSession();
      await this.withControl(id, (lease_id) => this.requireClient().call('session.send', { id, text, lease_id }));
      await this.reloader.now('sessions', 'focus');
    });
  }

  /** Answers `request` under its session's lease; on the Inbox the lease is released once the answer is sent. */
  async respond(request: InputRequest, response: InputResponse): Promise<void> {
    await this.guard(async () => {
      try {
        await this.withControl(request.session_id, (lease_id) =>
          this.requireClient().call('input.respond', { id: request.id, response, lease_id }),
        );
      } finally {
        if (this.snap.tab === 'inbox') await this.releaseLease();
      }
      await this.reloader.now('inbox', 'sessions', 'focus');
    });
  }

  interrupt(): Promise<void> {
    return this.lifecycle('interrupt', 'interrupted');
  }
  /** `id` pins the target (a confirm prompt answered after a reload); default is the current selection. */
  stopSession(id?: string): Promise<void> {
    return this.lifecycle('stop', 'stopped', id);
  }
  resume(): Promise<void> {
    return this.lifecycle('resume', 'resumed');
  }
  complete(): Promise<void> {
    return this.lifecycle('complete', 'task completed');
  }
  reopen(): Promise<void> {
    return this.lifecycle('reopen', 'task reopened');
  }

  async deleteSession(target?: string): Promise<void> {
    await this.guard(async () => {
      const id = target ?? this.actionSession();
      await this.requireClient().call('session.delete', { id, confirmed: true });
      this.setMessage({ kind: 'ok', text: `deleted ${shortId(id)}` });
      await this.reloader.now('sessions', 'inbox');
    });
  }

  /**
   * Creates a session (a relative workspace resolves against the cwd, as in the CLI), selects it on the Sessions
   * tab and returns its row. Throws the supervisor's error: the new-session form shows it next to the input.
   */
  async createSession(p: { agent: string; task: string; workspace?: string; model?: string }): Promise<SessionListItem> {
    let rec: SessionRecord;
    try {
      rec = await this.requireClient().call<SessionRecord>('session.create', {
        agent: p.agent,
        task: p.task,
        ...(p.workspace === undefined || p.workspace === '' ? {} : { workspace: path.resolve(process.cwd(), p.workspace) }),
        ...(p.model === undefined || p.model === '' ? {} : { model: p.model }),
      });
    } catch (err) {
      if (isCode(err, 'E_SERVER_UNAVAILABLE')) this.fail(err);
      throw err;
    }
    await this.reloader.now('sessions');
    this.setTab('sessions');
    this.select('sessions', rec.id);
    // The reload normally has the row; if it failed (message set) fall back to the record with empty aggregates.
    return this.allSessions.find((s) => s.id === rec.id) ?? { ...rec, cost_usd: 0, turn_count: 0, pending_inputs: 0, last_turn: null };
  }

  async loadTurns(): Promise<void> {
    await this.guard(async () => {
      const f = this.snap.focused;
      if (f === null) return;
      const turns = await this.requireClient().call<TurnRecord[]>('session.turns', { id: f.sessionId });
      this.patchFocused(f.sessionId, { turns });
    });
  }

  /** `auth.status` for the supervisor's default harness. */
  async loadAuth(): Promise<void> {
    await this.guard(async () => {
      const client = this.requireClient();
      const status = await client.call<ServerStatus>('server.status', {});
      const auth = await client.call<AuthStatus>('auth.status', { harness: status.config.default_harness });
      this.patch({ server: { status, auth } });
    });
  }

  async loadMemory(agentId: string): Promise<void> {
    await this.guard(async () => {
      const entries = await this.requireClient().call<MemoryEntry[]>('memory.list', { agent: agentId });
      this.patch({ memory: { agentId, entries } });
    });
  }

  /** The entry and its content, or null (the error is the footer message). */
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

  async updateAgent(ref: string, definition: unknown): Promise<void> {
    await this.mutate('agent.update', { ref, definition }, `updated ${ref}`, ['agents']);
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

  /** Stops the supervisor (no force). The disconnect that follows goes straight to the disconnected screen. */
  async stopServer(): Promise<void> {
    await this.guard(async () => {
      await this.requireClient().call('server.stop', { force: false });
      this.serverStopped = true;
      this.setMessage({ kind: 'ok', text: 'supervisor stopping' });
    });
  }

  /** The manual path (a key press): connect honouring `autostart`, then reload and resubscribe everything. */
  async reconnect(opts: { autostart: boolean }): Promise<void> {
    if (this.stopped) return;
    const token = ++this.recoveryToken;
    this.sleeper.cancelAll();
    this.dropConnection();
    this.patch({ connection: { status: 'reconnecting', attempt: 1 } });
    try {
      await this.establish(opts.autostart, token);
    } catch (err) {
      if (token !== this.recoveryToken || this.stopped) return;
      this.patch({ connection: { status: 'disconnected', reason: describe(err) }, message: { kind: 'err', text: describe(err) } });
    }
  }

  /**
   * One supervisor call for a form's `run`: throws the supervisor's error (the form shows it inline, keeping the
   * inputs); on success every list and the focused session reload, as after a `:` command.
   */
  async request<T>(method: string, params: unknown): Promise<T> {
    let res: T;
    try {
      res = await this.requireClient().call<T>(method, params);
    } catch (err) {
      if (isCode(err, 'E_SERVER_UNAVAILABLE')) this.fail(err);
      throw err;
    }
    await this.reloader.now(...LISTS, 'focus');
    await this.reloadSelectionDetail();
    return res;
  }

  /** The `:` line's runner over this model's connection; on exit 0 every list and the focused session reload. */
  async runCommand(line: string): Promise<CommandResult> {
    const client = this.conn;
    if (client === null) {
      const e = notConnected();
      return { argv: [], code: e.exitCode, stdout: '', stderr: `error[${e.code}]: ${e.message}`, refused: null };
    }
    const res = await runCommandLine(line, { client, home: this.home, env: this.env });
    if (res.code === 0) {
      await this.reloader.now(...LISTS, 'focus');
      await this.reloadSelectionDetail();
    }
    return res;
  }

  // ---- snapshot -----------------------------------------------------------------------------------------------

  private patch(p: Partial<TuiSnapshot>): void {
    this.snap = { ...this.snap, ...p };
    for (const l of [...this.listeners]) l();
  }

  private patchFocused(sessionId: string, p: Partial<Focused>): void {
    const f = this.snap.focused;
    if (f !== null && f.sessionId === sessionId) this.patch({ focused: { ...f, ...p } });
  }

  private totals(sessions: SessionListItem[], inbox: InputRequest[]): TuiSnapshot['totals'] {
    return {
      running: sessions.filter((s) => s.execution_state === 'running' || s.execution_state === 'waiting_for_input').length,
      pending: inbox.length,
      cost_usd: sessions.reduce((sum, s) => sum + s.cost_usd, 0),
    };
  }

  private idsOf(tab: Tab): string[] {
    switch (tab) {
      case 'sessions':
        return this.snap.sessions.map((s) => s.id);
      case 'agents':
        return this.snap.agents.map((a) => a.id);
      case 'inbox':
        return this.snap.inbox.map((r) => r.id);
      case 'skills':
        return this.snap.skills.map((s) => s.name);
      case 'mcp':
        return this.snap.mcp.map((m) => m.name);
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
        return () => {
          this.patch({ inbox: rows, totals: this.totals(this.allSessions, rows) });
          this.keepSelectionValid('inbox');
        };
      }
      case 'agents': {
        const agents = await c.call<AgentRecord[]>('agent.list', {});
        return () => {
          this.patch({ agents });
          this.keepSelectionValid('agents');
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
      case 'focus': {
        const id = this.snap.focused?.sessionId;
        if (id === undefined) return () => {};
        try {
          const show = await c.call<SessionShow>('session.show', { id });
          return () => this.commitShow(id, show);
        } catch (err) {
          // Deleted under us: the session list reload moves the selection; nothing to report.
          if (isCode(err, 'E_NOT_FOUND')) return () => {};
          throw err;
        }
      }
    }
  }

  private commitSessions(rows: SessionListItem[]): void {
    this.allSessions = rows;
    this.agentNames = new Map(rows.map((s) => [s.id, s.agent_name]));
    // Ticker entries that arrived before their session was listed get their agent now.
    const ticker = this.snap.ticker.some((t) => t.agent === '?')
      ? this.snap.ticker.map((t) => (t.agent === '?' ? { ...t, agent: this.agentOf(t.ev.session_id) } : t))
      : this.snap.ticker;
    this.patch({
      sessions: sortSessions(rows, this.snap.hideCompleted),
      ticker,
      totals: this.totals(rows, this.snap.inbox),
    });
    this.keepSelectionValid('sessions');
  }

  private commitShow(sessionId: string, show: SessionShow): void {
    const c = show.controller;
    const mine = c !== null && this.snap.lease !== null && c.lease_id === this.snap.lease.leaseId;
    this.patchFocused(sessionId, { show, readOnly: c === null || mine ? null : { client: c.client, since: c.acquired_at } });
  }

  private agentOf(sessionId: string): string {
    return this.agentNames.get(sessionId) ?? '?';
  }

  private async recentTicker(client: Client): Promise<TickerEntry[]> {
    const events = await needsPhase2(client.call<AndoEvent[]>('events.recent', { limit: TICKER_CAP, types: NOTABLE_TYPES }));
    return events.slice(-TICKER_CAP).map((ev) => ({ ev, agent: this.agentOf(ev.session_id) }));
  }

  private async recentActivity(client: Client): Promise<TickerEntry[]> {
    const events = await needsPhase2(client.call<AndoEvent[]>('events.recent', { limit: TICKER_CAP, types: ACTIVITY_TYPES }));
    return events.reduce<TickerEntry[]>((list, ev) => latestPer(list, { ev, agent: this.agentOf(ev.session_id) }), []);
  }

  // ---- pushes -------------------------------------------------------------------------------------------------

  private onGlobalEvent(ev: AndoEvent): void {
    const entry = { ev, agent: this.agentOf(ev.session_id) };
    const p: Partial<TuiSnapshot> = {};
    if (NOTABLE.has(ev.type)) p.ticker = capped(this.snap.ticker, entry, TICKER_CAP);
    if (ACTIVITY.has(ev.type)) p.activity = latestPer(this.snap.activity, entry);
    if (p.ticker !== undefined || p.activity !== undefined) this.patch(p);
    if (reloadsOn(ev.type)) {
      this.reloader.schedule('sessions', 'inbox');
      if (ev.session_id === this.snap.focused?.sessionId) this.reloader.schedule('focus');
    }
  }

  private onChange(c: Change): void {
    this.reloader.schedule(...CHANGE_RELOADS[c.kind]);
    if (c.kind === 'session' && c.id !== null && c.id === this.snap.focused?.sessionId) this.reloader.schedule('focus');
    // The detail pane of the selected skill / MCP server shows its own record: a change to it reloads it.
    // A deleted one has nothing to reload (the list reload moves the selection).
    if (c.op !== 'deleted' && this.conn !== null) {
      if (c.kind === 'skill' && c.name === this.snap.selected.skills) this.background(this.loadDetail('skills', c.name));
      if (c.kind === 'mcp' && c.name === this.snap.selected.mcp) this.background(this.loadDetail('mcp', c.name));
    }
  }

  private onFocusEvent(ev: AndoEvent): void {
    const f = this.snap.focused;
    if (f === null || ev.session_id !== f.sessionId) return;
    this.patch({ focused: { ...f, events: capped(f.events, ev, FOCUS_EVENTS_CAP) } });
    // Lease churn is not on the global stream; it changes the read-only state.
    if (ev.type === 'controller.acquired' || ev.type === 'controller.released') this.reloader.schedule('focus');
  }

  // ---- focus --------------------------------------------------------------------------------------------------

  private scheduleSettle(): void {
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      void this.settle();
    }, this.selectDebounceMs);
  }

  /** The Agents/Skills/MCP selection settled: load what its detail pane shows. */
  private loadSelectionDetail(): void {
    this.background(this.reloadSelectionDetail());
  }

  private async reloadSelectionDetail(): Promise<void> {
    const { tab, selected } = this.snap;
    const id = selected[tab];
    if (this.conn === null || id === null) return;
    if (tab === 'agents') await this.loadMemory(id);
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
    if (this.stopped) return;
    this.loadSelectionDetail();
    const target = this.focusTarget();
    if (target === (this.snap.focused?.sessionId ?? null)) return;
    if (this.snap.lease !== null && this.snap.lease.sessionId !== target) this.background(this.releaseLease());
    this.focus.drop(this.conn, { reset: true });
    if (target === null) {
      this.patch({ focused: null });
      return;
    }
    this.patch({ focused: { sessionId: target, show: null, events: [], turns: null, readOnly: null } });
    await this.openFocus(target, null);
  }

  /** Opens the focused session's stream from `after` (null: its last 200 events); failures become the message. */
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

  /** The session the action keys act on: the selected row on Sessions, else the focused session. */
  private actionSession(): string {
    const id = this.snap.tab === 'sessions' ? this.snap.selected.sessions : (this.snap.focused?.sessionId ?? null);
    if (id === null) throw new AndoError('E_VALIDATION', 'no session selected');
    return id;
  }

  /** Runs `fn` under this session's lease, acquiring it on first use (one lease at a time, §6.7). */
  private async withControl<T>(sessionId: string, fn: (leaseId: string) => Promise<T>): Promise<T> {
    const client = this.requireClient();
    let lease = this.snap.lease;
    if (lease !== null && lease.sessionId !== sessionId) {
      await this.releaseLease();
      lease = null;
    }
    if (lease === null) {
      try {
        const { lease_id } = await client.call<{ lease_id: string }>('control.acquire', { session: sessionId });
        // The selection moved on while acquiring: never keep a lease for a session the user left (§6.7).
        if (this.focusTarget() !== sessionId) {
          await client.call('control.release', { lease_id }).catch(() => {});
          throw new AndoError('E_CONFLICT', `the selection moved away from ${shortId(sessionId)}; nothing was sent`);
        }
        lease = { sessionId, leaseId: lease_id };
        this.patch({ lease });
        this.patchFocused(sessionId, { readOnly: null });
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
    return fn(lease.leaseId);
  }

  private async releaseLease(): Promise<void> {
    const lease = this.snap.lease;
    if (lease === null) return;
    this.patch({ lease: null });
    await this.conn?.call('control.release', { lease_id: lease.leaseId }).catch(() => {});
  }

  private async lifecycle(method: 'interrupt' | 'stop' | 'resume' | 'complete' | 'reopen', done: string, target?: string): Promise<void> {
    await this.guard(async () => {
      const id = target ?? this.actionSession();
      await this.requireClient().call(`session.${method}`, { id });
      this.setMessage({ kind: 'ok', text: `${done} ${shortId(id)}` });
      await this.reloader.now('sessions', 'inbox', 'focus');
    });
  }

  private async mutate(method: string, params: unknown, done: string, reload: ListKey[]): Promise<void> {
    await this.guard(async () => {
      await this.requireClient().call(method, params);
      this.setMessage({ kind: 'ok', text: done });
      await this.reloader.now(...reload);
    });
  }

  // ---- connection ---------------------------------------------------------------------------------------------

  private requireClient(): Client {
    if (this.conn === null) throw notConnected();
    return this.conn;
  }

  /** Supervisor errors become the footer message (or a recovery); anything else is a bug and propagates. */
  private async guard(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof AndoError)) throw err;
      this.fail(err);
    }
  }

  private fail(err: unknown): void {
    if (this.stopped) return;
    if (isCode(err, 'E_SERVER_UNAVAILABLE') && this.snap.connection.status === 'connected') {
      void this.recover(describe(err));
      return;
    }
    this.setMessage({ kind: 'err', text: describe(err) });
  }

  /**
   * Connect, load every list, seed the ticker, subscribe to the global stream, resubscribe the focused session
   * from its last seen seq. Throws (with the client closed) on any failure; a newer `token` supersedes this one.
   */
  private async establish(autostart: boolean, token: number): Promise<void> {
    const client = await this.connectFn(this.home, { autostart, clientName: this.clientName });
    if (this.stopped || token !== this.recoveryToken) {
      client.close();
      throw notConnected();
    }
    this.conn = client;
    this.serverStopped = false;
    try {
      const commits = await Promise.all(LISTS.map((k) => this.load(k)));
      for (const commit of commits) commit();
      const [ticker, activity] = await Promise.all([this.recentTicker(client), this.recentActivity(client)]);
      this.patch({ ticker, activity });
      this.globalSub = await needsPhase2(
        client.subscribeAll(
          { types: SUBSCRIBED_TYPES },
          {
            onEvent: (ev) => this.onGlobalEvent(ev),
            onChange: (c) => this.onChange(c),
            onEnd: (reason) => {
              if (this.conn === client) void this.recover(`connection lost (${reason})`);
            },
          },
        ),
      );
    } catch (err) {
      if (this.conn === client) this.conn = null;
      client.close();
      throw err;
    }
    this.patch({ connection: { status: 'connected' }, serverVersion: client.serverVersion });
    this.pollTimer = setInterval(() => {
      if (this.snap.connection.status === 'connected') this.reloader.schedule('sessions', 'inbox', 'focus');
    }, this.pollMs);
    this.pollTimer.unref();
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

  /** §6.9 after a lost connection: backoff while a supervisor is running (never autostart), else disconnected. */
  private async recover(reason: string): Promise<void> {
    if (this.stopped || this.snap.connection.status !== 'connected') return;
    const token = ++this.recoveryToken;
    this.dropConnection();
    if (this.serverStopped) return this.disconnected('supervisor stopped');
    const out = await reconnectWithBackoff(
      {
        socketPath: this.home.socketPath(),
        delays: this.reconnectDelaysMs,
        sleeper: this.sleeper,
        current: () => !this.stopped && token === this.recoveryToken,
        onAttempt: (attempt) => this.patch({ connection: { status: 'reconnecting', attempt } }),
        connect: () => this.establish(false, token),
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

  private async shutdown(): Promise<void> {
    this.stopped = true;
    this.recoveryToken += 1;
    this.sleeper.cancelAll();
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.reloader.clear();
    const client = this.conn;
    const lease = this.snap.lease;
    const globalSub = this.globalSub;
    this.conn = null;
    this.globalSub = null;
    this.focus.drop(client, { reset: false });
    if (client !== null) {
      if (lease !== null) await client.call('control.release', { lease_id: lease.leaseId }).catch(() => {});
      if (globalSub !== null) await client.unsubscribe(globalSub).catch(() => {});
      client.close();
    }
    if (lease !== null) this.patch({ lease: null });
  }
}
