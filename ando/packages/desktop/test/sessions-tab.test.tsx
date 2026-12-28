// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AndoEvent, ExecutionState, InputRequest, SessionListItem } from '@ando/protocol';
import { clockTime } from '../src/model/format.js';
import type { DesktopSnapshot, Focused } from '../src/model/snapshot.js';
import {
  agentRecord,
  focusedEvents,
  focusedSession,
  inputRequest,
  questionRequest,
  SESSION_ID,
  sessionEvent,
  sessionItem,
  sessionShow,
  snapshot,
  turnRecord,
} from './helpers/fixtures.js';
import { renderApp, type SnapshotModel } from './helpers/render.js';

const NOW = Date.parse('2026-11-08T16:21:10.000Z');
const MIN = 60_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

/** The selected session (librarian), in `state`, with `pending` requests. */
function main(state: ExecutionState, pending = 0, over: Partial<SessionListItem> = {}): SessionListItem {
  return sessionItem({
    agent_name: 'librarian',
    task_objective: 'index the second brain',
    execution_state: state,
    pending_inputs: pending,
    turn_count: 4,
    cost_usd: 0.87,
    workspace: '/Users/me/vault',
    harness: 'claude-code',
    model: 'claude-fable-5-1',
    created_at: ago(19 * MIN),
    updated_at: ago(14_000),
    last_turn: state === 'running' ? { id: 'trn_4', status: 'active', started_at: ago(2 * MIN + 14_000), ended_at: null } : null,
    ...over,
  });
}
const scribe = sessionItem({
  id: 'ses_scribe',
  agent_id: 'agt_scribe',
  agent_name: 'scribe',
  task_objective: 'daily notes',
  execution_state: 'idle',
  turn_count: 2,
  cost_usd: 0.21,
  updated_at: ago(60 * MIN),
});
const reviewer = sessionItem({
  id: 'ses_rev',
  agent_id: 'agt_rev',
  agent_name: 'reviewer',
  task_objective: 'review PR 3',
  execution_state: 'idle',
  turn_count: 1,
  cost_usd: 0.42,
  updated_at: ago(3 * 60 * MIN),
});

const perm = inputRequest({
  id: 'inp_perm',
  prompt: { tool_name: 'Bash', input: { command: 'git push origin main' }, suggestions: [] },
  created_at: ago(14_000),
});

/** The Sessions tab with the librarian session selected and focused (its log, show, no turns). */
function sessions(item: SessionListItem, opts: { inbox?: InputRequest[]; focused?: Partial<Focused>; others?: SessionListItem[] } = {}): DesktopSnapshot {
  const list = [item, ...(opts.others ?? [])];
  return {
    ...snapshot('sessions'),
    sessions: list,
    allSessions: list,
    agents: [agentRecord('librarian'), agentRecord('scribe', 'agt_scribe'), agentRecord('reviewer', 'agt_rev')],
    inbox: opts.inbox ?? [],
    focused: focusedSession(item, { events: focusedEvents(), ...opts.focused }),
  };
}

const detail = (): HTMLElement => document.querySelector<HTMLElement>('.session-detail')!;
const title = (): HTMLElement => document.querySelector<HTMLElement>('.session-title')!;
const ribbon = (): HTMLElement => detail().querySelector<HTMLElement>('.ribbon')!;
const composer = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
const card = (name: string): HTMLElement => screen.getByRole('group', { name });
const grid = (): HTMLElement => screen.getByRole('grid', { name: 'Sessions' });
const bodyRows = (): HTMLElement[] => within(grid()).getAllByRole('row').slice(1);
const cells = (row: HTMLElement): string[] => within(row).getAllByRole('cell').map((c) => c.textContent ?? '');
const push = (model: SnapshotModel, next: DesktopSnapshot): void =>
  act(() => {
    model.set(next);
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Sessions tab', () => {
  it('lists sessions with the six columns; the agent select and text filter narrow the rows', async () => {
    const { model, ui, user } = renderApp(sessions(main('waiting_for_input', 1), { inbox: [perm], others: [scribe, reviewer] }));
    expect(grid().getAttribute('data-focus')).toBe('list');
    const heads = within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent)
      .filter((t) => t !== '');
    expect(heads).toEqual(['Agent', 'State', 'Task', 'Turns', 'Cost', 'Age']);
    expect(bodyRows()).toHaveLength(3);
    const first = bodyRows()[0]!;
    expect(cells(first).slice(0, 6)).toEqual(['librarian', 'waiting', 'index the second brain · needs you · permission: Bash', '4', '$0.87', '14s']);
    expect(first.className).toContain('row--waiting');
    // No action buttons on a row (only the hover ⋯).
    expect(within(first).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['More actions']);

    // The chips: Active / Done / All.
    const chips = screen.getByRole('group', { name: 'Session filter' });
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['Active 3', 'Done 0', 'All']);
    await user.click(within(chips).getByRole('button', { name: 'All' }));
    expect(model.setSessionFilter).toHaveBeenCalledWith('all');

    // The agent select.
    const agentSelect = screen.getByRole('combobox', { name: 'Agent filter' });
    expect(within(agentSelect).getAllByRole('option').map((o) => o.textContent)).toEqual(['all', 'librarian', 'reviewer', 'scribe']);
    await user.selectOptions(agentSelect, 'scribe');
    expect(bodyRows().map((r) => cells(r)[0])).toEqual(['scribe']);
    await user.selectOptions(agentSelect, 'all');
    expect(bodyRows()).toHaveLength(3);

    // The text filter matches agent, task and id; `/` focuses it.
    const filter = screen.getByRole('searchbox', { name: 'Filter sessions' });
    expect(filter.getAttribute('data-focus')).toBe('filter');
    expect(filter.getAttribute('placeholder')).toBe('⌕ filter…');
    await user.click(grid());
    await user.keyboard('/');
    expect(ui.focusFilter).toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(filter));
    await user.type(filter, 'pr 3');
    expect(bodyRows().map((r) => cells(r)[2])).toEqual(['review PR 3 · new']);
    await user.clear(filter);
    await user.type(filter, 'SES_SCR');
    expect(bodyRows().map((r) => cells(r)[0])).toEqual(['scribe']);
    await user.clear(filter);
    await user.type(filter, 'LIBR');
    expect(bodyRows().map((r) => cells(r)[0])).toEqual(['librarian']);
    await user.clear(filter);

    // A click selects; + New session opens the form.
    await user.click(within(bodyRows()[1]!).getByText('scribe'));
    expect(model.select).toHaveBeenCalledWith('sessions', 'ses_scribe');
    await user.click(screen.getByRole('button', { name: '+ New session' }));
    expect(ui.openForm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'New session' })).toBeTruthy();
  });

  it('the detail title shows a spinner and a moving ribbon only while running; waiting shows a still ribbon and a glowing dot; failed shows nothing animated', () => {
    const { model } = renderApp(sessions(main('running')));
    // Running: spinner, agent, task, dim `id · state · turn · elapsed · cost`; ribbon and activity bar move.
    const spin = title().querySelector('.spin')!;
    expect(spin.className).toContain('is-live');
    expect(spin.className).toContain('state-running');
    expect(title().querySelector('.dot')).toBeNull();
    expect(title().querySelector('.session-title__agent')!.textContent).toBe('librarian');
    expect(title().querySelector('.session-title__task')!.textContent).toBe('index the second brain');
    const meta = title().querySelector('.session-title__meta')!;
    expect(meta.textContent).toBe('ses_01234567 · running · turn 4 · 2:14 · $0.87');
    expect(meta.className).toContain('dim');
    expect(within(meta as HTMLElement).getByText('running').className).toContain('state-running');
    expect(within(meta as HTMLElement).getByText('2:14').className).toContain('state-running');
    expect(ribbon().className).toContain('is-live');
    expect(detail().querySelector('.activity-bar .bar.is-live')).not.toBeNull();
    // The log shows a shimmering `thinking` while the turn runs.
    expect(detail().querySelector('.log__thinking.shimmer.is-live')).not.toBeNull();

    // Waiting: still ribbon, glowing waiting dot, no spinner, no bar.
    push(model, sessions(main('waiting_for_input', 1), { inbox: [perm] }));
    expect(title().querySelector('.spin')).toBeNull();
    const dot = title().querySelector('.dot')!;
    expect(dot.className).toContain('state-waiting');
    expect(dot.className).toContain('glow');
    expect(dot.className).toContain('is-live');
    expect(ribbon().className).not.toContain('is-live');
    expect(detail().querySelector('.bar')).toBeNull();
    expect(title().querySelector('.session-title__meta')!.textContent).toBe('ses_01234567 · waiting for you · 14s · $0.87');

    // Failed: nothing moves anywhere in the detail.
    push(model, sessions(main('failed', 0, { state_reason: 'rate limited' })));
    expect(detail().querySelectorAll('.is-live')).toHaveLength(0);
    expect(title().querySelector('.dot')!.className).toContain('state-failed');
    expect(ribbon().className).not.toContain('is-live');
    expect(detail().querySelector('.bar')).toBeNull();
  });

  it('the permission card buttons respond allow / allow+remember / deny / deny with message', async () => {
    const { model, ui, user } = renderApp(sessions(main('waiting_for_input', 1), { inbox: [perm] }));
    const c = card('permission · Bash');
    expect(c.className).toContain('input-card');
    expect(c.querySelector('.input-card__head')!.textContent).toContain('? permission');
    expect(within(c).getByText('? permission').className).toContain('state-waiting');
    expect(within(c).getByText('· 14s ago').className).toContain('dim');
    expect(c.querySelector('pre')!.textContent).toBe('git push origin main');
    const allow = within(c).getByRole('button', { name: 'Allow' });
    expect(allow.className).toContain('btn--primary');
    expect(allow.getAttribute('data-focus')).toBe('card');
    expect(within(c).getByRole('button', { name: 'Deny' }).className).toContain('danger');

    const last = () => model.respond.mock.calls.at(-1) as unknown[];
    // A click or key is ignored while the previous answer is in flight (the card is busy): wait for it to settle.
    const settled = (): Promise<void> => waitFor(() => expect((allow as HTMLButtonElement).disabled).toBe(false));
    await user.click(allow);
    expect(last()).toEqual([expect.objectContaining({ id: 'inp_perm' }), { kind: 'permission', behavior: 'allow', remember: false }]);
    await settled();
    await user.click(within(c).getByRole('button', { name: 'Allow always' }));
    expect(last()[1]).toEqual({ kind: 'permission', behavior: 'allow', remember: true });
    await settled();
    await user.click(within(c).getByRole('button', { name: 'Deny' }));
    expect(last()[1]).toEqual({ kind: 'permission', behavior: 'deny', remember: false });
    await settled();
    await user.click(within(c).getByRole('button', { name: 'Deny with message…' }));
    const message = within(c).getByRole('textbox', { name: 'Deny message' });
    expect(document.activeElement).toBe(message);
    await user.type(message, 'push to a branch{Enter}');
    expect(last()[1]).toEqual({ kind: 'permission', behavior: 'deny', message: 'push to a branch', remember: false });
    expect(model.respond).toHaveBeenCalledTimes(4);

    // The keys while the card has the focus: a, A, d, m (the shell's `a` does not also fire).
    await settled();
    act(() => allow.focus());
    await user.keyboard('a');
    expect(last()[1]).toEqual({ kind: 'permission', behavior: 'allow', remember: false });
    await settled();
    await user.keyboard('A');
    expect(last()[1]).toEqual({ kind: 'permission', behavior: 'allow', remember: true });
    await settled();
    await user.keyboard('d');
    expect(last()[1]).toEqual({ kind: 'permission', behavior: 'deny', remember: false });
    expect(model.respond).toHaveBeenCalledTimes(7);
    expect(ui.focusCard).not.toHaveBeenCalled();
    act(() => allow.focus());
    await user.keyboard('m');
    expect(document.activeElement).toBe(within(c).getByRole('textbox', { name: 'Deny message' }));
  });

  it('the question card answers a single-select by label and a multi-select by labels, keyed by question text', async () => {
    const ask = questionRequest({
      id: 'inp_ask',
      created_at: ago(5000),
      prompt: {
        questions: [
          {
            question: 'Which folder?',
            header: 'Folder',
            multiSelect: false,
            options: [
              { label: 'notes', description: 'the notes folder' },
              { label: 'archive', description: '' },
            ],
          },
          {
            question: 'Which tags?',
            header: 'Tags',
            multiSelect: true,
            options: [
              { label: 'work', description: '' },
              { label: 'home', description: '' },
              { label: 'misc', description: '' },
            ],
          },
        ],
      },
    });
    const { model, user } = renderApp(sessions(main('waiting_for_input', 1), { inbox: [ask] }));
    const c = card('question');
    expect(c.className).toContain('input-card');
    expect(within(c).getByText('Folder')).toBeTruthy();
    expect(within(c).getByText('Which folder?')).toBeTruthy();
    expect(within(c).getByText('the notes folder').className).toContain('dim');
    const folder = within(c).getByRole('radiogroup', { name: 'Which folder?' });
    const tags = within(c).getByRole('group', { name: 'Which tags?' });
    expect(within(folder).getAllByRole('radio')[0]!.getAttribute('data-focus')).toBe('card');
    const answer = within(c).getByRole('button', { name: 'Answer' });
    expect(answer).toHaveProperty('disabled', true);

    await user.click(within(folder).getByRole('radio', { name: /archive/ }));
    await user.click(within(tags).getByRole('checkbox', { name: /work/ }));
    await user.click(within(tags).getByRole('checkbox', { name: /misc/ }));
    expect(answer).toHaveProperty('disabled', false);
    await user.click(answer);
    expect(model.respond).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'inp_ask' }), {
      kind: 'question',
      answers: { 'Which folder?': 'archive', 'Which tags?': ['work', 'misc'] },
    });

    // The free-text `other` row: it answers a single-select, and joins a multi-select's labels.
    await user.type(within(folder).getByRole('textbox', { name: 'Other answer' }), 'inbox');
    expect(within(folder).getByRole('radio', { name: 'other' })).toHaveProperty('checked', true);
    await user.type(within(tags).getByRole('textbox', { name: 'Other answer' }), 'urgent');
    await user.click(answer);
    expect(model.respond).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'inp_ask' }), {
      kind: 'question',
      answers: { 'Which folder?': 'inbox', 'Which tags?': ['work', 'misc', 'urgent'] },
    });
  });

  it('Enter in the composer sends; Shift-Enter inserts a newline; while running the text is kept with the busy hint', async () => {
    const { model, user } = renderApp(sessions(main('idle')));
    const box = composer();
    expect(box.getAttribute('data-focus')).toBe('composer');
    expect(box.getAttribute('placeholder')).toBe('Message librarian… (/ for commands)');
    expect(screen.getByText('⏎ send · ⇧⏎ newline')).toBeTruthy();
    await user.type(box, 'hello{Shift>}{Enter}{/Shift}world');
    expect(box.value).toBe('hello\nworld');
    expect(model.send).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(model.send).toHaveBeenCalledWith('hello\nworld');
    expect(box.value).toBe('');

    push(model, sessions(main('running')));
    expect(screen.getByText('busy; /interrupt to cancel')).toBeTruthy();
    await user.type(composer(), 'and the archive{Enter}');
    expect(model.send).toHaveBeenCalledTimes(1);
    expect(composer().value).toBe('and the archive');
    expect(composer().disabled).toBe(false);
  });

  it('a failed send keeps the text in the composer, still editable', async () => {
    const { model, user } = renderApp(sessions(main('idle')));
    model.send.mockResolvedValueOnce(false);
    await user.type(composer(), '  indented\n{Enter}');
    expect(model.send).toHaveBeenCalledWith('  indented\n');
    expect(composer().value).toBe('  indented\n');
    expect(composer().disabled).toBe(false);
    // The next Enter tries again and, sent, clears it.
    await user.keyboard('{Enter}');
    expect(model.send).toHaveBeenCalledTimes(2);
    expect(composer().value).toBe('');
  });

  it('/interrupt calls interrupt; /stop asks and then stops; //x sends "/x"', async () => {
    const { model, ui, user } = renderApp(sessions(main('running')));
    // Slash commands still run while a turn runs.
    await user.type(composer(), '/interrupt{Enter}');
    expect(model.interrupt).toHaveBeenCalledWith(SESSION_ID);
    expect(composer().value).toBe('');

    await user.type(composer(), '/stop{Enter}');
    expect(ui.openConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alertdialog').textContent).toBe("Stop librarian's session?  [Enter] yes  [Esc] no");
    expect(model.stopSession).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(model.stopSession).toHaveBeenCalledWith(SESSION_ID);
    expect(model.send).not.toHaveBeenCalled();

    // /help lists the commands and does not send.
    await user.type(composer(), '/help{Enter}');
    expect(ui.toast).toHaveBeenLastCalledWith('info', expect.stringContaining('/interrupt'));
    expect(model.send).not.toHaveBeenCalled();
    // Any other /command is the agent's: a message, so while a turn runs it is kept like any message.
    await user.type(composer(), '/compact{Enter}');
    expect(model.send).not.toHaveBeenCalled();
    expect(composer().value).toBe('/compact');

    push(model, sessions(main('idle')));
    await user.keyboard('{Enter}');
    expect(model.send).toHaveBeenCalledWith('/compact');
    await user.type(composer(), '//x{Enter}');
    expect(model.send).toHaveBeenCalledWith('/x');
  });

  it("typing / opens a command menu: the composer's commands and the runtime's, filtered as you type; arrows and Tab complete, Esc closes", async () => {
    const item = main('idle');
    const show = { ...sessionShow(item), runtime: { at: ago(MIN), model: 'claude-fable-5-1', tools: [], skills: [], mcp_servers: [], plugins: [], slash_commands: ['/ando-ses-0123456789abcdef:note-taking', '/compact', '/clear', '/code-review'], inherited_settings: false } };
    const { model, user } = renderApp(sessions(item, { focused: { show } }));
    expect(screen.queryByRole('listbox', { name: 'Commands' })).toBeNull();
    await user.type(composer(), '/');
    const menu = screen.getByRole('listbox', { name: 'Commands' });
    const names = (): string[] => within(menu).getAllByRole('option').map((o) => o.getAttribute('data-command'));
    expect(names()).toEqual(['/interrupt', '/stop', '/help', '/note-taking', '/compact', '/clear', '/code-review']);
    expect(within(menu).getByRole('option', { name: /\/note-taking/ }).textContent).toBe('/note-takingskill');
    expect(within(menu).getByRole('option', { name: /\/interrupt/ }).getAttribute('aria-selected')).toBe('true');

    await user.type(composer(), 'c');
    expect(names()).toEqual(['/compact', '/clear', '/code-review']);
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(within(menu).getByRole('option', { name: /\/code-review/ }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Tab}');
    expect(composer().value).toBe('/code-review ');
    expect(screen.queryByRole('listbox', { name: 'Commands' })).toBeNull();
    expect(model.send).not.toHaveBeenCalled();

    await user.type(composer(), 'high{Enter}');
    expect(model.send).toHaveBeenCalledWith('/code-review high');
    expect(composer().value).toBe('');

    // Enter on a highlighted entry completes it (a second Enter sends); Esc closes the menu and keeps the text.
    await user.type(composer(), '/cl');
    await user.keyboard('{Enter}');
    expect(composer().value).toBe('/clear ');
    expect(model.send).toHaveBeenCalledTimes(1);
    await user.keyboard('{Enter}');
    expect(model.send).toHaveBeenLastCalledWith('/clear ');
    await user.type(composer(), '/co');
    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox', { name: 'Commands' })).toBeNull();
    expect(composer().value).toBe('/co');
    // A pinned skill completes under its short name and is sent under the runtime's full one.
    await user.clear(composer());
    await user.type(composer(), '/no{Tab}');
    expect(composer().value).toBe('/note-taking ');
    await user.type(composer(), 'today{Enter}');
    expect(model.send).toHaveBeenLastCalledWith('/ando-ses-0123456789abcdef:note-taking today');
    // Text that is not a lone /word (a space, a second line) shows no menu.
    await user.clear(composer());
    await user.type(composer(), 'hello /co');
    expect(screen.queryByRole('listbox', { name: 'Commands' })).toBeNull();
  });

  it('a read-only session shows controlled by <client> and disables the composer and card buttons', () => {
    const since = ago(5 * MIN);
    renderApp(sessions(main('waiting_for_input', 1), { inbox: [perm], focused: { readOnly: { client: 'cli', since } } }));
    expect(screen.getByRole('status', { name: 'Read only' }).textContent).toBe(`controlled by cli since ${clockTime(since, false)}`);
    expect(composer().disabled).toBe(true);
    const c = card('permission · Bash');
    const buttons = within(c).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Allow', 'Allow always', 'Deny', 'Deny with message…']);
    for (const b of buttons) expect(b).toHaveProperty('disabled', true);
  });

  it('a read-only session disables the question card inputs and Answer', () => {
    const ask = questionRequest({ id: 'inp_ask', created_at: ago(5000) });
    renderApp(sessions(main('waiting_for_input', 1), { inbox: [ask], focused: { readOnly: { client: 'cli', since: ago(MIN) } } }));
    const c = card('question');
    const inputs = [...c.querySelectorAll('input')];
    expect(inputs.map((i) => i.type)).toEqual(['radio', 'radio', 'text']);
    for (const i of inputs) expect(i.disabled).toBe(true);
    expect(within(c).getByRole('button', { name: 'Answer' })).toHaveProperty('disabled', true);
  });

  it('the inspector shows the session facts, loads turns when opened and lists skill drift as (modified)', async () => {
    const item = main('waiting_for_input', 1);
    const show = sessionShow(item, { skills: ['note-taking', 'tagging'], drift: [{ name: 'tagging', expected: 'a', actual: 'b' }], pending: [perm] });
    const turns = [
      turnRecord({ id: 'trn_1', status: 'success', started_at: ago(19 * MIN), ended_at: ago(18 * MIN), cost_usd: 0.14, usage: { input_tokens: 30_000, output_tokens: 2000 } }),
      turnRecord({ id: 'trn_2', status: 'error', started_at: ago(10 * MIN), ended_at: ago(10 * MIN - 48_000), cost_usd: 0.42, usage: { input_tokens: 15_000, output_tokens: 1000 } }),
      turnRecord({ id: 'trn_3', status: 'active', started_at: ago(20_000), ended_at: null, cost_usd: null, usage: null }),
    ];
    const snap = sessions(item, { inbox: [perm], focused: { show, turns } });
    const { model, user } = renderApp(snap);
    const insp = screen.getByRole('complementary', { name: 'Session info' });
    expect(model.loadTurns).toHaveBeenCalledTimes(1);

    const fact = (k: string): HTMLElement => {
      const key = within(insp).getByText(k, { selector: '.inspector__k' });
      return key.nextElementSibling as HTMLElement;
    };
    expect(fact('id').textContent).toBe(SESSION_ID);
    expect(fact('agent').textContent).toBe('librarian');
    expect(fact('state').textContent).toBe('waiting_for_input');
    expect(fact('state').className).toContain('state-waiting');
    expect(fact('workspace').textContent).toBe('~/vault');
    expect(fact('harness').textContent).toBe('claude-code');
    expect(fact('model').textContent).toBe('claude-fable-5-1');
    expect(fact('started').textContent).toBe(`${clockTime(ago(19 * MIN), false)} · 19m ago`);
    expect(fact('cost').textContent).toBe('$0.87 · 48k tok');

    // Turns, newest first: number, time, status word in its colour, duration, cost.
    expect(within(insp).getByText('Turns · 3')).toBeTruthy();
    const rows = [...insp.querySelectorAll<HTMLElement>('.inspector__turn')];
    expect(rows.map((r) => r.textContent)).toEqual([
      `3${clockTime(ago(20_000))}waiting`,
      `2${clockTime(ago(10 * MIN))}error48s$0.42`,
      `1${clockTime(ago(19 * MIN))}success1m$0.14`,
    ]);
    expect(within(rows[0]!).getByText('waiting').className).toContain('state-waiting');
    expect(within(rows[1]!).getByText('error').className).toContain('state-failed');

    // Skills in play, drift in the waiting colour; pending count and kinds.
    expect(within(insp).getByText('note-taking')).toBeTruthy();
    const drift = within(insp).getByText('(modified)');
    expect(drift.className).toContain('state-waiting');
    expect(drift.parentElement!.textContent).toBe('tagging (modified)');
    expect(insp.querySelector('.inspector__pending')!.textContent).toBe('1 permission · Bash');

    // Mod+I (Show info) closes and reopens it; the state persists; reopening reloads the turns.
    await user.keyboard('{Meta>}i{/Meta}');
    expect(screen.queryByRole('complementary', { name: 'Session info' })).toBeNull();
    expect(window.localStorage.getItem('ando.inspector')).toBe('false');
    await user.keyboard('{Meta>}i{/Meta}');
    expect(screen.getByRole('complementary', { name: 'Session info' })).toBeTruthy();
    expect(window.localStorage.getItem('ando.inspector')).toBe('true');
    expect(model.loadTurns).toHaveBeenCalledTimes(2);

    // A turn.* event reloads them; other events do not.
    const events: AndoEvent[] = [...(snap.focused?.events ?? []), sessionEvent('message.delta', { text: 'x' })];
    push(model, { ...snap, focused: { ...snap.focused!, events } });
    expect(model.loadTurns).toHaveBeenCalledTimes(2);
    push(model, { ...snap, focused: { ...snap.focused!, events: [...events, sessionEvent('turn.started', { text: 'again' })] } });
    expect(model.loadTurns).toHaveBeenCalledTimes(3);
  });

  it('Interrupt and Stop in the title row are disabled with their reasons when not applicable', async () => {
    const { model, ui, user } = renderApp(sessions(main('stopped')));
    const button = (name: string): HTMLButtonElement => within(title()).getByRole('button', { name }) as HTMLButtonElement;
    expect(button('Interrupt').disabled).toBe(true);
    expect(button('Interrupt').title).toBe('no turn is running');
    expect(button('Stop').disabled).toBe(true);
    expect(button('Stop').title).toBe('session already stopped');

    push(model, sessions(main('created')));
    expect(button('Stop').title).toBe('session has not started');

    push(model, sessions(main('running')));
    expect(button('Interrupt').disabled).toBe(false);
    expect(button('Interrupt').title).toBe('');
    await user.click(button('Interrupt'));
    expect(model.interrupt).toHaveBeenCalledWith(SESSION_ID);
    await user.click(button('Stop'));
    expect(ui.openConfirm).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    expect(model.stopSession).not.toHaveBeenCalled();

    // ⋯ opens the session menu.
    await user.click(button('Session actions'));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').length).toBeGreaterThan(5);
  });

  it('prefers-reduced-motion removes the is-live animation classes effect (static dot and ribbon)', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      })),
    );
    const { model } = renderApp(sessions(main('running')));
    // Running, but still: a static running dot instead of the spinner, a solid ribbon, a full bar, no shimmer.
    expect(title().querySelector('.spin')).toBeNull();
    const dot = title().querySelector('.dot')!;
    expect(dot.className).toContain('state-running');
    expect(dot.className).not.toContain('is-live');
    expect(ribbon().className).toContain('is-running');
    expect(detail().querySelector('.activity-bar .bar.is-static')).not.toBeNull();
    expect(detail().querySelectorAll('.is-live')).toHaveLength(0);

    push(model, sessions(main('waiting_for_input', 1), { inbox: [perm] }));
    expect(title().querySelector('.dot')!.className).not.toContain('is-live');
    expect(detail().querySelectorAll('.is-live')).toHaveLength(0);
  });
});
