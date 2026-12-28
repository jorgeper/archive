import { readFileSync } from 'node:fs';
import { type AgentRecord, AndoError } from '@ando/protocol';
import { stringify } from 'yaml';
import { parseDefinitionText } from '../../../util/definition-file.js';
import { launcherSpec, runLauncher } from '../launcher.js';
import { connected, invalid, str } from './common.js';
import type { Action, ActionContext } from './registry.js';
import { SESSION_ACTIONS } from './sessions.js';

/** The selected agent on the Agents tab, while connected. */
const agent = (ctx: ActionContext): AgentRecord | undefined =>
  ctx.tab === 'agents' && connected(ctx) ? ctx.snapshot.agents.find((a) => a.id === ctx.selected) : undefined;
const hasAgent = (ctx: ActionContext): boolean => agent(ctx) !== undefined;

/** "New session with this agent" is `sessions.new` started from the Agents tab: its form (this agent picked) and run. */
const sessionsNew = SESSION_ACTIONS.find((a) => a.id === 'sessions.new') as Action;
/** The selected agent's name, for a form's `run` (the agent the form was opened on). */
const agentName = (ctx: ActionContext): string => agent(ctx)?.definition.name ?? '';

type SearchHit = { key: string; line: number; text: string };

/** `e` on an agent: its definition in `$EDITOR`; the supervisor validates what comes back. */
async function editAgent(ctx: ActionContext): Promise<void> {
  const rec = agent(ctx);
  if (rec === undefined) return;
  const edited = await ctx.ui.editText(stringify(rec.definition));
  if (edited.kind === 'error') return ctx.ui.toast('err', edited.message);
  if (edited.kind === 'unchanged') return ctx.ui.toast('ok', 'no changes');
  let definition: Record<string, unknown>;
  try {
    definition = parseDefinitionText(edited.text, `${rec.definition.name}.yaml`);
  } catch (err) {
    return ctx.ui.toast('err', err instanceof AndoError ? `${err.code}: ${err.message}` : String(err));
  }
  await ctx.model.updateAgent(rec.definition.name, definition);
}

export const AGENT_ACTIONS: readonly Action[] = [
  // First in the menu: the detail (the memory list) takes the keyboard.
  { id: 'agents.open', label: 'Open', group: 'agent', applies: hasAgent, run: async (ctx) => ctx.ui.focusDetail() },
  // The launcher (§4.11): one action, also on the Sessions tab (its menu, `N`); 5th in the Sessions bar, first in Agents'.
  {
    id: 'agents.new',
    label: 'New agent',
    group: 'agent',
    alsoOn: ['sessions'],
    accelerator: 'N',
    bar: (ctx) => (ctx.tab === 'sessions' ? 5 : ctx.tab === 'agents' ? 1 : undefined),
    applies: (ctx) => connected(ctx) && (ctx.tab === 'sessions' || ctx.tab === 'agents'),
    form: launcherSpec,
    run: (ctx, values = {}) => runLauncher(ctx, values),
  },
  {
    id: 'agents.newSession',
    label: 'New session with this agent',
    group: 'agent',
    accelerator: 'n',
    bar: 2,
    applies: hasAgent,
    form: (ctx) => {
      const form = sessionsNew.form;
      if (form === undefined) throw new Error('sessions.new has no form');
      return typeof form === 'function' ? form(ctx) : form;
    },
    run: (ctx, values) => sessionsNew.run(ctx, values),
  },
  { id: 'agents.edit', label: 'Edit in $EDITOR', group: 'agent', accelerator: 'e', bar: 3, applies: hasAgent, run: editAgent },
  {
    id: 'agents.clone',
    label: 'Clone',
    group: 'agent',
    accelerator: 'C',
    bar: 4,
    applies: hasAgent,
    form: (ctx) => ({ title: `Clone ${agentName(ctx)}`, submit: 'Clone', fields: [{ key: 'name', label: 'name', kind: 'text', required: true }] }),
    run: async (ctx, values = {}) => {
      const ref = agentName(ctx);
      const name = str(values['name']).trim();
      await ctx.model.request('agent.clone', { ref, new_name: name });
      ctx.ui.toast('ok', `cloned ${ref} as ${name}`);
    },
  },
  {
    id: 'agents.delete',
    label: 'Delete agent',
    group: 'agent',
    accelerator: 'D',
    danger: true,
    bar: 5,
    applies: hasAgent,
    confirm: (ctx) => `Delete agent ${agent(ctx)?.definition.name ?? ''}?`,
    run: async (ctx) => {
      const rec = agent(ctx);
      if (rec !== undefined) await ctx.model.deleteAgent(rec.definition.name);
    },
  },
  // Menu-only: Enter in the detail's memory list reads the highlighted key; from the menu, focus that list.
  { id: 'agents.memoryRead', label: 'Read memory key', group: 'agent', applies: hasAgent, run: async (ctx) => ctx.ui.focusDetail() },
  {
    id: 'agents.memoryWrite',
    label: 'Write memory',
    group: 'agent',
    accelerator: 'w',
    applies: hasAgent,
    form: (ctx) => ({
      title: `Write memory · ${agentName(ctx)}`,
      submit: 'Write',
      fields: [
        { key: 'key', label: 'key', kind: 'text', required: true },
        { key: 'content', label: 'content', kind: 'text', multiline: true },
        { key: 'file', label: 'file', kind: 'path', mustExist: true, placeholder: 'or read the content from a file' },
      ],
    }),
    // A file wins over typed content. It is read here: `memory.write` takes the content, not a path.
    run: async (ctx, values = {}) => {
      const key = str(values['key']).trim();
      const file = str(values['file']);
      const content = file !== '' ? readFileSync(file, 'utf8') : str(values['content']);
      if (file === '' && content === '') throw invalid('content or file is required');
      await ctx.model.request('memory.write', { agent: agentName(ctx), key, content });
      ctx.ui.toast('ok', `memory ${key} written`);
    },
  },
  {
    id: 'agents.memorySearch',
    label: 'Search memory',
    group: 'agent',
    accelerator: 'm',
    applies: hasAgent,
    form: (ctx) => ({
      title: `Search memory · ${agentName(ctx)}`,
      submit: 'Search',
      fields: [
        { key: 'query', label: 'query', kind: 'text', required: true },
        { key: 'limit', label: 'limit', kind: 'text', initial: '10' },
      ],
    }),
    run: async (ctx, values = {}) => {
      const raw = str(values['limit']).trim();
      const limit = raw === '' ? undefined : Number(raw);
      if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) throw invalid(`limit must be a positive integer, got ${raw}`);
      const hits = await ctx.model.request<SearchHit[]>('memory.search', {
        agent: agentName(ctx),
        query: str(values['query']),
        ...(limit === undefined ? {} : { limit }),
      });
      ctx.ui.showResult(hits.length === 0 ? ['no matches'] : hits.map((h) => `${h.key}:${h.line} · ${h.text}`));
    },
  },
];
