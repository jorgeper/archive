import type { AgentRecord, ExecutionState, InputRequest, McpRecord, SessionListItem, SkillRecord } from '@ando/protocol';
import { vi } from 'vitest';
import type { ActionContext, UiControls } from '../../src/ui/tui/actions/registry.js';
import type { Tab, TuiModel, TuiSnapshot } from '../../src/ui/tui/model.js';

/** Pure fixtures for the action registry: literal snapshots and `vi.fn()` stubs, no supervisor. */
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

const skill: SkillRecord = { name: SKILL, description: 'notes', path: '/skills/note-taking', sha256: 'abc', files: ['SKILL.md'] };
const mcp: McpRecord = { name: MCP, definition: { schema_version: 1, type: 'stdio', command: 'gh-mcp', args: [], env: {} }, path: '/mcp/github.yaml' };

/** A connected snapshot with one of everything, each selected; `state`/`pending` shape the session. */
export function snapshot(tab: Tab, opts: { state?: ExecutionState; pending?: number; task?: 'open' | 'completed'; disconnected?: boolean } = {}): TuiSnapshot {
  const session = sessionItem({ execution_state: opts.state ?? 'running', pending_inputs: opts.pending ?? 0, task_status: opts.task ?? 'open' });
  return {
    connection: opts.disconnected === true ? { status: 'disconnected', reason: 'connection refused' } : { status: 'connected' },
    tab,
    sessions: [session],
    agents: [agentRecord()],
    inbox: (opts.pending ?? 0) > 0 ? [inputRequest()] : [],
    skills: [skill],
    mcp: [mcp],
    server: { status: null, auth: null },
    memory: null,
    detail: { skill: null, mcp: null },
    selected: { sessions: SESSION_ID, agents: AGENT_ID, inbox: (opts.pending ?? 0) > 0 ? REQUEST_ID : null, skills: SKILL, mcp: MCP, server: null },
    hideCompleted: true,
    ticker: [],
    activity: [],
    focused: null,
    lease: null,
    message: null,
    totals: { running: 1, pending: opts.pending ?? 0, cost_usd: 0 },
    serverVersion: '0.1.0',
  };
}

const MODEL_METHODS = [
  'send', 'respond', 'interrupt', 'stopSession', 'resume', 'complete', 'reopen', 'deleteSession', 'createSession', 'loadTurns', 'loadAuth',
  'loadMemory', 'readMemory', 'updateAgent', 'deleteAgent', 'removeSkill', 'removeMcp', 'stopServer', 'reconnect', 'setTab',
  'select', 'toggleHideCompleted', 'setMessage', 'background', 'request',
] as const;

/** Every `TuiModel` method the actions call, as a resolved `vi.fn()`; `autostart` false. */
export function stubModel(): Record<(typeof MODEL_METHODS)[number], ReturnType<typeof vi.fn>> & { autostart: boolean } {
  const m = Object.fromEntries(MODEL_METHODS.map((k) => [k, vi.fn(async () => undefined)])) as Record<(typeof MODEL_METHODS)[number], ReturnType<typeof vi.fn>>;
  return { ...m, autostart: false };
}

export function stubUi(): { [K in keyof UiControls]: UiControls[K] extends (...args: never[]) => unknown ? ReturnType<typeof vi.fn> : UiControls[K] } {
  return {
    cwd: '/tmp',
    toast: vi.fn(),
    openForm: vi.fn(),
    closeOverlay: vi.fn(),
    focusDetail: vi.fn(),
    focusSidebar: vi.fn(),
    openCommandLine: vi.fn(),
    showResult: vi.fn(),
    openPalette: vi.fn(),
    toggleTicker: vi.fn(),
    quit: vi.fn(),
    editText: vi.fn(async () => ({ kind: 'unchanged' as const })),
    // No terminal sink by default: nothing is written.
    writeRaw: vi.fn(() => false),
  };
}

/** An `ActionContext` over `snapshot(tab, opts)` with stubbed model and ui (both returned for assertions). */
export function context(tab: Tab, opts: Parameters<typeof snapshot>[1] = {}) {
  const snap = snapshot(tab, opts);
  const model = stubModel();
  const ui = stubUi();
  const ctx: ActionContext = {
    tab,
    snapshot: snap,
    selected: snap.selected[tab],
    focused: snap.focused,
    connection: snap.connection,
    model: model as unknown as TuiModel,
    ui: ui as unknown as UiControls,
  };
  return { ctx, model, ui };
}
