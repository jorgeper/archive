import fs from 'node:fs';
import type { SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { normalize, outcomeFromResult } from '../src/index.js';

const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/sdk-messages.json', import.meta.url), 'utf8')) as Record<string, SDKMessage>;
const msg = (name: string): SDKMessage => {
  const m = fixtures[name];
  if (m === undefined) throw new Error(`missing fixture ${name}`);
  return m;
};
const ctx = { turn_id: 'trn_1', initialized: false, inherited_settings: false };

describe('normalize', () => {
  it('maps the first system/init to runtime.initialized', () => {
    const events = normalize(msg('init'), { ...ctx, turn_id: null, inherited_settings: true });
    expect(events).toEqual([
      {
        type: 'runtime.initialized',
        turn_id: null,
        payload: {
          runtime_session_id: '6f1c2a8e-0d3b-4e5f-9a7b-1c2d3e4f5a6b',
          model: 'claude-sonnet-5-5',
          tools: ['Bash', 'Read', 'Write', 'Edit', 'Skill', 'AskUserQuestion'],
          skills: ['ando-ses-0123456789abcdef:note-taking'],
          mcp_servers: [{ name: 'project-tools', status: 'connected' }],
          plugins: [{ name: 'ando-ses-0123456789abcdef' }],
          slash_commands: ['/compact', '/clear', '/code-review'],
          api_key_source: 'none',
          inherited_settings: true,
        },
      },
    ]);
    expect('provider' in (events[0] ?? {})).toBe(false);
  });

  it('defaults missing init lists to empty arrays', () => {
    const bare = { ...(msg('init') as unknown as Record<string, unknown>) };
    for (const k of ['tools', 'skills', 'mcp_servers', 'plugins', 'slash_commands', 'terminal_slash_commands']) delete bare[k];
    const [ev] = normalize(bare as unknown as SDKMessage, ctx);
    expect(ev?.payload).toMatchObject({ tools: [], skills: [], mcp_servers: [], plugins: [], slash_commands: [] });
  });

  it("maps a local slash command's output (system/local_command_output) to a completed message", () => {
    const out = { type: 'system', subtype: 'local_command_output', content: 'Compacted 12k tokens.', uuid: 'u-9', session_id: 's' };
    expect(normalize(out as unknown as SDKMessage, ctx)).toEqual([
      { type: 'message.completed', turn_id: 'trn_1', payload: { text: 'Compacted 12k tokens.', uuid: 'u-9' } },
    ]);
  });

  it('ignores a later init once the worker is initialized', () => {
    expect(normalize(msg('init'), { ...ctx, initialized: true })).toEqual([]);
  });

  it('maps a text delta to one message.delta', () => {
    expect(normalize(msg('text_delta'), ctx)).toEqual([{ type: 'message.delta', turn_id: 'trn_1', payload: { text: 'Hello' } }]);
  });

  it('ignores non-text stream deltas', () => {
    expect(normalize(msg('input_json_delta'), ctx)).toEqual([]);
  });

  it('maps an assistant message with text and tool_use to message.completed then tool.started', () => {
    const events = normalize(msg('assistant_text_tool'), ctx);
    expect(events.map((e) => e.type)).toEqual(['message.completed', 'tool.started']);
    expect(events[0]).toEqual({
      type: 'message.completed',
      turn_id: 'trn_1',
      payload: { text: 'Let me read your notes.', uuid: '00000000-0000-4000-8000-000000000004' },
    });
    expect(events[1]).toEqual({
      type: 'tool.started',
      turn_id: 'trn_1',
      payload: { tool_name: 'Read', tool_use_id: 'toolu_01', input: { file_path: '/work/librarian/notes.md' } },
    });
  });

  it('emits no empty message.completed for a tool-only assistant message', () => {
    const events = normalize(msg('assistant_tool_only'), ctx);
    expect(events.map((e) => e.type)).toEqual(['tool.started']);
    expect(events[0]?.payload['tool_name']).toBe('Bash');
  });

  it('maps a user tool_result to tool.completed', () => {
    expect(normalize(msg('user_tool_result'), ctx)).toEqual([
      { type: 'tool.completed', turn_id: 'trn_1', payload: { tool_use_id: 'toolu_01', is_error: false, summary: '# Notes\n- buy milk' } },
    ]);
    expect(normalize(msg('user_tool_error'), ctx)).toEqual([
      { type: 'tool.completed', turn_id: 'trn_1', payload: { tool_use_id: 'toolu_02', is_error: true, summary: 'Permission denied' } },
    ]);
  });

  it('truncates the tool.completed summary to 200 characters', () => {
    const long = structuredClone(msg('user_tool_error')) as unknown as { message: { content: Array<{ content: string }> } };
    const block = long.message.content[0];
    if (block === undefined) throw new Error('fixture');
    block.content = 'x'.repeat(500);
    const [ev] = normalize(long as unknown as SDKMessage, ctx);
    expect(ev?.payload['summary']).toBe('x'.repeat(200));
  });

  it('maps tool_progress and auth_status', () => {
    expect(normalize(msg('tool_progress'), ctx)).toEqual([
      { type: 'progress.updated', turn_id: 'trn_1', payload: { tool_use_id: 'toolu_02', tool_name: 'Bash', elapsed_time_seconds: 3 } },
    ]);
    expect(normalize(msg('auth_status'), ctx)).toEqual([
      { type: 'auth.status', turn_id: 'trn_1', payload: { is_authenticating: true, output: ['Opening browser to sign in...'] } },
    ]);
  });

  it('returns nothing for result and unhandled messages', () => {
    expect(normalize(msg('result_success'), ctx)).toEqual([]);
    expect(normalize(msg('status'), ctx)).toEqual([]);
  });
});

describe('outcomeFromResult', () => {
  const result = (name: string): SDKResultMessage => msg(name) as SDKResultMessage;

  it('maps success', () => {
    expect(outcomeFromResult(result('result_success'), 'trn_1', false)).toEqual({
      turn_id: 'trn_1',
      status: 'success',
      runtime_session_id: '6f1c2a8e-0d3b-4e5f-9a7b-1c2d3e4f5a6b',
      usage: { input_tokens: 11, output_tokens: 21, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      cost_usd: 0.0123,
      error: null,
    });
  });

  it('maps error_max_turns to error, using the subtype when errors is empty', () => {
    const o = outcomeFromResult(result('result_error_max_turns'), 'trn_2', false);
    expect(o.status).toBe('error');
    expect(o.error).toBe('error_max_turns');
    expect(o.cost_usd).toBe(0.5);
  });

  it('joins errors', () => {
    expect(outcomeFromResult(result('result_error_during_execution'), 'trn_3', false).error).toBe('API overloaded; retry budget exhausted');
  });

  it('maps a success result flagged is_error to error with the result text', () => {
    const o = outcomeFromResult(result('result_success_api_error'), 'trn_4', false);
    expect(o).toMatchObject({ turn_id: 'trn_4', status: 'error', error: 'API Error: 529 overloaded', cost_usd: 0.0123 });
    expect(outcomeFromResult(result('result_success_api_error_empty'), 'trn_4', false)).toMatchObject({ status: 'error', error: 'api error' });
    expect(outcomeFromResult(result('result_success_api_error'), 'trn_4', true)).toMatchObject({ status: 'interrupted', error: null });
  });

  it('reports interrupted whenever the turn was interrupted, regardless of subtype', () => {
    expect(outcomeFromResult(result('result_success'), 'trn_1', true).status).toBe('interrupted');
    const o = outcomeFromResult(result('result_error_during_execution'), 'trn_1', true);
    expect(o.status).toBe('interrupted');
    expect(o.error).toBeNull();
  });
});
