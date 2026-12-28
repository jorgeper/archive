import fs from 'node:fs';
import path from 'node:path';
import { McpDefinitionSchema } from '@ando/protocol';
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { buildSdkOptions, filterPermissionSuggestions } from '../src/index.js';
import { LIBRARIAN_PROMPT, makePrepared } from './fixtures.js';

const projectTools = {
  name: 'project-tools',
  definition: McpDefinitionSchema.parse({ schema_version: 1, type: 'stdio', command: 'tools', env: { TOK: { from_env: 'TOK' } } }),
};

describe('buildSdkOptions', () => {
  it('maps the librarian fixture to SDK options', () => {
    const prep = makePrepared();
    const { options, warnings } = buildSdkOptions(prep, { PATH: '/usr/bin' });
    expect(options.cwd).toBe('/work/librarian');
    expect(options.model).toBe('claude-sonnet-5-5');
    expect(options.permissionMode).toBe('default');
    expect(options.settingSources).toEqual([]);
    expect(options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: `${LIBRARIAN_PROMPT}\n\n# Memory` });
    expect(options.plugins).toEqual([{ type: 'local', path: path.join(prep.session_dir, 'plugin') }]);
    expect(options.plugins?.[0]?.path.endsWith('/plugin')).toBe(true);
    expect(options.resume).toBeUndefined();
    expect('resume' in options).toBe(false);
    expect('effort' in options).toBe(false);
    expect('disallowedTools' in options).toBe(false);
    expect('canUseTool' in options).toBe(false);
    expect(options.includePartialMessages).toBe(true);
    expect(options.persistSession).toBe(true);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.mcpServers).toEqual({});
    expect(warnings).toEqual([]);
  });

  it('sets resume when a resume id is present', () => {
    const { options } = buildSdkOptions(makePrepared({ resume_id: 'claude-sess-1' }), {});
    expect(options.resume).toBe('claude-sess-1');
  });

  it('inherits user settings with a warning', () => {
    const { options, warnings } = buildSdkOptions(makePrepared({ definition: { inherit_user_settings: true } }), {});
    expect(options.settingSources).toEqual(['user']);
    expect(warnings.some((w) => w.includes('inherited settings'))).toBe(true);
  });

  it('strips ANDO_* vars and undefined values from the child env', () => {
    const { options } = buildSdkOptions(makePrepared(), { ANDO_HOME: '/h', ANDO_X: 'y', PATH: '/usr/bin', EMPTY: undefined });
    expect(options.env).toEqual({ PATH: '/usr/bin' });
    expect(options.env).not.toHaveProperty('ANDO_HOME');
  });

  it.each([
    ['ask', 'default'],
    ['accept-edits', 'acceptEdits'],
    ['plan', 'plan'],
  ] as const)('maps permission mode %s to %s', (mode, expected) => {
    const { options } = buildSdkOptions(makePrepared({ session: { permission_mode: mode } }), {});
    expect(options.permissionMode).toBe(expected);
  });

  it('maps a valid effort and warns on an unknown one', () => {
    expect(buildSdkOptions(makePrepared({ snapshot: { effort: 'high' } }), {}).options.effort).toBe('high');
    const { options, warnings } = buildSdkOptions(makePrepared({ snapshot: { effort: 'turbo' } }), {});
    expect('effort' in options).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('turbo');
  });

  it('appends only the system prompt when the memory overview is empty', () => {
    const { options } = buildSdkOptions(makePrepared({ memory_overview: '' }), {});
    expect(options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: LIBRARIAN_PROMPT });
  });

  it('omits plugins when the snapshot has no skills', () => {
    const { options } = buildSdkOptions(makePrepared({ snapshot: { skills: [] } }), {});
    expect('plugins' in options).toBe(false);
  });

  it('maps disallowed tools', () => {
    const { options } = buildSdkOptions(makePrepared({ definition: { permissions: { disallowed_tools: ['Bash', 'WebFetch'] } } }), {});
    expect(options.disallowedTools).toEqual(['Bash', 'WebFetch']);
  });

  it('includes resolved MCP servers and warns about skipped ones without leaking values', () => {
    const prep = makePrepared({ snapshot: { mcp_servers: [projectTools] } });
    const ok = buildSdkOptions(prep, { TOK: 'secret-value-123' });
    expect(ok.options.mcpServers).toEqual({ 'project-tools': { type: 'stdio', command: 'tools', args: [], env: { TOK: 'secret-value-123' } } });
    expect(ok.warnings).toEqual([]);

    const skipped = buildSdkOptions(prep, {});
    expect(skipped.options.mcpServers).toEqual({});
    expect(skipped.warnings).toEqual(['mcp server "project-tools" skipped: env var TOK is not set']);
  });

  it('does no filesystem I/O', () => {
    const prep = makePrepared({ session_dir: '/nonexistent/ando-rc-session' });
    buildSdkOptions(prep, {});
    expect(fs.existsSync('/nonexistent/ando-rc-session')).toBe(false);
  });
});

describe('filterPermissionSuggestions', () => {
  const rule = (destination: PermissionUpdate['destination']): PermissionUpdate => ({
    type: 'addRules',
    rules: [{ toolName: 'Bash', ruleContent: 'ls' }],
    behavior: 'allow',
    destination,
  });
  const all = (['session', 'localSettings', 'userSettings', 'projectSettings', 'cliArg'] as const).map(rule);

  it('keeps only session suggestions by default', () => {
    expect(filterPermissionSuggestions(all, false).map((s) => s.destination)).toEqual(['session']);
  });

  it('also keeps localSettings when the agent inherits user settings', () => {
    expect(filterPermissionSuggestions(all, true).map((s) => s.destination)).toEqual(['session', 'localSettings']);
  });

  it('returns an empty list for undefined', () => {
    expect(filterPermissionSuggestions(undefined, true)).toEqual([]);
  });
});
