// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AndoError, type AgentRecord, type CostSummary, type SessionListItem } from '@ando/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shortId } from '../src/model/format.js';
import type { DesktopSnapshot } from '../src/model/snapshot.js';
import { toYaml } from '../src/tabs/agents/form.js';
import { agentRecord, sessionItem, skillRecord, snapshot } from './helpers/fixtures.js';
import { renderApp } from './helpers/render.js';

const NOW = Date.parse('2026-11-08T16:21:10.000Z');
const MIN = 60_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

function agent(name: string, id: string, def: Partial<AgentRecord['definition']> = {}): AgentRecord {
  const a = agentRecord(name, id);
  return { ...a, definition: { ...a.definition, ...def } };
}
const LIBRARIAN = agent('librarian', 'agt_librarian', {
  description: 'Keeps the brain tidy.',
  system_prompt: 'You are the librarian of a second brain.',
  model: { default: 'claude-sonnet-5-5', effort: 'high', fallback: 'error' },
  skills: ['note-taking'],
  mcp_servers: ['github'],
  memory: { access: 'off' },
  permissions: { mode: 'ask', disallowed_tools: ['Bash'] },
  workspace: { default: '/Users/me/vault', allow_shared: true },
  inherit_user_settings: true,
});
const SCRIBE = agent('scribe', 'agt_scribe', { model: { default: 'claude-opus-5-5', fallback: 'error' } });

const s = (id: string, agentId: string, name: string, over: Partial<SessionListItem>): SessionListItem =>
  sessionItem({ id, agent_id: agentId, agent_name: name, updated_at: ago(MIN), ...over });
const SESSIONS = [
  s('ses_run1', 'agt_librarian', 'librarian', { execution_state: 'running', task_objective: 'index the brain', updated_at: ago(5000) }),
  s('ses_run2', 'agt_librarian', 'librarian', { execution_state: 'running', task_objective: 'weekly digest' }),
  s('ses_wait', 'agt_librarian', 'librarian', { execution_state: 'waiting_for_input', pending_inputs: 1, task_objective: 'tag notes' }),
  s('ses_old', 'agt_scribe', 'scribe', { execution_state: 'idle', task_objective: 'daily notes', updated_at: ago(2 * 24 * 60 * MIN) }),
];
const COSTS: CostSummary = {
  total_usd: 15.5,
  today_usd: 1.2,
  by_day: [],
  by_session: [],
  by_agent: [
    { agent_id: 'agt_librarian', agent_name: 'librarian', usd: 12.4 },
    { agent_id: 'agt_scribe', agent_name: 'scribe', usd: 3.1 },
  ],
};

function agents(over: Partial<DesktopSnapshot> = {}): DesktopSnapshot {
  return {
    ...snapshot('agents'),
    agents: [LIBRARIAN, SCRIBE],
    sessions: SESSIONS,
    allSessions: SESSIONS,
    skills: [skillRecord, { ...skillRecord, name: 'tagging', description: 'tags' }],
    costs: COSTS,
    ...over,
  };
}

const form = (): HTMLElement => screen.getByRole('form', { name: 'Agent librarian' });
const input = (label: string): HTMLInputElement => within(form()).getByLabelText(label) as HTMLInputElement;

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('the Agents tab', () => {
  it('the list shows runtime · model, active counts coloured by state and total cost', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    renderApp(agents());
    const list = screen.getByRole('grid', { name: 'Agents' });
    const rows = within(list).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent?.startsWith('librarian') || r.textContent?.startsWith('scribe'))).toEqual([true, true]);
    const lib = rows[0]!;
    expect(lib.textContent).toContain('claude-code · claude-sonnet-5-5');
    expect(within(lib).getByText('2 ●').className).toContain('state-running');
    expect(within(lib).getByText('1 ●').className).toContain('state-waiting');
    expect(lib.textContent).toContain('$12.40');
    expect(lib.textContent).toContain('5s');
    const scribe = rows[1]!;
    expect(scribe.textContent).toContain('claude-code · claude-opus-5-5');
    expect(scribe.textContent).toContain('$3.10');
    expect(scribe.textContent).toContain('2d');
    expect(within(scribe).queryByText(/●/)).toBeNull();
    // The column titles, the chips and the creation link.
    expect(within(list).getAllByRole('columnheader').map((h) => h.textContent).filter((t) => t !== '')).toEqual(['Agent', 'Runtime · model', 'Active', 'Total $', 'Last run']);
    expect(screen.getByRole('button', { name: 'All 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Active 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '+ New agent' })).toBeTruthy();
    // Active narrows to agents with running or waiting sessions; the text filter narrows by name.
    fireEvent.click(screen.getByRole('button', { name: 'Active 1' }));
    expect(within(list).getAllByRole('row').slice(1).map((r) => r.textContent?.split('claude')[0])).toEqual(['librarian']);
    fireEvent.click(screen.getByRole('button', { name: 'All 2' }));
    fireEvent.change(screen.getByLabelText('Filter agents'), { target: { value: 'scr' } });
    expect(within(screen.getByRole('grid', { name: 'Agents' })).getAllByRole('row').slice(1).map((r) => r.textContent?.split('claude')[0])).toEqual(['scribe']);
  });

  it('the form shows the agent with the right controls and Runtime read-only', () => {
    renderApp(agents());
    // The header: name, dim id · active · total, and its buttons.
    const head = screen.getByRole('heading', { name: 'librarian' }).parentElement!;
    expect(head.textContent).toContain(`${shortId('agt_librarian')} · 3 active sessions · $12.40 total`);
    expect(within(head).getByRole('button', { name: 'New session' }).className).toContain('btn--primary');
    for (const b of ['Open YAML in editor', 'Clone', 'Agent actions']) expect(within(head).getByRole('button', { name: b })).toBeTruthy();

    expect(input('Name').value).toBe('librarian');
    const runtime = input('Runtime');
    expect(runtime.value).toBe('claude-code');
    expect(runtime.readOnly).toBe(true);
    const model = input('Model');
    expect(model.value).toBe('claude-sonnet-5-5');
    // A text input over the runtime's models: free text allowed.
    const list = document.getElementById(model.getAttribute('list')!)!;
    expect([...list.querySelectorAll('option')].map((o) => o.value)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
    const effort = within(form()).getByLabelText('Effort') as HTMLSelectElement;
    expect(effort.value).toBe('high');
    expect([...effort.options].map((o) => o.textContent)).toEqual(['default', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(input('Workspace').value).toBe('/Users/me/vault');
    expect(within(form()).getByRole('button', { name: 'Choose folder…' })).toBeTruthy();
    expect(within(form()).getByText('Default for new sessions; a session can override it.')).toBeTruthy();
    const perms = within(form()).getByLabelText('Permissions') as HTMLSelectElement;
    expect(perms.value).toBe('ask');
    expect([...perms.options].map((o) => o.value)).toEqual(['ask', 'accept-edits', 'plan']);
    expect(within(within(form()).getByRole('group', { name: 'Skills' })).getByText('note-taking')).toBeTruthy();
    expect(within(within(form()).getByRole('group', { name: 'MCP servers' })).getByText('github')).toBeTruthy();
    const prompt = within(form()).getByLabelText('System prompt') as HTMLTextAreaElement;
    expect(prompt.tagName).toBe('TEXTAREA');
    expect(prompt.value).toBe('You are the librarian of a second brain.');
    expect(prompt.className).toContain('mono');
    // Clean: Save and Revert are disabled and no note shows.
    expect((within(form()).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(form()).getByRole('button', { name: 'Revert' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(form()).queryByText(/^unsaved:/)).toBeNull();
    // The sub-tab strip.
    expect(screen.getAllByRole('tab', { name: /Sessions · |Memory · |Cost|YAML/ }).map((t) => t.textContent)).toEqual(['Sessions · 3', 'Memory · 0', 'Cost', 'YAML']);
  });

  it('editing the workspace shows unsaved: workspace; Save calls updateAgent with the merged definition; Revert restores', async () => {
    const { model, user } = renderApp(agents());
    await user.clear(input('Workspace'));
    await user.type(input('Workspace'), '/Users/me/notes');
    expect(within(form()).getByText('unsaved: workspace')).toBeTruthy();

    // A supervisor refusal shows under the buttons; the edit stays.
    model.updateAgent.mockRejectedValueOnce(new AndoError('E_VALIDATION', 'workspace.default: must be absolute'));
    await user.click(within(form()).getByRole('button', { name: 'Save' }));
    expect(model.updateAgent).toHaveBeenCalledTimes(1);
    expect(model.updateAgent.mock.calls[0]?.[0]).toBe('agt_librarian');
    expect(model.updateAgent.mock.calls[0]?.[1]).toStrictEqual({ ...LIBRARIAN.definition, workspace: { default: '/Users/me/notes', allow_shared: true } });
    expect(within(form()).getByRole('alert').textContent).toBe('E_VALIDATION: workspace.default: must be absolute');
    expect(input('Workspace').value).toBe('/Users/me/notes');

    await user.click(within(form()).getByRole('button', { name: 'Save' }));
    expect(model.updateAgent).toHaveBeenCalledTimes(2);
    expect(within(form()).queryByRole('alert')).toBeNull();

    await user.click(within(form()).getByRole('button', { name: 'Revert' }));
    expect(input('Workspace').value).toBe('/Users/me/vault');
    expect(within(form()).queryByText(/^unsaved:/)).toBeNull();

    // Once the saved definition comes back the form is clean on its own.
    await user.clear(input('Name'));
    await user.type(input('Name'), 'archivist');
    expect(within(form()).getByText('unsaved: name')).toBeTruthy();
    act(() => model.set({ ...model.getSnapshot(), agents: [{ ...LIBRARIAN, definition: { ...LIBRARIAN.definition, name: 'archivist' } }, SCRIBE] }));
    expect(screen.getByRole('form', { name: 'Agent archivist' })).toBeTruthy();
    expect(screen.queryByText(/^unsaved:/)).toBeNull();
  });

  it('selecting another agent with unsaved edits asks first; the first agent stays selected until Yes', async () => {
    const { model, user } = renderApp(agents());
    await user.clear(input('Workspace'));
    await user.type(input('Workspace'), '/Users/me/notes');
    const row = (name: string): HTMLElement =>
      within(screen.getByRole('grid', { name: 'Agents' }))
        .getAllByRole('row')
        .find((r) => r.textContent?.startsWith(name))!;

    await user.click(row('scribe'));
    expect(screen.getByRole('alertdialog').textContent).toContain('Discard unsaved changes?');
    expect(model.select).not.toHaveBeenCalledWith('agents', 'agt_scribe');
    expect(form()).toBeTruthy();
    expect(input('Workspace').value).toBe('/Users/me/notes');

    // No keeps the edit and the selection.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(input('Workspace').value).toBe('/Users/me/notes');
    // A double-click (open) asks too.
    await user.dblClick(row('scribe'));
    expect(screen.getByRole('alertdialog').textContent).toContain('Discard unsaved changes?');
    expect(model.select).not.toHaveBeenCalledWith('agents', 'agt_scribe');

    await user.click(screen.getByRole('button', { name: '[Enter] yes' }));
    await waitFor(() => expect(screen.getByRole('form', { name: 'Agent scribe' })).toBeTruthy());
    expect(model.select).toHaveBeenCalledWith('agents', 'agt_scribe');

    // A clean form switches without asking.
    await user.click(row('librarian'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('form', { name: 'Agent librarian' })).toBeTruthy();
  });

  it('Mod+S saves only while dirty', async () => {
    const { model, user } = renderApp(agents());
    act(() => {
      fireEvent.keyDown(document.body, { key: 's', metaKey: true });
    });
    expect(model.updateAgent).not.toHaveBeenCalled();
    await user.type(input('Model'), '-x');
    act(() => {
      fireEvent.keyDown(input('Model'), { key: 's', metaKey: true });
    });
    await waitFor(() => expect(model.updateAgent).toHaveBeenCalledTimes(1));
    expect(model.updateAgent.mock.calls[0]?.[1]).toStrictEqual({ ...LIBRARIAN.definition, model: { ...LIBRARIAN.definition.model, default: 'claude-sonnet-5-5-x' } });
  });

  it('+ add on skills opens the picker and adds a chip; × removes it', async () => {
    const { user } = renderApp(agents());
    const skills = (): HTMLElement => within(form()).getByRole('group', { name: 'Skills' });
    await user.click(within(skills()).getByRole('button', { name: '+ add' }));
    const picker = screen.getByRole('dialog', { name: 'Add skill' });
    // Only the skills the agent lacks are offered.
    expect(within(picker).getAllByRole('option').map((o) => o.textContent?.split('tags')[0])).toEqual(['tagging']);
    await user.click(within(picker).getByRole('option', { name: /tagging/ }));
    expect(screen.queryByRole('dialog', { name: 'Add skill' })).toBeNull();
    expect(within(skills()).getByText('tagging')).toBeTruthy();
    expect(within(form()).getByText('unsaved: skills')).toBeTruthy();
    await user.click(within(skills()).getByRole('button', { name: 'Remove tagging' }));
    expect(within(skills()).queryByText('tagging')).toBeNull();
    expect(within(form()).queryByText(/^unsaved:/)).toBeNull();
    await user.click(within(skills()).getByRole('button', { name: 'Remove note-taking' }));
    expect(within(form()).getByText('unsaved: skills')).toBeTruthy();
    // Esc closes the picker without adding.
    await user.click(within(within(form()).getByRole('group', { name: 'MCP servers' })).getByRole('button', { name: '+ add' }));
    expect(screen.getByRole('dialog', { name: 'Add MCP server' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Add MCP server' })).toBeNull();
  });

  it('the Cost sub-tab shows the gated reason when cost is unavailable', async () => {
    const reason = 'E_PROTOCOL_VERSION: the running supervisor is older than this app';
    const { model, user, unmount } = renderApp(agents({ unavailable: { cost: reason } }));
    await user.click(screen.getByRole('tab', { name: 'Cost' }));
    expect(screen.getByRole('tabpanel').textContent).toContain(`cost unavailable: ${reason}`);
    expect(model.loadAgentCosts).not.toHaveBeenCalled();
    unmount();

    // A load that finished without a summary (failed, or a deleted agent) is `no cost data`, not loading forever.
    const empty = renderApp(agents());
    await empty.user.click(screen.getByRole('tab', { name: 'Cost' }));
    await waitFor(() => expect(screen.getByRole('tabpanel').textContent).toBe('no cost data'));
    empty.unmount();

    // Available: it loads this agent's summary into its own slot and lists it by day and by session.
    const summary: CostSummary = {
      total_usd: 12.4,
      today_usd: 1.2,
      by_day: [
        { day: '2026-11-08', usd: 1.2, turns: 3 },
        { day: '2026-11-07', usd: 11.2, turns: 1 },
      ],
      by_session: [{ session_id: 'ses_run1', agent_id: 'agt_librarian', usd: 12.4, turns: 4 }],
      by_agent: [{ agent_id: 'agt_librarian', agent_name: 'librarian', usd: 12.4 }],
    };
    const second = renderApp(agents({ agentCosts: { agentId: 'agt_librarian', summary } }));
    await second.user.click(screen.getByRole('tab', { name: 'Cost' }));
    expect(second.model.loadAgentCosts).toHaveBeenCalledWith('agt_librarian');
    const panel = screen.getByRole('tabpanel');
    const days = within(panel).getByRole('region', { name: 'By day' });
    expect([...days.querySelectorAll('.agent-cost__line')].map((l) => l.textContent)).toEqual(['2026-11-08  $1.20  3 turns', '2026-11-07  $11.20  1 turn']);
    expect(panel.textContent).toContain('index the brain');
    expect(panel.textContent).toContain('$12.40');
  });

  it('the YAML sub-tab shows the serialised definition; Open in editor calls native.editInEditor, and a valid edit calls updateAgent', async () => {
    const { model, native, user } = renderApp(agents());
    const stop = vi.fn();
    native.editInEditor.mockResolvedValueOnce(stop);
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    const panel = screen.getByRole('tabpanel');
    expect(panel.querySelector('pre')?.textContent).toBe(toYaml(LIBRARIAN.definition));
    expect(panel.textContent).toContain('permissions.disallowed_tools');
    await user.click(within(panel).getByRole('button', { name: 'Open in editor' }));
    expect(native.editInEditor).toHaveBeenCalledWith('librarian.yaml', toYaml(LIBRARIAN.definition), expect.any(Function), expect.any(Function));
    const onChange = native.editInEditor.mock.calls[0]?.[2] as (text: string) => void;
    await act(async () => onChange(toYaml(LIBRARIAN.definition).replace('claude-sonnet-5-5', 'claude-opus-5-5')));
    expect(model.updateAgent).toHaveBeenCalledWith(
      'agt_librarian',
      { ...LIBRARIAN.definition, model: { ...LIBRARIAN.definition.model, default: 'claude-opus-5-5' } },
      'updated librarian from the editor',
    );
    // The successful update ends the watch; a later save of the temp copy does nothing.
    expect(stop).toHaveBeenCalledTimes(1);
    await act(async () => onChange(toYaml(LIBRARIAN.definition)));
    expect(model.updateAgent).toHaveBeenCalledTimes(1);
  });

  it('a terminal $EDITOR skipped for the default app is an info toast naming it', async () => {
    const { native, ui, user } = renderApp(agents());
    native.editInEditor.mockImplementationOnce(async (_name, _text, _onChange, onFallback) => {
      onFallback?.('nvim');
      return () => {};
    });
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    await user.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Open in editor' }));
    await waitFor(() => expect(ui.toast).toHaveBeenCalledWith('info', 'opened with the default app: nvim needs a terminal'));
  });

  it('an invalid edit from the editor toasts the issue path and does not update', async () => {
    const { model, native, user } = renderApp(agents());
    const stop = vi.fn();
    native.editInEditor.mockResolvedValueOnce(stop);
    await user.click(within(screen.getByRole('heading', { name: 'librarian' }).parentElement!).getByRole('button', { name: 'Open YAML in editor' }));
    const onChange = native.editInEditor.mock.calls[0]?.[2] as (text: string) => void;
    await act(async () => onChange(toYaml(LIBRARIAN.definition).replace('allow_shared: true', 'allow_shared: true\n  colour: red')));
    expect(model.updateAgent).not.toHaveBeenCalled();
    expect(model.toast).toHaveBeenCalledWith('err', expect.stringContaining('workspace.colour'));
    expect(model.toast).toHaveBeenCalledWith('err', expect.stringMatching(/^E_VALIDATION: librarian\.yaml: /));
    // Still watching: an invalid save does not end it; moving to another agent does.
    expect(stop).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('grid', { name: 'Agents' })).getByText('scribe'));
    expect(stop).toHaveBeenCalledTimes(1);
    await act(async () => onChange(toYaml(LIBRARIAN.definition)));
    expect(model.updateAgent).not.toHaveBeenCalled();
  });

  it('a form Save ends the editor watch of that agent', async () => {
    const { model, native, user } = renderApp(agents());
    const stop = vi.fn();
    native.editInEditor.mockResolvedValueOnce(stop);
    await user.click(within(screen.getByRole('heading', { name: 'librarian' }).parentElement!).getByRole('button', { name: 'Open YAML in editor' }));
    await waitFor(() => expect(native.editInEditor).toHaveBeenCalledTimes(1));
    const onChange = native.editInEditor.mock.calls[0]?.[2] as (text: string) => void;
    await user.type(input('Model'), '-x');
    await user.click(within(form()).getByRole('button', { name: 'Save' }));
    expect(model.updateAgent).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    // A later save of the (now older) copy does not revert the form's save.
    await act(async () => onChange(toYaml(LIBRARIAN.definition)));
    expect(model.updateAgent).toHaveBeenCalledTimes(1);
  });

  it('an editor save is refused when the agent changed since the copy was made', async () => {
    const { model, native, user } = renderApp(agents());
    const stop = vi.fn();
    native.editInEditor.mockResolvedValueOnce(stop);
    await user.click(within(screen.getByRole('heading', { name: 'librarian' }).parentElement!).getByRole('button', { name: 'Open YAML in editor' }));
    await waitFor(() => expect(native.editInEditor).toHaveBeenCalledTimes(1));
    const onChange = native.editInEditor.mock.calls[0]?.[2] as (text: string) => void;
    // Another client (or a form) saved version 2 meanwhile.
    act(() => model.set({ ...model.getSnapshot(), agents: [{ ...LIBRARIAN, version: 2 }, SCRIBE] }));
    await act(async () => onChange(toYaml(LIBRARIAN.definition).replace('claude-sonnet-5-5', 'claude-opus-5-5')));
    expect(model.updateAgent).not.toHaveBeenCalled();
    expect(model.toast).toHaveBeenCalledWith('err', 'E_CONFLICT: librarian.yaml: agent changed since the editor opened; press e again');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('two quick editor saves send one update; a change of home ends the watch', async () => {
    const { model, native, user } = renderApp(agents());
    const stop = vi.fn();
    native.editInEditor.mockResolvedValue(stop);
    const open = async (): Promise<(text: string) => void> => {
      await user.click(within(screen.getByRole('heading', { name: 'librarian' }).parentElement!).getByRole('button', { name: 'Open YAML in editor' }));
      await waitFor(() => expect(native.editInEditor).toHaveBeenCalled());
      return native.editInEditor.mock.lastCall?.[2] as (text: string) => void;
    };
    let finish: () => void = () => {};
    model.updateAgent.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const onChange = await open();
    const edited = toYaml(LIBRARIAN.definition).replace('claude-sonnet-5-5', 'claude-opus-5-5');
    act(() => {
      onChange(edited);
      onChange(edited);
    });
    expect(model.updateAgent).toHaveBeenCalledTimes(1);
    expect(model.toast).toHaveBeenCalledWith('info', 'librarian.yaml: still applying the previous save');
    await act(async () => finish());
    expect(stop).toHaveBeenCalledTimes(1);

    const again = await open();
    act(() => model.set({ ...model.getSnapshot(), home: '/Users/me/other-ando' }));
    expect(stop).toHaveBeenCalledTimes(2);
    await act(async () => again(edited));
    expect(model.updateAgent).toHaveBeenCalledTimes(1);
  });

  it('pressing Open YAML in editor again replaces the watch instead of stacking a second one', async () => {
    const { native, user } = renderApp(agents());
    const first = vi.fn();
    const second = vi.fn();
    native.editInEditor.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const button = (): HTMLElement => within(screen.getByRole('heading', { name: 'librarian' }).parentElement!).getByRole('button', { name: 'Open YAML in editor' });
    await user.click(button());
    await user.click(button());
    await waitFor(() => expect(native.editInEditor).toHaveBeenCalledTimes(2));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('New session in the header (and n) opens the New session form with the agent and the default harness pre-selected', async () => {
    const status = { config: { max_concurrent_sessions: 4, default_harness: 'claude-code' }, harnesses: ['fake', 'claude-code'] } as never;
    const base = agents();
    const { user } = renderApp({ ...base, selected: { ...base.selected, agents: 'agt_scribe' }, server: { ...base.server, status } });
    await user.click(within(screen.getByRole('heading', { name: 'scribe' }).parentElement!).getByRole('button', { name: 'New session' }));
    let sheet = screen.getByRole('dialog', { name: 'New session' });
    expect((within(sheet).getByLabelText('Agent') as HTMLSelectElement).value).toBe('scribe');
    expect((within(sheet).getByLabelText('Harness') as HTMLSelectElement).value).toBe('claude-code');
    await user.keyboard('{Escape}');
    act(() => {
      fireEvent.keyDown(document.body, { key: 'n' });
    });
    sheet = screen.getByRole('dialog', { name: 'New session' });
    expect((within(sheet).getByLabelText('Agent') as HTMLSelectElement).value).toBe('scribe');
  });

  it('the Sessions sub-tab lists this agent’s sessions and a double-click opens one on the Sessions tab', async () => {
    const { model, ui, user } = renderApp(agents());
    const panel = screen.getByRole('tabpanel');
    const grid = within(panel).getByRole('grid', { name: 'librarian sessions' });
    expect(within(grid).getAllByRole('row').map((r) => r.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('index the brain'), expect.stringContaining('weekly digest'), expect.stringContaining('tag notes')]),
    );
    expect(grid.textContent).not.toContain('daily notes');
    await user.dblClick(within(grid).getByText('weekly digest'));
    expect(ui.goTo).toHaveBeenCalledWith('sessions', 'ses_run2');
    expect(model.getSnapshot().tab).toBe('sessions');
  });

  it('the Memory sub-tab lists the entries, reads one in place, and runs Write and Search', async () => {
    const entry = { key: 'style/notes', revision: 3, sha256: 'x', bytes: 2048, created_at: ago(MIN), updated_at: ago(MIN), source_session_id: null };
    const { model, ui, user } = renderApp(agents({ memory: { agentId: 'agt_librarian', entries: [entry] } }));
    model.readMemory.mockResolvedValueOnce({ entry, content: '# Style\nshort notes' } as never);
    await user.click(screen.getByRole('tab', { name: 'Memory · 1' }));
    const panel = screen.getByRole('tabpanel');
    await user.click(within(panel).getByText('style/notes'));
    expect(model.readMemory).toHaveBeenCalledWith('agt_librarian', 'style/notes');
    await waitFor(() => expect(panel.querySelector('pre')?.textContent).toBe('# Style\nshort notes'));
    await user.click(within(panel).getByRole('button', { name: 'Write' }));
    expect(screen.getByRole('dialog', { name: 'Write memory · librarian' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(within(panel).getByRole('button', { name: 'Search' }));
    expect(screen.getByRole('dialog', { name: 'Search memory · librarian' })).toBeTruthy();
    await user.keyboard('{Escape}');

    // The agent's memory actions reach the sub-tab from anywhere on the detail: a search shows its hits there.
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    expect(ui.memoryKey()).toBe('style/notes');
    act(() => ui.showMemoryHits('agt_librarian', 'short', [{ key: 'style/notes', line: 2, text: 'short notes' }]));
    expect(screen.getByRole('tab', { name: 'Memory · 1' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').textContent).toContain('1 hit for “short”');
    expect(screen.getByRole('tabpanel').textContent).toContain('style/notes:2 short notes');
  });
});
