import type { AgentDefinition } from '@ando/protocol';
import { invalid, str } from './actions/common.js';
import type { ActionContext } from './actions/registry.js';
import type { Field, FormSpec, FormValues } from './form/spec.js';

/**
 * The agent launcher (§4.11): one form that creates an agent equipped for a task (copied from an existing agent or
 * blank, with its model, skills, MCP servers, memory and workspace) and, with `Create and start`, starts its first
 * session on that task.
 */

/** The runtime a blank agent gets; a copy keeps its source's. */
export const DEFAULT_RUNTIME: AgentDefinition['runtime'] = 'claude-code';
/**
 * The model select's choices per runtime: the runtime in play is the default for `blank` and the copied agent's for
 * `copy X` (whose own model is added when its runtime's list lacks it). Not the harness's list (`server.status` has
 * none).
 */
export const MODELS_BY_RUNTIME: Record<string, string[]> = { 'claude-code': ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] };
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const DEFAULT_MEMORY = 'read-write';
/** The secondary button's value (`values.__button`). */
export const CREATE_ONLY = 'create';
/** The fields that describe the agent; locked once it exists (a retry only starts the session). */
const AGENT_FIELDS = new Set(['name', 'start_from', 'model', 'skills', 'mcp', 'memory']);
const COPY = 'copy ';
const MAX_NAME = 24;

/** Words a name is better without. */
const STOP_WORDS = new Set(
  'a an the and or but for to of in on at by with from into onto about as is are be it its this that these those my our your their me us please some all any'.split(' '),
);

/**
 * A name for an agent doing `task`: the first three significant words, lower-case and hyphenated, at most 24
 * characters (whole words; a single longer word is cut), with `-2`, `-3`… when `taken` has it. `''` for no words.
 */
export function suggestName(task: string, taken: string[]): string {
  const words = task
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '');
  const significant = words.filter((w) => !STOP_WORDS.has(w));
  const picked = (significant.length > 0 ? significant : words).slice(0, 3);
  let base = (picked[0] ?? '').slice(0, MAX_NAME);
  for (const w of picked.slice(1)) {
    if (base.length + 1 + w.length > MAX_NAME) break;
    base = `${base}-${w}`;
  }
  if (base === '') return '';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const name = `${base.slice(0, MAX_NAME - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!used.has(name)) return name;
  }
}

/** The agent `start_from` copies, or null for `blank` (or an agent that is gone). */
function baseOf(ctx: ActionContext, startFrom: unknown): AgentDefinition | null {
  const v = str(startFrom);
  if (!v.startsWith(COPY)) return null;
  const name = v.slice(COPY.length);
  return ctx.snapshot.agents.find((a) => a.definition.name === name)?.definition ?? null;
}

/** What choosing `start_from` writes: the copied agent's settings, or the defaults for `blank`. */
function prefill(base: AgentDefinition | null): FormValues {
  return base === null
    ? { model: DEFAULT_MODEL, skills: [], mcp: [], memory: DEFAULT_MEMORY, workspace: '' }
    : {
        model: base.model.default,
        skills: [...base.skills],
        mcp: [...base.mcp_servers],
        memory: base.memory.access,
        workspace: base.workspace.default ?? '',
      };
}

/** The model choices for `base` (null: blank): its runtime's models, plus its own model when that list lacks it. */
function modelsFor(base: AgentDefinition | null): string[] {
  const models = MODELS_BY_RUNTIME[base?.runtime ?? DEFAULT_RUNTIME] ?? [];
  return base === null || models.includes(base.model.default) ? [...models] : [...models, base.model.default];
}

/** The launcher's form (fields in §4.11 order). */
export function launcherSpec(ctx: ActionContext): FormSpec {
  const agents = ctx.snapshot.agents.map((a) => a.definition);
  const taken = agents.map((a) => a.name);
  const asOptions = (models: string[]) => models.map((m) => ({ value: m, label: m }));
  const fields: Field[] = [
    { key: 'task', label: 'task', kind: 'text', multiline: true, required: true },
    { key: 'name', label: 'name', kind: 'text', required: true, placeholder: 'suggested from the task' },
    {
      key: 'start_from',
      label: 'from',
      kind: 'select',
      options: [{ value: 'blank', label: 'blank' }, ...agents.map((a) => ({ value: `${COPY}${a.name}`, label: `${COPY}${a.name}` }))],
      initial: 'blank',
    },
    {
      key: 'model',
      label: 'model',
      kind: 'select',
      options: asOptions(modelsFor(null)),
      optionsFor: (values) => asOptions(modelsFor(baseOf(ctx, values['start_from']))),
      initial: DEFAULT_MODEL,
    },
    { key: 'skills', label: 'skills', kind: 'multi', options: ctx.snapshot.skills.map((s) => ({ value: s.name, label: s.name, hint: s.description })) },
    { key: 'mcp', label: 'mcp', kind: 'multi', options: ctx.snapshot.mcp.map((m) => ({ value: m.name, label: m.name, hint: m.definition.type })) },
    { key: 'workspace', label: 'workspace', kind: 'path', mustExist: true, placeholder: 'the directory it works in (needed to start)' },
    {
      key: 'memory',
      label: 'memory',
      kind: 'select',
      options: ['off', 'read-only', 'read-write'].map((m) => ({ value: m, label: m })),
      initial: DEFAULT_MEMORY,
    },
  ];
  return {
    title: 'New agent',
    submit: 'Create and start',
    secondary: { label: 'Create only', value: CREATE_ONLY },
    fields,
    derive: (values, changed, touched) => {
      const out: FormValues = {};
      // A name cleared to empty is the suggestion's again.
      const named = touched.has('name') && str(values['name']).trim() !== '';
      if (changed !== 'name' && !named) out['name'] = suggestName(str(values['task']), taken);
      if (changed === 'start_from') Object.assign(out, prefill(baseOf(ctx, values['start_from'])));
      return out;
    },
  };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * The `agent.create` definition for the launcher's resolved `values`: the task is the system prompt of a blank
 * agent; a copy keeps `base`'s runtime, prompt and guard rails (description, permissions, model effort,
 * inherit_user_settings). An empty workspace leaves `workspace.default` out.
 */
export function definitionFrom(values: FormValues, base: AgentDefinition | null): AgentDefinition {
  const workspace = str(values['workspace']);
  const memory = str(values['memory']);
  return {
    schema_version: 1,
    name: str(values['name']).trim(),
    description: base?.description ?? '',
    system_prompt: base === null ? str(values['task']).trim() : base.system_prompt,
    runtime: base?.runtime ?? DEFAULT_RUNTIME,
    model: {
      default: str(values['model']) || DEFAULT_MODEL,
      ...(base?.model.effort === undefined ? {} : { effort: base.model.effort }),
      fallback: 'error',
    },
    skills: strings(values['skills']),
    mcp_servers: strings(values['mcp']),
    memory: { access: memory === 'off' || memory === 'read-only' ? memory : 'read-write' },
    permissions: base === null ? { mode: 'ask', disallowed_tools: [] } : { mode: base.permissions.mode, disallowed_tools: [...base.permissions.disallowed_tools] },
    workspace: { ...(workspace === '' ? {} : { default: workspace }), allow_shared: false },
    inherit_user_settings: base?.inherit_user_settings ?? false,
  };
}

/**
 * `agents.new`'s run: `agent.create`, then (unless `Create only`) the first session. When the session fails after
 * the agent was created, the form stays open titled `agent NAME created · start failed` with the agent's fields
 * locked, and the next submit only retries the session (the created name lives in the form's state).
 */
export async function runLauncher(ctx: ActionContext, values: FormValues): Promise<void> {
  const state = ctx.form?.state ?? {};
  const start = values['__button'] !== CREATE_ONLY;
  const task = str(values['task']).trim();
  const workspace = str(values['workspace']);
  // Refuse before creating anything: a session needs a workspace and a blank agent has no default.
  if (start && workspace === '') throw invalid('a workspace is needed to start a session (or choose Create only)');
  let name = typeof state['created'] === 'string' ? state['created'] : undefined;
  if (name === undefined) {
    const definition = definitionFrom(values, baseOf(ctx, values['start_from']));
    const rec = await ctx.model.request<{ id: string } | undefined>('agent.create', { definition });
    name = definition.name;
    state['created'] = name;
    if (rec?.id !== undefined) ctx.model.select('agents', rec.id);
  }
  if (!start) return ctx.ui.toast('ok', `created agent ${name}`);
  try {
    await ctx.model.createSession({ agent: name, task, workspace });
  } catch (err) {
    const created = name;
    ctx.form?.update((spec) => ({
      ...spec,
      title: `agent ${created} created · start failed`,
      fields: spec.fields.map((f) => (AGENT_FIELDS.has(f.key) ? { ...f, locked: true } : f)),
    }));
    throw err;
  }
  ctx.ui.toast('ok', `created agent ${name} and started its session`);
  // `createSession` selected the new session on the Sessions tab; the detail shows it with the composer focused.
  ctx.ui.focusDetail();
}
