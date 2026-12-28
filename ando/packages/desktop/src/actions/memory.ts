import type { AgentRecord } from '@ando/protocol';
import type { FormSpec, FormValues } from '../forms/spec.js';
import { connected, invalid, str } from './common.js';
import type { Action, ActionContext, MemoryHit } from './registry.js';

/** The Memory tab's chosen agent (its agent selector puts the id in `selected`), while connected. */
const memoryAgent = (ctx: ActionContext): AgentRecord | undefined =>
  connected(ctx) && ctx.tab === 'memory' ? ctx.snapshot.agents.find((a) => a.id === ctx.selected) : undefined;
const hasAgent = (ctx: ActionContext): boolean => memoryAgent(ctx) !== undefined;

/** The loaded entries' keys for `agentId` (empty until `loadMemory` ran for it). */
const keysOf = (ctx: ActionContext, agentId: string): string[] =>
  ctx.snapshot.memory?.agentId === agentId ? ctx.snapshot.memory.entries.map((e) => e.key) : [];

/** The read form's key: a select over the loaded keys that also takes a typed one. */
export function memoryReadForm(ctx: ActionContext, agent: AgentRecord): FormSpec {
  const key = ctx.ui.memoryKey();
  return {
    title: `Read memory · ${agent.definition.name}`,
    submit: 'Read',
    fields: [{ kind: 'select', key: 'key', label: 'Key', allowCustom: true, options: keysOf(ctx, agent.id).map((k) => ({ value: k, label: k })), ...(key === null ? {} : { initial: key }) }],
  };
}

/** The write form; `file` adds a file path whose text wins over typed content. */
export function memoryWriteForm(ctx: ActionContext, agent: AgentRecord, opts: { file: boolean }): FormSpec {
  return {
    title: `Write memory · ${agent.definition.name}`,
    submit: 'Write',
    fields: [
      { kind: 'text', key: 'key', label: 'Key', required: true, placeholder: 'style/notes' },
      { kind: 'text', key: 'content', label: 'Content', multiline: true, mono: true, required: !opts.file },
      ...(opts.file ? [{ kind: 'path' as const, key: 'file', label: 'Or from a file', pick: 'file' as const, hint: 'Its text replaces the content above.' }] : []),
    ],
  };
}

export function memorySearchForm(agent: AgentRecord): FormSpec {
  return {
    title: `Search memory · ${agent.definition.name}`,
    submit: 'Search',
    fields: [
      { kind: 'text', key: 'query', label: 'Query', required: true },
      { kind: 'number', key: 'limit', label: 'Limit', min: 1, initial: 10 },
    ],
  };
}

/** Reads `key` and hands the entry to the tab showing memory (an error is the model's toast). */
export async function readEntry(ctx: ActionContext, agentId: string, key: string): Promise<void> {
  if (key === '') throw invalid('key is required');
  const res = await ctx.model.readMemory(agentId, key);
  if (res !== null) ctx.ui.showMemoryEntry(agentId, res.entry, res.content);
}

/** `memory.write`; an existing key carries its loaded revision as `expected_revision` (a stale one is refused). */
export async function writeEntry(ctx: ActionContext, agentId: string, values: FormValues = {}): Promise<void> {
  const key = str(values['key']).trim();
  const file = str(values['file']).trim();
  if (key === '') throw invalid('key is required');
  const content = file === '' ? str(values['content']) : await ctx.ui.native.readTextFile(file);
  if (content === '') throw invalid('content is required');
  const existing = ctx.snapshot.memory?.agentId === agentId ? ctx.snapshot.memory.entries.find((e) => e.key === key) : undefined;
  await ctx.model.request('memory.write', { agent: agentId, key, content, ...(existing === undefined ? {} : { expected_revision: existing.revision }) });
  ctx.ui.toast('ok', `wrote ${key}`);
}

/** `memory.search`; the hits replace the memory list until the search is cleared. */
export async function searchEntries(ctx: ActionContext, agentId: string, values: FormValues = {}): Promise<void> {
  const query = str(values['query']);
  if (query.trim() === '') throw invalid('query is required');
  const raw = values['limit'];
  const limit = raw === undefined || raw === '' || raw === null ? undefined : Number(raw);
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) throw invalid(`limit must be a positive integer, got ${String(raw)}`);
  const hits = await ctx.model.request<MemoryHit[]>('memory.search', { agent: agentId, query, ...(limit === undefined ? {} : { limit }) });
  ctx.ui.showMemoryHits(agentId, query, hits);
}

/** Runs `f` with the Memory tab's agent (a no-op without one). */
const withAgent =
  (f: (ctx: ActionContext, agent: AgentRecord, values?: FormValues) => Promise<void>) =>
  async (ctx: ActionContext, values?: FormValues): Promise<void> => {
    const agent = memoryAgent(ctx);
    if (agent !== undefined) await f(ctx, agent, values);
  };

/** A form built for the Memory tab's agent; only opened while one is chosen (`applies`). */
const formFor =
  (f: (ctx: ActionContext, agent: AgentRecord) => FormSpec) =>
  (ctx: ActionContext): FormSpec => {
    const agent = memoryAgent(ctx);
    if (agent === undefined) throw new Error('no agent chosen on the Memory tab');
    return f(ctx, agent);
  };

export const MEMORY_ACTIONS: readonly Action[] = [
  {
    id: 'memory.read',
    label: 'Read',
    group: 'memory',
    key: 'Enter',
    strip: 0,
    section: 1,
    // On an entry row: the tab reports the highlighted key.
    applies: (ctx) => hasAgent(ctx) && ctx.ui.memoryKey() !== null,
    run: withAgent((ctx, agent) => readEntry(ctx, agent.id, ctx.ui.memoryKey() ?? '')),
  },
  {
    id: 'memory.write',
    label: 'Write entry',
    group: 'memory',
    key: 'Mod+N',
    strip: 1,
    section: 2,
    applies: hasAgent,
    form: formFor((ctx, agent) => memoryWriteForm(ctx, agent, { file: false })),
    run: withAgent((ctx, agent, values) => writeEntry(ctx, agent.id, values)),
  },
  {
    id: 'memory.search',
    label: 'Search memory',
    group: 'memory',
    key: 'Mod+F',
    strip: 2,
    section: 2,
    applies: hasAgent,
    form: formFor((_ctx, agent) => memorySearchForm(agent)),
    run: withAgent((ctx, agent, values) => searchEntries(ctx, agent.id, values)),
  },
];
