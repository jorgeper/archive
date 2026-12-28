import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import type { SessionSnapshot } from '@ando/protocol';

export type McpEnvResolution = {
  mcpServers: Record<string, McpServerConfig>;
  missing: Array<{ server: string; var: string }>;
};

/**
 * Turns snapshot MCP definitions into SDK server configs, substituting each `from_env`
 * reference with its value from `env`. A server with any unset or empty var is omitted
 * entirely, and every missing var is reported. Env var names never appear as values.
 */
export function resolveMcpEnv(servers: SessionSnapshot['mcp_servers'], env: NodeJS.ProcessEnv): McpEnvResolution {
  const mcpServers: Record<string, McpServerConfig> = {};
  const missing: McpEnvResolution['missing'] = [];
  for (const { name, definition } of servers) {
    const refs = definition.type === 'stdio' ? definition.env : definition.headers;
    const values: Record<string, string> = {};
    let complete = true;
    for (const [key, { from_env }] of Object.entries(refs)) {
      const value = env[from_env];
      if (value === undefined || value === '') {
        missing.push({ server: name, var: from_env });
        complete = false;
      } else {
        values[key] = value;
      }
    }
    if (!complete) continue;
    mcpServers[name] =
      definition.type === 'stdio'
        ? { type: 'stdio', command: definition.command, args: definition.args, env: values }
        : { type: 'http', url: definition.url, headers: values };
  }
  return { mcpServers, missing };
}
