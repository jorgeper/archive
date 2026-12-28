import type { AgentDefinition } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { dirtyFields, fromForm, parseYaml, toForm, toYaml } from '../src/tabs/agents/form.js';
import { definitionFromLauncher, suggestName } from '../src/tabs/agents/launcher.js';

/** An agent with every field the form does not show set away from its default. */
const DEF: AgentDefinition = {
  schema_version: 1,
  name: 'librarian',
  description: 'Keeps the second brain tidy.',
  system_prompt: 'You are the librarian.',
  runtime: 'claude-code',
  model: { default: 'claude-sonnet-5-5', effort: 'high', fallback: 'error' },
  skills: ['note-taking'],
  mcp_servers: ['filesystem'],
  memory: { access: 'off' },
  permissions: { mode: 'accept-edits', disallowed_tools: ['Bash'] },
  workspace: { default: '/Users/me/vault', allow_shared: true },
  inherit_user_settings: true,
};

describe('the agent form (pure)', () => {
  it('toForm / fromForm round-trip carries every unshown field unchanged when only the model changes', () => {
    const values = toForm(DEF);
    expect(values).toEqual({
      name: 'librarian',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      workspace: '/Users/me/vault',
      permissionMode: 'accept-edits',
      skills: ['note-taking'],
      mcp: ['filesystem'],
      systemPrompt: 'You are the librarian.',
    });
    expect(fromForm(DEF, toForm(DEF))).toStrictEqual(DEF);
    const out = fromForm(DEF, { ...values, model: 'claude-opus-5-5' });
    expect(out).toStrictEqual({ ...DEF, model: { ...DEF.model, default: 'claude-opus-5-5' } });
    // The input definition is not mutated.
    expect(DEF.model.default).toBe('claude-sonnet-5-5');
  });

  it('dirtyFields lists changed fields in form order', () => {
    const v = toForm(DEF);
    expect(dirtyFields(DEF, v)).toEqual([]);
    expect(dirtyFields(DEF, { ...v, workspace: '/Users/me/notes', model: 'claude-opus-5-5' })).toEqual(['model', 'workspace']);
    expect(
      dirtyFields(DEF, { ...v, systemPrompt: 'x', mcp: [], skills: ['note-taking', 'tagging'], permissionMode: 'plan', effort: '', name: 'lib' }),
    ).toEqual(['name', 'effort', 'permissions', 'skills', 'mcp servers', 'system prompt']);
  });

  it('effort "" removes model.effort; a chosen effort sets it', () => {
    const none = fromForm(DEF, { ...toForm(DEF), effort: '' });
    expect(none.model).toStrictEqual({ default: 'claude-sonnet-5-5', fallback: 'error' });
    expect('effort' in none.model).toBe(false);
    const max = fromForm(none, { ...toForm(none), effort: 'max' });
    expect(max.model).toStrictEqual({ default: 'claude-sonnet-5-5', effort: 'max', fallback: 'error' });
    // An empty workspace drops workspace.default and keeps allow_shared.
    expect(fromForm(DEF, { ...toForm(DEF), workspace: '' }).workspace).toStrictEqual({ allow_shared: true });
  });

  it('parseYaml rejects an unknown key naming its path and accepts a valid file', () => {
    const ok = parseYaml(toYaml(DEF));
    expect(ok).toEqual({ ok: true, def: DEF });

    const bad = parseYaml(toYaml(DEF).replace('fallback: error', 'fallback: error\n  colour: red'));
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error).toContain('model.colour');

    const wrong = parseYaml(toYaml({ ...DEF, permissions: { mode: 'yolo' as never, disallowed_tools: [] } }));
    expect(wrong.ok === false && wrong.error.includes('permissions.mode')).toBe(true);

    const broken = parseYaml('name: [unclosed');
    expect(broken.ok).toBe(false);
  });
});

describe('the launcher (pure)', () => {
  it('suggestName slugs the task to ≤ 24 chars and dedupes against taken names', () => {
    expect(suggestName('Index the second brain', [])).toBe('index-second-brain');
    expect(suggestName('Summarise the Kubernetes troubleshooting runbooks', []).length).toBeLessThanOrEqual(24);
    expect(suggestName('Summarise the Kubernetes troubleshooting runbooks', [])).toBe('summarise-kubernetes');
    expect(suggestName('Index the second brain', ['index-second-brain'])).toBe('index-second-brain-2');
    expect(suggestName('Index the second brain', ['index-second-brain', 'index-second-brain-2'])).toBe('index-second-brain-3');
    expect(suggestName('a'.repeat(40), [])).toBe('a'.repeat(24));
    expect(suggestName('   ', [])).toBe('');
    expect(suggestName('Review PR #3!', [])).toMatch(/^[a-z0-9][a-z0-9-]*$/);
  });

  it('definitionFromLauncher copies the base agent’s prompt, permissions and effort when start_from is a copy', () => {
    const values = {
      task: 'tidy the notes',
      name: 'tidy-notes',
      start_from: 'copy librarian',
      model: 'claude-opus-5-5',
      skills: ['tagging'],
      mcp: [],
      workspace: '/Users/me/notes',
      memory: 'read-only',
    };
    expect(definitionFromLauncher(values, DEF)).toStrictEqual({
      schema_version: 1,
      name: 'tidy-notes',
      description: 'Keeps the second brain tidy.',
      system_prompt: 'You are the librarian.',
      runtime: 'claude-code',
      model: { default: 'claude-opus-5-5', effort: 'high', fallback: 'error' },
      skills: ['tagging'],
      mcp_servers: [],
      memory: { access: 'read-only' },
      permissions: { mode: 'accept-edits', disallowed_tools: ['Bash'] },
      workspace: { default: '/Users/me/notes', allow_shared: false },
      inherit_user_settings: true,
    });
    // Blank: the task is the prompt, the guard rails are the defaults.
    const blank = definitionFromLauncher({ ...values, start_from: 'blank', workspace: '' }, null);
    expect(blank.system_prompt).toBe('tidy the notes');
    expect(blank.permissions).toStrictEqual({ mode: 'ask', disallowed_tools: [] });
    expect(blank.model).toStrictEqual({ default: 'claude-opus-5-5', fallback: 'error' });
    expect(blank.workspace).toStrictEqual({ allow_shared: false });
    expect(blank.memory).toStrictEqual({ access: 'read-only' });
  });
});
