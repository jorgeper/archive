// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { AndoError } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import type { DesktopSnapshot } from '../src/model/snapshot.js';
import { agentRecord, inputRequest, mcpRecord, memoryEntry, SESSION_ID, skillRecord, snapshot } from './helpers/fixtures.js';
import { renderApp } from './helpers/render.js';

const SHA = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('Inbox, Skills, MCP and Memory tabs', () => {
  it('Inbox: lists pending requests, shows the full prompt, Allow responds and Open session goes to the Sessions tab', async () => {
    const second = inputRequest({ id: 'inp_0002', created_at: '2026-11-08T10:05:00.000Z', prompt: { tool_name: 'Edit', input: { file_path: '/tmp/a.md' }, suggestions: [] } });
    const first = inputRequest({ prompt: { tool_name: 'Bash', input: { command: 'git push origin main', timeout: 5 }, suggestions: [] } });
    const snap: DesktopSnapshot = { ...snapshot('inbox', { pending: 1 }), inbox: [first, second] };
    const { model, ui, user } = renderApp(snap);
    const grid = screen.getByRole('grid', { name: 'Inbox' });
    expect(within(grid).getAllByRole('row').filter((r) => r.textContent?.includes('permission'))).toHaveLength(2);
    expect(grid.textContent).toContain('git push origin main');
    expect(screen.getByLabelText('Full prompt').textContent).toContain('"timeout": 5');
    expect(grid.querySelector('[data-focus="list"]') ?? grid.closest('[data-focus="list"]')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(model.respond).toHaveBeenCalledWith(first, { kind: 'permission', behavior: 'allow', remember: false });

    await user.click(screen.getByRole('button', { name: 'Open session' }));
    expect(ui.goTo).toHaveBeenCalledWith('sessions', SESSION_ID);
    expect(model.getSnapshot().tab).toBe('sessions');
  });

  it('Skills: detail shows files, sha256 and referencing agents; Remove shows the E_REFERENCED reason as a toast when refused', async () => {
    const librarian = agentRecord();
    const used = { ...librarian, definition: { ...librarian.definition, skills: [skillRecord.name] } };
    const skill = { ...skillRecord, sha256: SHA, files: ['SKILL.md', 'refs/style.md'] };
    const snap: DesktopSnapshot = { ...snapshot('skills'), skills: [skill], agents: [used], detail: { skill, mcp: null } };
    const { model, user } = renderApp(snap);
    const grid = screen.getByRole('grid', { name: 'Skills' });
    expect(grid.textContent).toContain(SHA.slice(0, 12));
    expect(grid.textContent).not.toContain(SHA);
    expect(screen.getByText(SHA)).toBeTruthy();
    expect(screen.getByText('refs/style.md')).toBeTruthy();
    expect(screen.getByText('/skills/note-taking')).toBeTruthy();
    expect(screen.getByText('Referenced by').nextElementSibling?.textContent).toBe('librarian');

    model.removeSkill.mockRejectedValueOnce(new AndoError('E_REFERENCED', 'skill note-taking is used by agent librarian'));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.click(screen.getByRole('button', { name: '[Enter] yes' }));
    await waitFor(() => expect(model.getSnapshot().toasts.map((t) => t.text)).toContain('E_REFERENCED: skill note-taking is used by agent librarian'));
    expect(model.removeSkill).toHaveBeenCalledWith('note-taking');
  });

  it('MCP: env table marks set and unset vars without values; Add from file parses YAML and calls mcp.add', async () => {
    const shown = { ...mcpRecord, definition: { ...mcpRecord.definition, env: { GITHUB_TOKEN: { from_env: 'GH' }, OTHER: { from_env: 'OTHER' } } }, env_present: { GITHUB_TOKEN: true, OTHER: false } };
    const snap: DesktopSnapshot = { ...snapshot('mcp'), detail: { skill: null, mcp: shown as never } };
    const { model, native, user } = renderApp(snap);
    const env = screen.getByRole('table', { name: 'Environment' });
    const rows = within(env).getAllByRole('row').map((r) => r.textContent);
    expect(rows).toEqual(['GITHUB_TOKENset ✓', 'OTHERunset ✗']);
    expect(within(env).getByText('set ✓').className).toContain('state-running');
    expect(within(env).getByText('unset ✗').className).toContain('state-failed');
    expect(screen.getAllByText('gh-mcp', { selector: '.mono' }).length).toBe(2);

    native.pickFile.mockResolvedValueOnce('/defs/gh2.yaml');
    native.readTextFile.mockResolvedValueOnce('schema_version: 1\ntype: stdio\ncommand: gh2\n');
    await user.click(screen.getAllByRole('button', { name: 'Add from file…' })[0]!);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add server' }));
    await waitFor(() => expect(model.request).toHaveBeenCalled());
    expect(model.request).toHaveBeenCalledWith('mcp.add', { name: 'gh2', definition: { schema_version: 1, type: 'stdio', command: 'gh2' }, replace: false });
  });

  it('Memory: choosing an agent loads entries; clicking one reads it; Save writes with expected_revision; search replaces the list', async () => {
    const scribe = agentRecord('scribe', 'agt_scribe');
    const snap: DesktopSnapshot = { ...snapshot('memory'), agents: [agentRecord(), scribe], memory: { agentId: 'agt_librarian', entries: [memoryEntry] } };
    const { model, ui, user } = renderApp(snap);

    await user.selectOptions(screen.getByLabelText('Agent'), 'scribe');
    expect(model.select).toHaveBeenCalledWith('memory', 'agt_scribe');
    await user.selectOptions(screen.getByLabelText('Agent'), 'librarian');

    model.readMemory.mockResolvedValueOnce({ entry: memoryEntry, content: '# Style\nshort notes' } as never);
    await user.click(screen.getByText('style/notes'));
    expect(model.readMemory).toHaveBeenCalledWith('agt_librarian', 'style/notes');
    await waitFor(() => expect(screen.getByLabelText('Entry content').textContent).toBe('# Style\nshort notes'));
    expect(ui.memoryKey()).toBe('style/notes');

    // A stale revision shows the supervisor's message and keeps the draft.
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByLabelText('Entry content');
    await user.clear(box);
    await user.type(box, 'new text');
    model.request.mockRejectedValueOnce(new AndoError('E_CONFLICT', 'revision is stale', { hint: 're-read the entry' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('E_CONFLICT: revision is stale');
    expect(screen.getByRole('alert').textContent).toContain('re-read the entry');
    expect((screen.getByLabelText('Entry content') as HTMLTextAreaElement).value).toBe('new text');

    model.readMemory.mockResolvedValueOnce({ entry: { ...memoryEntry, revision: 4 }, content: 'new text' } as never);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    expect(model.request).toHaveBeenLastCalledWith('memory.write', { agent: 'agt_librarian', key: 'style/notes', content: 'new text', expected_revision: 3 });
    expect(screen.getByLabelText('Entry content').textContent).toBe('new text');

    // Search: the hits replace the list until cleared.
    model.request.mockResolvedValueOnce([{ key: 'style/notes', line: 2, text: 'short notes' }] as never);
    await user.type(screen.getByLabelText('Search memory'), 'short{Enter}');
    await waitFor(() => expect(screen.getByLabelText('Search results').textContent).toContain('style/notes:2 short notes'));
    expect(model.request).toHaveBeenLastCalledWith('memory.search', { agent: 'agt_librarian', query: 'short' });
    expect(screen.queryByRole('grid', { name: 'librarian memory' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('grid', { name: 'librarian memory' })).toBeTruthy();
  });
});
