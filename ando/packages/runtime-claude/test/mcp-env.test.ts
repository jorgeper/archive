import { McpDefinitionSchema } from '@ando/protocol';
import { resolveMcpEnv } from '../src/index.js';

const stdio = (env: Record<string, { from_env: string }>) => ({
  name: 'project-tools',
  definition: McpDefinitionSchema.parse({ schema_version: 1, type: 'stdio', command: 'node', args: ['server.js'], env }),
});
const http = {
  name: 'web-api',
  definition: McpDefinitionSchema.parse({
    schema_version: 1,
    type: 'http',
    url: 'https://mcp.example.test/v1',
    headers: { Authorization: { from_env: 'WEB_API_AUTH' } },
  }),
};

describe('resolveMcpEnv', () => {
  it('resolves stdio env vars from the process env', () => {
    const { mcpServers, missing } = resolveMcpEnv([stdio({ TOK: { from_env: 'TOK' } })], { TOK: 'secret-value-123' });
    expect(missing).toEqual([]);
    expect(mcpServers['project-tools']).toEqual({ type: 'stdio', command: 'node', args: ['server.js'], env: { TOK: 'secret-value-123' } });
  });

  it('maps a config key to a differently named env var', () => {
    const { mcpServers } = resolveMcpEnv([stdio({ API_KEY: { from_env: 'MY_TOOLS_KEY' } })], { MY_TOOLS_KEY: 'secret-value-123' });
    expect(mcpServers['project-tools']).toMatchObject({ env: { API_KEY: 'secret-value-123' } });
  });

  it('omits a server whose env var is unset or empty and reports each missing var', () => {
    const { mcpServers, missing } = resolveMcpEnv([stdio({ A: { from_env: 'TOK' }, B: { from_env: 'OTHER' } })], { OTHER: '' });
    expect(mcpServers).toEqual({});
    expect(missing).toEqual([
      { server: 'project-tools', var: 'TOK' },
      { server: 'project-tools', var: 'OTHER' },
    ]);
  });

  it('resolves http headers', () => {
    const { mcpServers, missing } = resolveMcpEnv([http], { WEB_API_AUTH: 'Bearer secret-value-123' });
    expect(missing).toEqual([]);
    expect(mcpServers['web-api']).toEqual({ type: 'http', url: 'https://mcp.example.test/v1', headers: { Authorization: 'Bearer secret-value-123' } });
  });

  it('keeps resolvable servers when another is skipped', () => {
    const { mcpServers, missing } = resolveMcpEnv([stdio({ TOK: { from_env: 'TOK' } }), http], { WEB_API_AUTH: 'x' });
    expect(Object.keys(mcpServers)).toEqual(['web-api']);
    expect(missing).toEqual([{ server: 'project-tools', var: 'TOK' }]);
  });
});
