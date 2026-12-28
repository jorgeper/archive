// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRecord, AndoEvent, CostSummary, EventType, ServerStatus } from '@ando/protocol';
import { sortSessions } from '../src/model/sort.js';
import type { DesktopSnapshot, FeedEntry } from '../src/model/snapshot.js';
import { agentRecord, inputRequest, questionRequest, sessionItem, snapshot } from './helpers/fixtures.js';
import { renderApp } from './helpers/render.js';

const NOW = Date.parse('2026-11-08T16:21:10.000Z');
const MIN = 60_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
/** Local wall-clock `HH:MM:SS`, as the feed prints it. */
const hms = (iso: string): string => new Date(iso).toTimeString().slice(0, 8);

const sWait = sessionItem({
  id: 'ses_wait',
  agent_id: 'agt_lib',
  agent_name: 'librarian',
  task_objective: 'index the second brain',
  execution_state: 'waiting_for_input',
  pending_inputs: 1,
  turn_count: 4,
  cost_usd: 0.87,
  updated_at: ago(4 * MIN),
});
const sAsk = sessionItem({
  id: 'ses_ask',
  agent_id: 'agt_scribe',
  agent_name: 'scribe',
  task_objective: 'daily notes',
  execution_state: 'waiting_for_input',
  pending_inputs: 1,
  turn_count: 2,
  cost_usd: 0.21,
  updated_at: ago(1 * MIN),
});
const sRun = sessionItem({
  id: 'ses_run',
  agent_id: 'agt_rev',
  agent_name: 'reviewer',
  task_objective: 'review PR 3',
  execution_state: 'running',
  turn_count: 1,
  cost_usd: 0.42,
  updated_at: ago(30_000),
  last_turn: { id: 'trn_r', status: 'active', started_at: ago(2 * MIN + 5000), ended_at: null },
});
const sIdle = sessionItem({
  id: 'ses_idle',
  agent_id: 'agt_lib',
  agent_name: 'librarian',
  task_objective: 'tag old notes',
  execution_state: 'idle',
  turn_count: 6,
  cost_usd: 0.67,
  updated_at: ago(60 * MIN),
  last_turn: { id: 'trn_i', status: 'success', started_at: ago(62 * MIN), ended_at: ago(60 * MIN) },
});
const sFail = sessionItem({
  id: 'ses_fail',
  agent_id: 'agt_plan',
  agent_name: 'planner',
  task_objective: 'phase 3 plan',
  execution_state: 'failed',
  state_reason: 'rate limited',
  turn_count: 3,
  cost_usd: 1.9,
  updated_at: ago(10 * MIN),
});
const sDone = sessionItem({
  id: 'ses_done',
  agent_id: 'agt_lib',
  agent_name: 'librarian',
  task_objective: 'weekly digest',
  execution_state: 'idle',
  task_status: 'completed',
  turn_count: 1,
  cost_usd: 0.05,
  updated_at: ago(120 * MIN),
});
const ALL = [sDone, sIdle, sFail, sRun, sAsk, sWait];

function agent(name: string, id: string, def: Partial<AgentRecord['definition']> = {}): AgentRecord {
  const a = agentRecord(name, id);
  return { ...a, definition: { ...a.definition, ...def } };
}
const AGENTS = [
  agent('librarian', 'agt_lib', {
    model: { default: 'claude-fable-5-1', fallback: 'error' },
    workspace: { default: '/Users/me/vault', allow_shared: false },
    skills: ['note-taking', 'tagging'],
    mcp_servers: ['filesystem'],
  }),
  agent('scribe', 'agt_scribe', { model: { default: 'claude-opus-5-5', fallback: 'error' }, workspace: { default: '/Users/me/vault/daily', allow_shared: false } }),
  agent('reviewer', 'agt_rev'),
  agent('planner', 'agt_plan'),
];
const COSTS: CostSummary = {
  total_usd: 2.77,
  today_usd: 1.2,
  by_day: [],
  by_session: [],
  by_agent: [
    { agent_id: 'agt_lib', agent_name: 'librarian', usd: 2.14 },
    { agent_id: 'agt_scribe', agent_name: 'scribe', usd: 0.21 },
    { agent_id: 'agt_rev', agent_name: 'reviewer', usd: 0.42 },
  ],
};

const rPerm = inputRequest({
  id: 'inp_perm',
  session_id: 'ses_wait',
  prompt: { tool_name: 'Bash', input: { command: 'git push origin main' }, suggestions: [] },
  created_at: ago(4 * MIN),
});
const rAsk = questionRequest({
  id: 'inp_ask',
  session_id: 'ses_ask',
  prompt: { questions: [{ question: 'Which folder should hold the notes?', header: 'Folder', multiSelect: false, options: [] }] },
  created_at: ago(1 * MIN),
});

let seq = 0;
const entry = (sessionId: string, agentName: string, type: EventType, payload: Record<string, unknown>, ts: string): FeedEntry => {
  const ev: AndoEvent = { schema_version: 1, id: `evt_${++seq}`, seq, session_id: sessionId, turn_id: 'trn_1', ts, type, payload };
  return { ev, agent: agentName };
};
// Oldest first, as the model keeps it.
const FEED: FeedEntry[] = [
  entry('ses_fail', 'planner', 'turn.completed', { status: 'error', error: 'rate limited' }, ago(170_000)),
  entry('ses_ask', 'scribe', 'input.requested', { kind: 'question', prompt: { questions: [{ question: 'Which folder should hold the notes?' }] } }, ago(12_000)),
  entry('ses_wait', 'librarian', 'turn.started', { text: 'index the second brain' }, ago(2000)),
  entry('ses_wait', 'librarian', 'input.requested', { kind: 'permission', prompt: { tool_name: 'Bash', input: { command: 'git push origin main' } } }, ago(1000)),
];
const ACTIVITY: FeedEntry[] = [entry('ses_run', 'reviewer', 'tool.started', { tool_name: 'Read', input: { file_path: 'packages/cli/src/ui/tui/keys.ts' } }, ago(3000))];

/** The mockup's Overview: two requests, five active sessions and one done, four agents, a four-line feed. */
function overview(over: Partial<DesktopSnapshot> = {}): DesktopSnapshot {
  const base = snapshot('overview');
  const filter = over.sessionFilter ?? 'active';
  return {
    ...base,
    sessions: sortSessions(ALL, filter),
    allSessions: ALL,
    agents: AGENTS,
    inbox: [rAsk, rPerm],
    costs: COSTS,
    feed: FEED,
    activity: ACTIVITY,
    totals: { running: 3, needsYou: 2, agents: 4, todayUsd: 1.2 },
    ...over,
  };
}

const grid = (name: string): HTMLElement => screen.getByRole('grid', { name });
const rowsOf = (name: string): HTMLElement[] => within(grid(name)).getAllByRole('row');
const rowWith = (name: string, text: string): HTMLElement => {
  const row = rowsOf(name).find((r) => r.textContent?.includes(text));
  if (row === undefined) throw new Error(`no ${name} row with ${text}`);
  return row;
};
/** A section's 26px header bar (its title is the h5 inside). */
const header = (title: string): HTMLElement => screen.getByRole('heading', { name: title }).parentElement!;
const cells = (row: HTMLElement): string[] => within(row).getAllByRole('cell').map((c) => c.textContent ?? '');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('Overview', () => {
  it('needs-you rows list pending requests oldest first with Allow/Deny for permissions and Answer for questions', async () => {
    const { model, ui, user } = renderApp(overview());
    const rows = rowsOf('Needs you');
    expect(rows).toHaveLength(2);

    const [perm, ask] = rows as [HTMLElement, HTMLElement];
    expect(cells(perm).slice(0, 4)).toEqual(['librarian', 'permission', 'Bash git push origin main · index the second brain', '4m']);
    expect(within(perm).getByText('git push origin main').className).toContain('dim');
    expect(within(perm).getByText('· index the second brain').className).toContain('dim');
    const waitingDot = perm.querySelector('.dot')!;
    expect(waitingDot.className).toContain('state-waiting');
    expect(waitingDot.className).toContain('glow');
    expect(waitingDot.className).toContain('is-live');
    const allow = within(perm).getByRole('button', { name: 'Allow' });
    const deny = within(perm).getByRole('button', { name: 'Deny' });
    expect(allow.className).toContain('btn--primary');
    expect(deny.className).toContain('danger');
    expect(within(perm).queryByRole('button', { name: 'Answer' })).toBeNull();

    expect(cells(ask).slice(0, 4)).toEqual(['scribe', 'question', 'Which folder should hold the notes? · daily notes', '1m']);
    const answer = within(ask).getByRole('button', { name: 'Answer' });
    expect(answer.className).toContain('btn--primary');
    expect(within(ask).queryByRole('button', { name: 'Allow' })).toBeNull();

    // The header: count and the oldest request's age.
    expect(header('Needs you').textContent).toBe('Needs you2 · oldest 4m');

    // Answer takes the question to its session's card.
    await user.click(answer);
    expect(ui.goTo).toHaveBeenCalledWith('sessions', 'ses_ask');
    expect(ui.focusCard).toHaveBeenCalled();
    expect(model.setTab).toHaveBeenLastCalledWith('sessions');
    expect(model.respond).not.toHaveBeenCalled();
  });

  it('Allow responds allow and Deny responds deny for that request id', async () => {
    const { model, user } = renderApp(overview());
    const perm = rowWith('Needs you', 'permission');
    await user.click(within(perm).getByRole('button', { name: 'Allow' }));
    expect(model.respond).toHaveBeenCalledTimes(1);
    expect(model.respond).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'inp_perm' }), { kind: 'permission', behavior: 'allow', remember: false });

    await user.click(within(perm).getByRole('button', { name: 'Deny' }));
    expect(model.respond).toHaveBeenCalledTimes(2);
    expect(model.respond).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'inp_perm' }), { kind: 'permission', behavior: 'deny', remember: false });
    // Answering does not leave the Overview.
    expect(model.setTab).not.toHaveBeenCalled();
  });

  it('session rows carry row--running / row--waiting / row--idle / row--done / row--failed classes and the running row has a live dot and a live elapsed timer', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    renderApp(overview({ sessionFilter: 'all' }));
    const sessions = grid('Sessions');
    expect(sessions.getAttribute('data-focus')).toBe('list');
    const classOf = (task: string): string => rowWith('Sessions', task).className;
    expect(classOf('review PR 3')).toContain('row--running');
    expect(classOf('index the second brain')).toContain('row--waiting');
    expect(classOf('daily notes')).toContain('row--waiting');
    expect(classOf('tag old notes')).toContain('row--idle');
    expect(classOf('weekly digest')).toContain('row--done');
    expect(classOf('phase 3 plan')).toContain('row--failed');

    const running = rowWith('Sessions', 'review PR 3');
    const dot = running.querySelector('.dot')!;
    expect(dot.className).toContain('state-running');
    expect(dot.className).toContain('pulse');
    expect(dot.className).toContain('is-live');
    expect(within(running).getByText('running').className).toContain('state-running');
    const timer = running.querySelector('.cell-age')!;
    expect(timer.textContent).toBe('2:05');
    expect(timer.className).toContain('state-running');
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(timer.textContent).toBe('2:08');
    expect(cells(running)).toEqual(expect.arrayContaining(['1 turn', '$0.42']));

    // Not running: the age, uncoloured.
    const idle = rowWith('Sessions', 'tag old notes');
    expect(idle.querySelector('.cell-age')!.textContent).toBe('1h');
    expect(idle.querySelector('.cell-age')!.className).not.toContain('state-');
    expect(cells(idle)).toEqual(expect.arrayContaining(['6 turns', '$0.67']));
    expect(within(idle).getByText('idle').className).toContain('state-idle');
  });

  it('a waiting row has no running animation and the failed row has no animation class at all', () => {
    renderApp(overview());
    const waiting = rowWith('Sessions', 'index the second brain');
    expect(waiting.querySelector('.pulse')).toBeNull();
    expect(waiting.querySelector('.shimmer')).toBeNull();
    const glow = waiting.querySelector('.glow.is-live')!;
    expect(glow.className).toContain('state-waiting');
    expect(within(waiting).getByText('waiting').className).toContain('state-waiting');

    const failed = rowWith('Sessions', 'phase 3 plan');
    expect(failed.querySelector('.pulse, .glow, .shimmer, .is-live')).toBeNull();
    expect(failed.className).not.toMatch(/pulse|glow|shimmer|is-live/);
    expect(failed.querySelector('.dot')!.className).toContain('state-failed');
    expect(within(failed).getByText('failed').className).toContain('state-failed');
    // Only the needs-you rows have action buttons; a session row has just the hover ⋯.
    expect(within(failed).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['More actions']);
  });

  it('the Active/Done chips switch the filter and the counts match', async () => {
    const { model, user } = renderApp(overview());
    const active = screen.getByRole('button', { name: 'Active 5' });
    const done = screen.getByRole('button', { name: 'Done 1' });
    expect(active.getAttribute('aria-pressed')).toBe('true');
    expect(done.getAttribute('aria-pressed')).toBe('false');
    expect(rowsOf('Sessions')).toHaveLength(5);
    // Sorted: needs-you, running, idle, ended.
    expect(rowsOf('Sessions').map((r) => r.querySelector('.cell-task')!.firstChild!.textContent)).toEqual([
      'daily notes',
      'index the second brain',
      'review PR 3',
      'tag old notes',
      'phase 3 plan',
    ]);

    await user.click(done);
    expect(model.setSessionFilter).toHaveBeenLastCalledWith('done');
    act(() => model.set(overview({ sessionFilter: 'done' })));
    expect(screen.getByRole('button', { name: 'Done 1' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Active 5' }).getAttribute('aria-pressed')).toBe('false');
    expect(rowsOf('Sessions').map((r) => r.querySelector('.cell-task')!.firstChild!.textContent)).toEqual(['weekly digest']);

    await user.click(screen.getByRole('button', { name: 'Active 5' }));
    expect(model.setSessionFilter).toHaveBeenLastCalledWith('active');

    // The Sessions tab's `All` (the filter is shared): every row, neither chip pressed.
    act(() => model.set(overview({ sessionFilter: 'all' })));
    expect(rowsOf('Sessions')).toHaveLength(6);
    expect(screen.getByRole('button', { name: 'Active 5' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Done 1' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('the activity text appears dim after the task; the running one has the shimmer class', () => {
    renderApp(overview());
    const running = rowWith('Sessions', 'review PR 3').querySelector('.activity')!;
    expect(running.textContent).toBe(' · ⚙ Read packages/cli/src/ui/tui/keys.ts');
    expect(running.className).toContain('dim');
    expect(running.className).toContain('shimmer');
    expect(running.className).toContain('is-live');

    const idle = rowWith('Sessions', 'tag old notes').querySelector('.activity')!;
    expect(idle.textContent).toBe(' · idle · last turn 1h ago');
    expect(idle.className).toContain('dim');
    expect(idle.className).not.toContain('shimmer');

    const waiting = rowWith('Sessions', 'index the second brain').querySelector('.activity')!;
    expect(waiting.textContent).toBe(' · needs you · permission: Bash');
    expect(waiting.className).toContain('state-waiting');
    expect(waiting.className).not.toContain('shimmer');

    const failed = rowWith('Sessions', 'phase 3 plan').querySelector('.activity')!;
    expect(failed.textContent).toBe(' · failed · rate limited');
    expect(failed.className).toContain('state-failed');
  });

  it('agent rows show runtime, model, dim workspace · skills · mcp, active count and total cost', async () => {
    const { model, ui, user } = renderApp(overview());
    expect(header('Agents').textContent).toBe('Agents4 · + New agent');
    expect(within(header('Agents')).getByRole('button', { name: '+ New agent' }).className).toContain('section-head__link');
    const lib = rowWith('Agents', 'librarian');
    expect(cells(lib).slice(0, 5)).toEqual([
      'librarian',
      'claude-code',
      'claude-fable-5-1 · ~/vault · note-taking, tagging · filesystem',
      '1 active · 1 waiting',
      '$2.14',
    ]);
    // The name is plain text: no state colour, no dot.
    expect(lib.querySelector('.dot')).toBeNull();
    expect(within(lib).getByText('librarian').className).not.toContain('state-');
    expect(within(lib).getByText('· ~/vault · note-taking, tagging · filesystem').className).toContain('dim');
    expect(within(lib).getByText('· 1 waiting').className).toContain('state-waiting');

    expect(cells(rowWith('Agents', 'scribe')).slice(2, 5)).toEqual(['claude-opus-5-5 · ~/vault/daily', '1 active · 1 waiting', '$0.21']);
    expect(cells(rowWith('Agents', 'reviewer')).slice(2, 5)).toEqual(['claude-sonnet-5-5', '1 active', '$0.42']);
    // No running or waiting session, no cost recorded.
    expect(cells(rowWith('Agents', 'planner')).slice(2, 5)).toEqual(['claude-sonnet-5-5', '0 active', '—']);

    await user.dblClick(within(rowWith('Agents', 'scribe')).getByText('scribe'));
    expect(ui.goTo).toHaveBeenLastCalledWith('agents', 'agt_scribe');
    expect(model.setTab).toHaveBeenLastCalledWith('agents');
  });

  it('the feed lists newest first in monospace, filters needs-you and errors, pauses, and a click selects the session', async () => {
    const { model, ui, user } = renderApp(overview());
    const feed = screen.getByRole('table', { name: 'Live activity' });
    expect(feed.className).toContain('mono');
    const lines = (): string[][] => within(screen.getByRole('table', { name: 'Live activity' })).getAllByRole('row').map(cells);
    expect(lines()).toEqual([
      [hms(ago(1000)), 'librarian', '? permission Bash git push origin main'],
      [hms(ago(2000)), 'librarian', '› index the second brain'],
      [hms(ago(12_000)), 'scribe', '? question Which folder should hold the notes?'],
      [hms(ago(170_000)), 'planner', '✗ turn failed rate limited'],
    ]);
    const rows = within(feed).getAllByRole('row');
    expect(rows[0]!.querySelector('.cell-time')!.className).toContain('dim');
    expect(within(rows[0]!).getByText('? permission Bash').className).toContain('state-waiting');
    expect(within(rows[0]!).getByText('git push origin main').className).toContain('dim');
    expect(within(rows[3]!).getByText('✗ turn failed').className).toContain('state-failed');

    // Filter chips.
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Needs you' }));
    expect(model.setFeedFilter).toHaveBeenLastCalledWith('needs-you');
    act(() => model.set(overview({ feedFilter: 'needs-you' })));
    expect(screen.getByRole('button', { name: 'Needs you' }).getAttribute('aria-pressed')).toBe('true');
    expect(lines().map((l) => l[2])).toEqual(['? permission Bash git push origin main', '? question Which folder should hold the notes?']);
    await user.click(screen.getByRole('button', { name: 'Errors' }));
    expect(model.setFeedFilter).toHaveBeenLastCalledWith('errors');
    act(() => model.set(overview({ feedFilter: 'errors' })));
    expect(lines().map((l) => l[2])).toEqual(['✗ turn failed rate limited']);
    act(() => model.set(overview()));

    // Pause and resume.
    await user.click(screen.getByRole('button', { name: 'Pause live activity' }));
    expect(model.toggleFeedPaused).toHaveBeenCalledTimes(1);
    act(() => model.set(overview({ feedPaused: true })));
    const resume = screen.getByRole('button', { name: 'Resume live activity' });
    expect(resume.textContent).toBe('▶');
    // Paused, the feed shows what it has; the model holds new entries back.
    expect(lines()).toHaveLength(4);
    await user.click(resume);
    expect(model.toggleFeedPaused).toHaveBeenCalledTimes(2);
    act(() => model.set(overview({ feedPaused: false })));
    expect(screen.getByRole('button', { name: 'Pause live activity' }).textContent).toBe('⏸');

    // A click goes to that session.
    await user.click(within(screen.getByRole('table', { name: 'Live activity' })).getAllByRole('row')[2]!);
    expect(ui.goTo).toHaveBeenLastCalledWith('sessions', 'ses_ask');
    expect(model.setTab).toHaveBeenLastCalledWith('sessions');
    expect(model.select).toHaveBeenLastCalledWith('sessions', 'ses_ask');
  });

  it('empty sections render one dim line each', () => {
    const { container } = renderApp(overview({ sessions: [], allSessions: [], agents: [], inbox: [], feed: [], activity: [], costs: null }));
    const empties = [...container.querySelectorAll('.app-body .empty')].map((e) => e.textContent);
    expect(empties).toEqual(['nothing needs you', 'no sessions', 'no agents', 'no activity yet']);
    expect(screen.getByRole('button', { name: 'Active 0' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Done 0' })).toBeTruthy();
    expect(header('Needs you').textContent).toBe('Needs you');
  });

  it('+ New session opens the New session form with the harness pre-selected to the default harness', async () => {
    const status: ServerStatus = {
      pid: 42,
      version: '0.1.0',
      protocol: 1,
      home: '/Users/me/.ando',
      live_sessions: 3,
      uptime_s: 60,
      config: { max_concurrent_sessions: 4, default_harness: 'claude-code' },
      harnesses: ['fake', 'claude-code'],
      clients: 1,
    };
    const base = overview();
    const { ui, user } = renderApp({ ...base, server: { ...base.server, status } });
    await user.click(screen.getByRole('button', { name: '+ New session' }));
    expect(ui.openForm).toHaveBeenCalledTimes(1);
    const sheet = screen.getByRole('dialog', { name: 'New session' });
    expect((within(sheet).getByLabelText('Harness') as HTMLSelectElement).value).toBe('claude-code');
    expect(within(sheet).getByRole('option', { name: 'claude-code (default)' })).toBeTruthy();
  });

  it('+ New agent opens the New agent form; session rows open the session menu and agent rows the agent menu', async () => {
    const { ui, user } = renderApp(overview());
    fireEvent.contextMenu(rowWith('Sessions', 'review PR 3'), { clientX: 10, clientY: 10 });
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: /Interrupt turn/ })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.contextMenu(rowWith('Agents', 'planner'), { clientX: 10, clientY: 10 });
    expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: /New session with this agent/ })).toBeTruthy();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: '+ New agent' }));
    expect(ui.openForm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'New agent' })).toBeTruthy();
    await user.click(within(screen.getByRole('dialog', { name: 'New agent' })).getByRole('button', { name: 'Close' }));

    // Double-click opens the session on the Sessions tab.
    await user.dblClick(within(rowWith('Sessions', 'review PR 3')).getByText('reviewer'));
    expect(ui.goTo).toHaveBeenLastCalledWith('sessions', 'ses_run');
    expect(screen.getByRole('tab', { name: 'Sessions' }).getAttribute('aria-selected')).toBe('true');
  });
});
