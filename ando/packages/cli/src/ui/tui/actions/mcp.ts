import { connected, str } from './common.js';
import type { FormValues } from '../form/spec.js';
import type { Action, ActionContext } from './registry.js';

/** The selected MCP server's name on the MCP tab, while connected. */
const server = (ctx: ActionContext): string | undefined =>
  ctx.tab === 'mcp' && connected(ctx) ? ctx.snapshot.mcp.find((m) => m.name === ctx.selected)?.name : undefined;

const stdio = (v: FormValues): boolean => v['type'] !== 'http';
const http = (v: FormValues): boolean => v['type'] === 'http';

export const MCP_ACTIONS: readonly Action[] = [
  // First in the menu: the detail pane takes the keyboard.
  { id: 'mcp.open', label: 'Open', group: 'mcp', applies: (ctx) => server(ctx) !== undefined, run: async (ctx) => ctx.ui.focusDetail() },
  {
    id: 'mcp.add',
    label: 'Add MCP server',
    group: 'mcp',
    accelerator: 'A',
    bar: 1,
    applies: (ctx) => ctx.tab === 'mcp' && connected(ctx),
    form: {
      title: 'Add MCP server',
      submit: 'Add server',
      fields: [
        { key: 'name', label: 'name', kind: 'text', required: true },
        {
          key: 'type',
          label: 'type',
          kind: 'select',
          options: [
            { value: 'stdio', label: 'stdio' },
            { value: 'http', label: 'http' },
          ],
          initial: 'stdio',
        },
        { key: 'command', label: 'command', kind: 'text', required: true, when: stdio },
        { key: 'args', label: 'args', kind: 'text', placeholder: 'space-separated', when: stdio },
        { key: 'url', label: 'url', kind: 'text', required: true, when: http },
        { key: 'env', label: 'env', kind: 'kv', when: stdio },
        { key: 'headers', label: 'headers', kind: 'kv', when: http },
        { key: 'replace', label: 'replace', kind: 'confirm', initial: false },
      ],
    },
    run: async (ctx, values = {}) => {
      const name = str(values['name']).trim();
      const definition =
        values['type'] === 'http'
          ? { schema_version: 1, type: 'http', url: str(values['url']).trim(), headers: values['headers'] ?? {} }
          : {
              schema_version: 1,
              type: 'stdio',
              command: str(values['command']).trim(),
              args: str(values['args']).split(/\s+/).filter((a) => a !== ''),
              env: values['env'] ?? {},
            };
      await ctx.model.request('mcp.add', { name, definition, replace: values['replace'] === true });
      ctx.ui.toast('ok', `added MCP server ${name}`);
    },
  },
  {
    id: 'mcp.remove',
    label: 'Remove MCP server',
    group: 'mcp',
    accelerator: 'D',
    danger: true,
    bar: 2,
    applies: (ctx) => server(ctx) !== undefined,
    confirm: (ctx) => `Remove MCP server ${server(ctx) ?? ''}?`,
    run: async (ctx) => {
      const name = server(ctx);
      if (name !== undefined) await ctx.model.removeMcp(name);
    },
  },
];
