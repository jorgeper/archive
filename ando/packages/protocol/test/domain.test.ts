import { AgentDefinitionSchema, ExecutionStateSchema, McpDefinitionSchema } from '../src/index.js';

const valid = {
  schema_version: 1,
  name: 'researcher',
  description: 'Researches things',
  system_prompt: 'You are a researcher.',
  model: { default: 'claude-sonnet-4-5' },
  skills: ['web-notes'],
  mcp_servers: ['github'],
};

// Spec section 15 example
const spec = {
  schema_version: 1,
  name: 'johnny',
  description: 'iPhone implementation specialist',
  system_prompt:
    'Implement iPhone features using project conventions.\nValidate platform assumptions and report evidence.\n',
  runtime: 'claude-code',
  model: { default: 'claude-sonnet-5-5', fallback: 'error' },
  skills: ['ios-development'],
  mcp_servers: ['project-tools'],
  memory: { access: 'read-write' },
  permissions: { mode: 'ask' },
};

describe('AgentDefinitionSchema', () => {
  it('parses the spec section 15 example', () => {
    const d = AgentDefinitionSchema.parse(spec);
    expect(d.name).toBe('johnny');
    expect(d.model.fallback).toBe('error');
    expect(d.memory.access).toBe('read-write');
    expect(d.permissions.mode).toBe('ask');
    expect(d.permissions.disallowed_tools).toEqual([]);
    expect(d.skills).toEqual(['ios-development']);
    expect(d.mcp_servers).toEqual(['project-tools']);
  });
  it('parses the example and fills defaults', () => {
    const d = AgentDefinitionSchema.parse(valid);
    expect(d.memory.access).toBe('read-write');
    expect(d.permissions.mode).toBe('ask');
    expect(d.model.fallback).toBe('error');
    expect(d.runtime).toBe('claude-code');
    expect(d.inherit_user_settings).toBe(false);
    expect(d.workspace.allow_shared).toBe(false);
  });
  it('defaults permissions.disallowed_tools to []', () => {
    expect(AgentDefinitionSchema.parse(valid).permissions.disallowed_tools).toEqual([]);
    const d = AgentDefinitionSchema.parse({ ...valid, permissions: { mode: 'plan', disallowed_tools: ['Bash'] } });
    expect(d.permissions.disallowed_tools).toEqual(['Bash']);
  });
  it('rejects invalid input', () => {
    expect(() => AgentDefinitionSchema.parse({ ...valid, unknown_key: 1 })).toThrow();
    expect(() => AgentDefinitionSchema.parse({ ...valid, name: 'Bad/Name' })).toThrow();
    expect(() => AgentDefinitionSchema.parse({ ...valid, name: '..' })).toThrow();
    expect(() => AgentDefinitionSchema.parse({ ...valid, schema_version: 2 })).toThrow();
    expect(() => AgentDefinitionSchema.parse({ ...valid, system_prompt: undefined })).toThrow();
  });
});

describe('McpDefinitionSchema', () => {
  it('accepts stdio with from_env refs', () => {
    const m = McpDefinitionSchema.parse({ schema_version: 1, type: 'stdio', command: 'npx', env: { TOKEN: { from_env: 'MY_TOKEN' } } });
    expect(m.type).toBe('stdio');
  });
  it('rejects literal env values', () => {
    expect(() => McpDefinitionSchema.parse({ schema_version: 1, type: 'stdio', command: 'npx', env: { TOKEN: 'literal' } })).toThrow();
  });
  it('accepts http', () => {
    expect(McpDefinitionSchema.parse({ schema_version: 1, type: 'http', url: 'https://example.com/mcp' }).type).toBe('http');
  });
});

describe('ExecutionStateSchema', () => {
  it('has the eight states', () => {
    expect(ExecutionStateSchema.options).toEqual(['created', 'idle', 'running', 'waiting_for_input', 'stopped', 'interrupted', 'failed', 'recovery_required']);
  });
});
