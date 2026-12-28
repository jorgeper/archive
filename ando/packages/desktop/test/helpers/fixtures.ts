import type {
  AgentRecord,
  AndoEvent,
  AuthStatus,
  ConfigShowResult,
  EventType,
  ExecutionState,
  InputRequest,
  McpRecord,
  MemoryEntry,
  ServerLogResult,
  ServerStatus,
  SessionListItem,
  SessionShowResult,
  SkillDrift,
  SkillRecord,
  TurnRecord,
} from '@ando/protocol';
import type { DesktopSnapshot, Focused, Tab } from '../../src/model/snapshot.js';

/** Pure fixtures for components and actions: literal snapshots, no supervisor. */
export const SESSION_ID = 'ses_0123456789abcdef';
export const AGENT_ID = 'agt_librarian';
export const AGENT = 'librarian';
export const REQUEST_ID = 'inp_0001';
export const SKILL = 'note-taking';
export const MCP = 'github';
const AT = '2026-11-08T10:00:00.000Z';

export function sessionItem(over: Partial<SessionListItem> = {}): SessionListItem {
  return {
    id: SESSION_ID,
    agent_id: AGENT_ID,
    agent_name: AGENT,
    agent_version: 1,
    harness: 'fake',
    task_objective: 'file my notes',
    task_status: 'open',
    execution_state: 'running',
    workspace: '/tmp/ws',
    model: 'claude-sonnet-5-5',
    effort: null,
    permission_mode: 'ask',
    runtime_session_id: null,
    active_turn_id: null,
    last_event_seq: 0,
    created_at: AT,
    updated_at: AT,
    state_reason: null,
    cost_usd: 0,
    turn_count: 1,
    pending_inputs: 0,
    last_turn: null,
    ...over,
  };
}

export function agentRecord(name = AGENT, id = AGENT_ID): AgentRecord {
  return {
    id,
    version: 1,
    created_at: AT,
    updated_at: AT,
    definition: {
      schema_version: 1,
      name,
      description: '',
      system_prompt: 'You file notes.',
      runtime: 'claude-code',
      model: { default: 'claude-sonnet-5-5', fallback: 'error' },
      skills: [],
      mcp_servers: [],
      memory: { access: 'read-write' },
      permissions: { mode: 'ask', disallowed_tools: [] },
      workspace: { allow_shared: false },
      inherit_user_settings: false,
    },
  };
}

export function inputRequest(over: Partial<InputRequest> = {}): InputRequest {
  return {
    id: REQUEST_ID,
    session_id: SESSION_ID,
    turn_id: 'trn_1',
    kind: 'permission',
    native_ref: 'n1',
    status: 'pending',
    prompt: { tool_name: 'Bash', input: { command: 'ls' }, suggestions: [] },
    created_at: AT,
    resolved_at: null,
    response: null,
    resolved_by: null,
    invalidated_reason: null,
    ...over,
  };
}

/** A pending question (one single-select question) for the selected session. */
export function questionRequest(over: Partial<InputRequest> = {}): InputRequest {
  return inputRequest({
    kind: 'question',
    prompt: { questions: [{ question: 'Which folder?', header: 'Folder', multiSelect: false, options: [{ label: 'notes', description: '' }] }] },
    ...over,
  });
}

export const skillRecord: SkillRecord = { name: SKILL, description: 'notes', path: '/skills/note-taking', sha256: 'abc', files: ['SKILL.md'] };
export const mcpRecord: McpRecord = { name: MCP, definition: { schema_version: 1, type: 'stdio', command: 'gh-mcp', args: [], env: {} }, path: '/mcp/github.yaml' };

/** A connected snapshot with one of everything, each selected; `state`/`pending`/`task` shape the session. */
export function snapshot(
  tab: Tab,
  opts: { state?: ExecutionState; pending?: number; task?: 'open' | 'completed'; disconnected?: boolean; kind?: 'permission' | 'question' } = {},
): DesktopSnapshot {
  const pending = opts.pending ?? 0;
  const state = opts.state ?? 'running';
  const session = sessionItem({ execution_state: state, pending_inputs: pending, task_status: opts.task ?? 'open' });
  return {
    connection: opts.disconnected === true ? { status: 'disconnected', reason: 'supervisor not running' } : { status: 'connected' },
    home: '/Users/me/.ando',
    socketPath: '/Users/me/.ando/run/supervisor.sock',
    serverVersion: '0.1.0',
    tab,
    selected: {
      overview: null,
      sessions: SESSION_ID,
      agents: AGENT_ID,
      inbox: pending > 0 ? REQUEST_ID : null,
      skills: SKILL,
      mcp: MCP,
      memory: AGENT_ID,
      server: null,
    },
    sessions: [session],
    allSessions: [session],
    agents: [agentRecord()],
    inbox: pending > 0 ? [opts.kind === 'question' ? questionRequest() : inputRequest()] : [],
    skills: [skillRecord],
    mcp: [mcpRecord],
    server: { status: null, auth: null, config: null, log: null },
    costs: null,
    costsAgent: null,
    agentCosts: null,
    memory: null,
    detail: { skill: null, mcp: null },
    sessionFilter: 'active',
    feedFilter: 'all',
    feedPaused: false,
    feed: [],
    activity: [],
    focused: null,
    lease: null,
    unavailable: {},
    totals: {
      running: state === 'running' || state === 'waiting_for_input' ? 1 : 0,
      needsYou: pending,
      agents: 1,
      todayUsd: 0,
    },
    toasts: [],
  };
}

// ---- the focused session (Sessions tab) ------------------------------------------------------------------------

let eventSeq = 0;

/** One event of the selected session; `seq` and `id` count up across calls. */
export function sessionEvent(type: EventType, payload: Record<string, unknown> = {}, over: Partial<AndoEvent> = {}): AndoEvent {
  eventSeq += 1;
  return { schema_version: 1, id: `evt_f${eventSeq}`, seq: eventSeq, session_id: SESSION_ID, turn_id: 'trn_1', ts: AT, type, payload, ...over };
}

export function turnRecord(over: Partial<TurnRecord> = {}): TurnRecord {
  return {
    id: 'trn_1',
    session_id: SESSION_ID,
    text: 'file my notes',
    status: 'success',
    started_at: AT,
    ended_at: AT,
    usage: null,
    cost_usd: null,
    error: null,
    ...over,
  };
}

/** `session.show` of `item` (the selected session): its agent's snapshot with `skills` pinned, `drift` and `pending`. */
export function sessionShow(
  item: SessionListItem = sessionItem(),
  opts: { skills?: string[]; drift?: SkillDrift[]; pending?: InputRequest[]; controller?: SessionShowResult['controller'] } = {},
): SessionShowResult {
  const { cost_usd: _c, turn_count: _t, pending_inputs: _p, last_turn: _l, ...session } = item;
  return {
    session,
    snapshot: {
      schema_version: 1,
      agent: agentRecord(item.agent_name, item.agent_id),
      workspace: item.workspace,
      model: item.model,
      effort: item.effort,
      skills: (opts.skills ?? []).map((name) => ({ name, dir: `skills/${name}`, sha256: `sha-${name}` })),
      mcp_servers: [],
      memory_dir: 'memory',
      created_at: item.created_at,
    },
    runtime: null,
    skill_drift: opts.drift ?? [],
    pending_inputs: opts.pending ?? [],
    controller: opts.controller ?? null,
  };
}

/** One turn of the focused log: you, streamed agent text (then completed), a tool and its result, a permission ask, the turn end. */
export function focusedEvents(): AndoEvent[] {
  return [
    sessionEvent('turn.started', { text: 'index the second brain' }),
    sessionEvent('message.delta', { text: "I'll rebuild " }),
    sessionEvent('message.delta', { text: 'the index.' }),
    sessionEvent('message.completed', { text: "I'll rebuild the index." }),
    sessionEvent('tool.started', { tool_name: 'Glob', tool_use_id: 'toolu_1', input: { pattern: '**/*.md' } }),
    sessionEvent('tool.completed', { tool_use_id: 'toolu_1', is_error: false, summary: '412 files' }),
    sessionEvent('input.requested', { kind: 'permission', prompt: { tool_name: 'Bash', input: { command: 'git push origin main' } } }),
    sessionEvent('turn.completed', { status: 'success', duration_ms: 41_000, cost_usd: 0.31 }),
  ];
}

/** The focused session for `item` (default: the fixture session), no turns loaded, not read-only. */
export function focusedSession(item: SessionListItem = sessionItem(), over: Partial<Focused> = {}): Focused {
  return { sessionId: item.id, show: sessionShow(item), events: [], turns: null, readOnly: null, ...over };
}

export const memoryEntry: MemoryEntry = {
  key: 'style/notes',
  revision: 3,
  sha256: 'x',
  bytes: 2048,
  created_at: AT,
  updated_at: AT,
  source_session_id: null,
};

// ---- the Server tab ---------------------------------------------------------------------------------------------

export function serverStatus(over: Partial<ServerStatus> = {}): ServerStatus {
  return {
    pid: 4242,
    version: '0.1.0',
    protocol: 1,
    home: '/Users/me/.ando',
    live_sessions: 1,
    uptime_s: 3725,
    config: { max_concurrent_sessions: 3, default_harness: 'claude-code' },
    harnesses: ['claude-code', 'fake'],
    clients: 2,
    ...over,
  };
}

export function authStatus(over: Partial<AuthStatus> = {}): AuthStatus {
  return {
    runtime: 'claude-code',
    logged_in: true,
    source: 'keychain',
    account: 'dev@example.com',
    plan: 'max',
    expires_at: '2026-12-01T00:00:00.000Z',
    instructions: 'Run `claude` and sign in, or set ANTHROPIC_API_KEY in your login shell.',
    ...over,
  };
}

export function configShow(over: Partial<ConfigShowResult> = {}): ConfigShowResult {
  const config = { schema_version: 1 as const, max_concurrent_sessions: 3, worker_idle_timeout_seconds: 900, default_harness: 'claude-code' as const };
  return { path: '/Users/me/.ando/config.yaml', config, effective: config, restart_required: false, ...over };
}

export function serverLog(lines: string[] = ['supervisor started', 'client desktop#1 connected', 'session ses_0123 started']): ServerLogResult {
  return { path: '/Users/me/.ando/logs/supervisor.log', lines };
}
