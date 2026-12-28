import type {
  AgentRecord,
  AndoEvent,
  AuthStatus,
  ConfigShowResult,
  CostSummary,
  InputRequest,
  McpRecord,
  McpShowResult,
  MemoryEntry,
  ServerLogResult,
  ServerStatus,
  SessionListItem,
  SessionShowResult,
  SkillRecord,
  TurnRecord,
} from '@ando/protocol';

export type Tab = 'overview' | 'sessions' | 'agents' | 'inbox' | 'skills' | 'mcp' | 'memory' | 'server';
export const TABS: readonly Tab[] = ['overview', 'sessions', 'agents', 'inbox', 'skills', 'mcp', 'memory', 'server'];

export type Connection =
  | { status: 'connected' }
  | { status: 'connecting' }
  | { status: 'starting' }
  | { status: 'reconnecting'; attempt: number }
  | { status: 'disconnected'; reason: string };

/** Phase 3 supervisor methods an older supervisor lacks; each is unavailable on its own (spec §11.2). */
export type Feature = 'cost' | 'config' | 'log';
export type StateClass = 'running' | 'waiting' | 'idle' | 'done' | 'failed';
export type SessionFilter = 'active' | 'done' | 'all';
export type FeedFilter = 'all' | 'needs-you' | 'errors';
export type FeedEntry = { ev: AndoEvent; agent: string };
export type Toast = { id: number; kind: 'ok' | 'err' | 'info'; text: string };

export type Focused = {
  sessionId: string;
  /** From `session.show`, reloaded on the session's events. */
  show: SessionShowResult | null;
  /** Replay (after = last_event_seq − 200) plus live events, seq order, capped at 2000 (oldest dropped). */
  events: AndoEvent[];
  /** `session.turns`, loaded on demand (inspector). */
  turns: TurnRecord[] | null;
  /** Another client holds the controller lease (from `session.show` or `E_CONTROLLER_HELD`). */
  readOnly: { client: string; since: string } | null;
};

export type DesktopSnapshot = {
  connection: Connection;
  /** The Ando home in use ('' until resolved). */
  home: string;
  /** The socket of the last connection attempt. */
  socketPath: string | null;
  serverVersion: string;
  tab: Tab;
  /** Session id, agent id, request id, skill name, MCP name, the Memory tab's agent id; overview/server: free. */
  selected: Record<Tab, string | null>;
  /** Sorted by `sortSessions()` under `sessionFilter`. */
  sessions: SessionListItem[];
  /** Every listed session whatever the filter, in `session.list` order (filter chip counts, per-agent counts). */
  allSessions: SessionListItem[];
  agents: AgentRecord[];
  /** Pending input requests, oldest first. */
  inbox: InputRequest[];
  skills: SkillRecord[];
  mcp: McpRecord[];
  server: { status: ServerStatus | null; auth: AuthStatus | null; config: ConfigShowResult | null; log: ServerLogResult | null };
  /** `cost.summary` for `costsAgent` (null: every agent). */
  costs: CostSummary | null;
  costsAgent: string | null;
  /**
   * One agent's `cost.summary` (the Agents tab's Cost sub-tab, `loadAgentCosts`), kept apart from `costs` so the
   * Overview's per-agent totals always cover every agent. Refreshed with every cost reload.
   */
  agentCosts: { agentId: string; summary: CostSummary } | null;
  memory: { agentId: string; entries: MemoryEntry[] } | null;
  /** `skill.show` / `mcp.show` of the selected row on those tabs, loaded when the selection settles. */
  detail: { skill: SkillRecord | null; mcp: McpShowResult | null };
  sessionFilter: SessionFilter;
  feedFilter: FeedFilter;
  /** While paused, new feed entries are held back and added on resume. */
  feedPaused: boolean;
  /** Cross-session notable events, oldest first, capped at `FEED_CAP`. */
  feed: FeedEntry[];
  /** Each session's latest turn start, tool start or completed message, oldest first. */
  activity: FeedEntry[];
  /** The settled selection on the Sessions tab, or the selected Inbox request's session. */
  focused: Focused | null;
  lease: { sessionId: string; leaseId: string } | null;
  /** Features the running supervisor lacks, with the `E_PROTOCOL_VERSION` reason. */
  unavailable: Partial<Record<Feature, string>>;
  totals: { running: number; needsYou: number; agents: number; todayUsd: number | null };
  /** Oldest first. */
  toasts: Toast[];
};

/**
 * `done` when the task is completed (whatever the execution state); else `waiting` when input is pending;
 * `running`; `failed` for failed and recovery_required; `idle` for created, idle, stopped and interrupted.
 */
export function stateClass(s: Pick<SessionListItem, 'execution_state' | 'task_status' | 'pending_inputs'>): StateClass {
  if (s.task_status === 'completed') return 'done';
  if (s.pending_inputs > 0 || s.execution_state === 'waiting_for_input') return 'waiting';
  switch (s.execution_state) {
    case 'running':
      return 'running';
    case 'failed':
    case 'recovery_required':
      return 'failed';
    default:
      return 'idle';
  }
}
