// @vitest-environment jsdom
import { fireEvent, screen, within } from '@testing-library/react';
import { AndoError, type AgentRecord, type ServerStatus } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import type { DesktopSnapshot } from '../src/model/snapshot.js';
import { agentRecord, mcpRecord, sessionItem, skillRecord, snapshot } from './helpers/fixtures.js';
import { renderApp } from './helpers/render.js';

const STATUS = { config: { max_concurrent_sessions: 4, default_harness: 'claude-code' }, harnesses: ['fake', 'claude-code'] } as unknown as ServerStatus;
const base = agentRecord();
const LIBRARIAN: AgentRecord = {
  ...base,
  definition: {
    ...base.definition,
    system_prompt: 'You are the librarian.',
    model: { default: 'claude-opus-5-5', effort: 'high', fallback: 'error' },
    skills: ['note-taking'],
    mcp_servers: ['github'],
    memory: { access: 'read-only' },
    permissions: { mode: 'plan', disallowed_tools: ['Bash'] },
    workspace: { default: '/Users/me/vault', allow_shared: false },
  },
};

function agentsTab(over: Partial<DesktopSnapshot> = {}): DesktopSnapshot {
  const s = snapshot('agents');
  return {
    ...s,
    agents: [LIBRARIAN],
    skills: [skillRecord, { ...skillRecord, name: 'tagging', description: 'tags' }],
    mcp: [mcpRecord],
    server: { ...s.server, status: STATUS },
    ...over,
  };
}

/** Opens the launcher from the Agents tab's `+ New agent` and returns its sheet. */
function open(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: '+ New agent' }));
  return screen.getByRole('dialog', { name: 'New agent' });
}

describe('the New agent launcher', () => {
  it('shows the TUI launcher’s fields; typing a task fills the name (deduped) until the name is edited', async () => {
    const { user } = renderApp(agentsTab({ agents: [LIBRARIAN, agentRecord('index-second-brain', 'agt_x')] }));
    const sheet = open();
    const labels = [...sheet.querySelectorAll('.form-row')].map((r) => r.querySelector('.form-row__label')?.textContent);
    expect(labels).toEqual(['Task', 'Name', 'Start from', 'Harness', 'Model', 'Skills', 'MCP servers', 'Workspace', 'Memory']);
    expect((within(sheet).getByLabelText('Harness') as HTMLSelectElement).value).toBe('claude-code');
    expect([...(within(sheet).getByLabelText('Start from') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['blank', 'copy librarian', 'copy index-second-brain']);
    expect((within(sheet).getByLabelText('Memory') as HTMLSelectElement).value).toBe('read-write');
    expect((within(sheet).getByLabelText('Model') as HTMLInputElement).value).toBe('claude-sonnet-5-5');

    await user.type(within(sheet).getByLabelText('Task'), 'Index the second brain');
    expect((within(sheet).getByLabelText('Name') as HTMLInputElement).value).toBe('index-second-brain-2');
    await user.clear(within(sheet).getByLabelText('Name'));
    await user.type(within(sheet).getByLabelText('Name'), 'indexer');
    await user.type(within(sheet).getByLabelText('Task'), ' weekly');
    expect((within(sheet).getByLabelText('Name') as HTMLInputElement).value).toBe('indexer');
  });

  it('Create and start calls agent.create then createSession with task, workspace and harness and goes to the Sessions tab', async () => {
    const { model, ui, user } = renderApp(agentsTab());
    model.request.mockResolvedValueOnce({ id: 'agt_new' } as never);
    model.createSession.mockResolvedValueOnce(sessionItem({ id: 'ses_new' }) as never);
    const sheet = open();
    await user.type(within(sheet).getByLabelText('Task'), 'Index the second brain');
    await user.type(within(sheet).getByLabelText('Workspace'), '/Users/me/vault');
    await user.click(within(sheet).getByRole('button', { name: 'Create and start' }));

    expect(model.request).toHaveBeenCalledWith('agent.create', {
      definition: {
        schema_version: 1,
        name: 'index-second-brain',
        description: '',
        system_prompt: 'Index the second brain',
        runtime: 'claude-code',
        model: { default: 'claude-sonnet-5-5', fallback: 'error' },
        skills: [],
        mcp_servers: [],
        memory: { access: 'read-write' },
        permissions: { mode: 'ask', disallowed_tools: [] },
        workspace: { default: '/Users/me/vault', allow_shared: false },
        inherit_user_settings: false,
      },
    });
    expect(model.createSession).toHaveBeenCalledWith({ agent: 'index-second-brain', task: 'Index the second brain', workspace: '/Users/me/vault', harness: 'claude-code' });
    expect(model.request.mock.invocationCallOrder[0]!).toBeLessThan(model.createSession.mock.invocationCallOrder[0]!);
    expect(ui.goTo).toHaveBeenCalledWith('sessions', 'ses_new');
    expect(model.getSnapshot().tab).toBe('sessions');
    expect(screen.queryByRole('dialog', { name: 'New agent' })).toBeNull();
  });

  it('Create only stops after agent.create; a start without a workspace is refused before anything is created', async () => {
    const { model, user } = renderApp(agentsTab());
    const sheet = open();
    await user.type(within(sheet).getByLabelText('Task'), 'Tidy up');
    await user.click(within(sheet).getByRole('button', { name: 'Create and start' }));
    expect(within(sheet).getByRole('alert').textContent).toBe('E_VALIDATION: a workspace is needed to start a session (or choose Create only)');
    expect(model.request).not.toHaveBeenCalled();

    await user.click(within(sheet).getByRole('button', { name: 'Create only' }));
    expect(model.request).toHaveBeenCalledWith('agent.create', { definition: expect.objectContaining({ name: 'tidy-up' }) });
    expect(model.createSession).not.toHaveBeenCalled();
    expect(model.toast).toHaveBeenCalledWith('ok', 'created agent tidy-up');
    expect(screen.queryByRole('dialog', { name: 'New agent' })).toBeNull();
  });

  it('copy pre-fills model, skills, mcp, memory (and the workspace) and keeps the base agent’s prompt and guard rails', async () => {
    const { model, user } = renderApp(agentsTab());
    const sheet = open();
    await user.type(within(sheet).getByLabelText('Task'), 'Review the notes');
    await user.selectOptions(within(sheet).getByLabelText('Start from'), 'copy librarian');
    expect((within(sheet).getByLabelText('Model') as HTMLInputElement).value).toBe('claude-opus-5-5');
    const pressed = (group: string): string[] =>
      within(within(sheet).getByRole('group', { name: group }))
        .getAllByRole('button')
        .filter((b) => b.getAttribute('aria-pressed') === 'true')
        .map((b) => b.textContent?.replace('×', '') ?? '');
    expect(pressed('Skills')).toEqual(['note-taking']);
    expect(pressed('MCP servers')).toEqual(['github']);
    expect((within(sheet).getByLabelText('Memory') as HTMLSelectElement).value).toBe('read-only');
    expect((within(sheet).getByLabelText('Workspace') as HTMLInputElement).value).toBe('/Users/me/vault');
    // Back to blank restores the defaults.
    await user.selectOptions(within(sheet).getByLabelText('Start from'), 'blank');
    expect((within(sheet).getByLabelText('Model') as HTMLInputElement).value).toBe('claude-sonnet-5-5');
    expect(pressed('Skills')).toEqual([]);
    await user.selectOptions(within(sheet).getByLabelText('Start from'), 'copy librarian');

    await user.click(within(sheet).getByRole('button', { name: 'Create only' }));
    expect(model.request).toHaveBeenCalledWith('agent.create', {
      definition: expect.objectContaining({
        name: 'review-notes',
        system_prompt: 'You are the librarian.',
        model: { default: 'claude-opus-5-5', effort: 'high', fallback: 'error' },
        skills: ['note-taking'],
        mcp_servers: ['github'],
        memory: { access: 'read-only' },
        permissions: { mode: 'plan', disallowed_tools: ['Bash'] },
        workspace: { default: '/Users/me/vault', allow_shared: false },
      }),
    });
  });

  it('a session that fails after the agent was created turns the sheet into New session for that agent, with the error and the inputs kept', async () => {
    const { model, user } = renderApp(agentsTab());
    model.request.mockResolvedValueOnce({ id: 'agt_new' } as never);
    model.createSession.mockRejectedValueOnce(new AndoError('E_BUSY', 'max concurrent sessions reached'));
    const sheet = open();
    await user.type(within(sheet).getByLabelText('Task'), 'Index the second brain');
    await user.type(within(sheet).getByLabelText('Workspace'), '/Users/me/vault');
    await user.click(within(sheet).getByRole('button', { name: 'Create and start' }));

    expect(screen.queryByRole('dialog', { name: 'New agent' })).toBeNull();
    const retry = screen.getByRole('dialog', { name: 'New session' });
    expect(within(retry).getByRole('alert').textContent).toBe('agent index-second-brain created; its session did not start: E_BUSY: max concurrent sessions reached');
    expect((within(retry).getByLabelText('Agent') as HTMLSelectElement).value).toBe('index-second-brain');
    expect((within(retry).getByLabelText('Task') as HTMLTextAreaElement).value).toBe('Index the second brain');
    expect((within(retry).getByLabelText('Workspace') as HTMLInputElement).value).toBe('/Users/me/vault');
    expect((within(retry).getByLabelText('Harness') as HTMLSelectElement).value).toBe('claude-code');

    model.createSession.mockResolvedValueOnce(sessionItem({ id: 'ses_new' }) as never);
    await user.click(within(retry).getByRole('button', { name: 'Start session' }));
    expect(model.request).toHaveBeenCalledTimes(1);
    expect(model.createSession).toHaveBeenLastCalledWith({ agent: 'index-second-brain', task: 'Index the second brain', workspace: '/Users/me/vault', harness: 'claude-code' });
    expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
  });
});
