import type { AgentRecord, McpShowResult } from '@ando/protocol';
import { keyValues, list } from '../format.js';
import { makeTheme } from '../theme.js';
import { DetailLines } from './DetailLines.js';

export type McpDetailProps = { mcp: McpShowResult; agents: AgentRecord[]; color: boolean };

/** The MCP tab detail: `mcp.show` (env presence in the supervisor's environment, never values) and referencing agents. */
export function McpDetail({ mcp, agents, color }: McpDetailProps) {
  const t = makeTheme(color);
  const d = mcp.definition;
  const refs = agents.filter((a) => a.definition.mcp_servers.includes(mcp.name)).map((a) => a.definition.name);
  const vars = Object.keys(mcp.env_present);
  const pairs: Array<[string, string]> = [
    ['name', mcp.name],
    ['type', d.type],
    d.type === 'stdio' ? ['command', [d.command, ...d.args].join(' ')] : ['url', d.url],
    ['agents', list(refs, t.dim('none'))],
    ['env', vars.length === 0 ? t.dim('none') : ''],
  ];
  const env = vars.map((v) => `  ${mcp.env_present[v] === true ? t.ok('✓') : t.err('✗')} ${v}`);
  return <DetailLines lines={[...keyValues(t, pairs).split('\n'), ...env]} />;
}
