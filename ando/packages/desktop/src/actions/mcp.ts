import type { McpRecord } from '@ando/protocol';
import { parse } from 'yaml';
import type { FormValues } from '../forms/spec.js';
import { baseName, connected, invalid, splitArgs, str } from './common.js';
import type { Action, ActionContext } from './registry.js';

/** The selected MCP server on the MCP tab, while connected. */
const serverOf = (ctx: ActionContext): McpRecord | undefined =>
  ctx.tab === 'mcp' && connected(ctx) ? ctx.snapshot.mcp.find((m) => m.name === ctx.selected) : undefined;
const hasServer = (ctx: ActionContext): boolean => serverOf(ctx) !== undefined;
const onMcpTab = (ctx: ActionContext): boolean => ctx.tab === 'mcp' && connected(ctx);

const stdio = (v: FormValues): boolean => v['type'] !== 'http';
const http = (v: FormValues): boolean => v['type'] === 'http';

/** A kv field's map as `{ NAME: { from_env: VAR } }`; an empty value reads the variable of the same name. */
function fromEnv(v: unknown): Record<string, { from_env: string }> {
  const out: Record<string, { from_env: string }> = {};
  if (v === null || typeof v !== 'object') return out;
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    const name = k.trim();
    if (name !== '') out[name] = { from_env: str(raw).trim() || name };
  }
  return out;
}

const FROM_ENV_HELP = "Each value names a variable in the supervisor's environment (from_env); empty means the same name. Values are never stored.";

async function add(ctx: ActionContext, name: string, definition: unknown, replace: boolean): Promise<void> {
  await ctx.model.request('mcp.add', { name, definition, replace });
  ctx.ui.toast('ok', `added MCP server ${name}`);
}

export const MCP_ACTIONS: readonly Action[] = [
  {
    id: 'mcp.open',
    label: 'Open',
    group: 'mcp',
    key: 'Enter',
    section: 1,
    applies: hasServer,
    run: async (ctx) => {
      const m = serverOf(ctx);
      if (m !== undefined) ctx.ui.goTo('mcp', m.name);
    },
  },
  {
    id: 'mcp.add',
    label: 'Add MCP server',
    group: 'mcp',
    key: 'Mod+N',
    strip: 0,
    applies: onMcpTab,
    form: {
      title: 'Add MCP server',
      submit: 'Add server',
      fields: [
        { kind: 'text', key: 'name', label: 'Name', required: true },
        {
          kind: 'select',
          key: 'type',
          label: 'Type',
          options: [
            { value: 'stdio', label: 'stdio (a command)' },
            { value: 'http', label: 'http (a URL)' },
          ],
          initial: 'stdio',
        },
        { kind: 'text', key: 'command', label: 'Command', required: true, mono: true, when: stdio },
        { kind: 'text', key: 'args', label: 'Arguments', mono: true, placeholder: 'space-separated; quote one with spaces', when: stdio },
        { kind: 'kv', key: 'env', label: 'Environment', help: FROM_ENV_HELP, when: stdio },
        { kind: 'text', key: 'url', label: 'URL', required: true, mono: true, when: http },
        { kind: 'kv', key: 'headers', label: 'Headers', help: FROM_ENV_HELP, when: http },
        { kind: 'toggle', key: 'replace', label: 'Replace a server of the same name', initial: false },
      ],
    },
    run: async (ctx, values = {}) => {
      const name = str(values['name']).trim();
      if (name === '') throw invalid('name is required');
      const definition = http(values)
        ? { schema_version: 1, type: 'http', url: str(values['url']).trim(), headers: fromEnv(values['headers']) }
        : {
            schema_version: 1,
            type: 'stdio',
            command: str(values['command']).trim(),
            args: splitArgs(str(values['args'])),
            env: fromEnv(values['env']),
          };
      await add(ctx, name, definition, values['replace'] === true);
    },
  },
  {
    id: 'mcp.addFile',
    label: 'Add from file…',
    group: 'mcp',
    applies: onMcpTab,
    form: {
      title: 'Add MCP server from a file',
      submit: 'Add server',
      fields: [
        { kind: 'path', key: 'file', label: 'Definition file', pick: 'file', hint: 'YAML or JSON, as for ando mcp add --from.' },
        { kind: 'text', key: 'name', label: 'Name', placeholder: (v) => baseName(str(v['file'])) || 'the file name' },
        { kind: 'toggle', key: 'replace', label: 'Replace a server of the same name', initial: false },
      ],
    },
    // The supervisor validates the definition; only the file's syntax is checked here.
    run: async (ctx, values = {}) => {
      const file = str(values['file']).trim() || ((await ctx.ui.native.pickFile({ title: 'MCP definition', filters: [{ name: 'YAML or JSON', extensions: ['yaml', 'yml', 'json'] }] })) ?? '');
      if (file === '') throw invalid('choose a definition file');
      const name = str(values['name']).trim() || baseName(file);
      let definition: unknown;
      try {
        definition = parse(await ctx.ui.native.readTextFile(file));
      } catch (err) {
        throw invalid(`${baseName(file)}: ${err instanceof Error ? err.message : String(err)}`);
      }
      await add(ctx, name, definition, values['replace'] === true);
    },
  },
  {
    id: 'mcp.remove',
    label: 'Remove MCP server…',
    group: 'mcp',
    danger: true,
    strip: 1,
    section: 2,
    applies: hasServer,
    confirm: (ctx) => `Remove MCP server ${serverOf(ctx)?.name ?? ''}?`,
    run: async (ctx) => {
      const m = serverOf(ctx);
      if (m !== undefined) await ctx.model.removeMcp(m.name);
    },
  },
];
