import type { AgentDefinition } from '@ando/protocol';
import { harnessField, str } from '../../actions/common.js';
import type { ActionContext } from '../../actions/registry.js';
import type { FormSpec, FormValues } from '../../forms/spec.js';
import { MEMORY_ACCESS, MODELS_BY_RUNTIME } from '../../model/models.js';

/*
 * The New agent launcher (`agents.new`, the TUI launcher re-derived): one form that creates an agent equipped for a
 * task, blank or copied from an existing agent, and with `Create and start` starts its first session on that task.
 */

/** The one runtime the agent schema accepts today. */
export const DEFAULT_RUNTIME: AgentDefinition['runtime'] = 'claude-code';
/** The model of a blank agent. */
export const DEFAULT_MODEL = MODELS_BY_RUNTIME[DEFAULT_RUNTIME]?.[1] ?? 'claude-sonnet-5-5';
const DEFAULT_MEMORY: AgentDefinition['memory']['access'] = 'read-write';
/** The launcher's secondary button: create the agent without starting a session. */
export const CREATE_ONLY = 'Create only';
/** `start_from`'s first choice; the others are `copy <agent>`. */
export const BLANK = 'blank';
const COPY = 'copy ';
const MAX_NAME = 24;

/** Words a name is better without. */
const STOP_WORDS = new Set(
  'a an the and or but for to of in on at by with from into onto about as is are be it its this that these those my our your their me us please some all any'.split(' '),
);

/**
 * A name for an agent doing `task`: its first three significant words, lower-case and hyphenated, at most 24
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

/** The agent `start_from` copies (`copy <name>`), or null for `blank` or an agent that is gone. */
export function baseOf(agents: readonly AgentDefinition[], startFrom: unknown): AgentDefinition | null {
  const v = str(startFrom);
  if (!v.startsWith(COPY)) return null;
  const name = v.slice(COPY.length);
  return agents.find((a) => a.name === name) ?? null;
}

/** What choosing `start_from` writes: the copied agent's settings, or a blank agent's defaults. */
function prefill(base: AgentDefinition | null): FormValues {
  return base === null
    ? { model: DEFAULT_MODEL, skills: [], mcp: [], memory: DEFAULT_MEMORY, workspace: '' }
    : { model: base.model.default, skills: [...base.skills], mcp: [...base.mcp_servers], memory: base.memory.access, workspace: base.workspace.default ?? '' };
}

/** The model choices for `base` (null: blank): its runtime's models, plus its own model when that list lacks it. */
function modelsFor(base: AgentDefinition | null): string[] {
  const models = MODELS_BY_RUNTIME[base?.runtime ?? DEFAULT_RUNTIME] ?? [];
  return base === null || models.includes(base.model.default) ? [...models] : [...models, base.model.default];
}

/**
 * The launcher's form: Task, Name (suggested from the task until edited), Start from (`blank` | `copy <agent>`, which
 * pre-fills model, skills, MCP servers, workspace and memory), Harness (the supervisor's, its default pre-selected),
 * Model (the runtime's models, free text allowed), Skills and MCP servers (chips), Workspace (needed to start) and
 * Memory. Submit `Create and start`, secondary `Create only`.
 */
export function launcherSpec(ctx: ActionContext): FormSpec {
  const agents = ctx.snapshot.agents.map((a) => a.definition);
  const taken = agents.map((a) => a.name);
  const asOptions = (list: readonly string[]) => list.map((m) => ({ value: m, label: m }));
  return {
    title: 'New agent',
    submit: 'Create and start',
    secondary: CREATE_ONLY,
    fields: [
      { kind: 'text', key: 'task', label: 'Task', multiline: true, required: true, placeholder: 'What should the agent do?', hint: "A blank agent's system prompt." },
      { kind: 'text', key: 'name', label: 'Name', required: true, placeholder: 'suggested from the task' },
      { kind: 'select', key: 'start_from', label: 'Start from', initial: BLANK, options: [BLANK, ...agents.map((a) => `${COPY}${a.name}`)].map((v) => ({ value: v, label: v })) },
      harnessField(ctx),
      { kind: 'select', key: 'model', label: 'Model', allowCustom: true, initial: DEFAULT_MODEL, options: (v) => asOptions(modelsFor(baseOf(agents, v['start_from']))) },
      { kind: 'chips', key: 'skills', label: 'Skills', options: ctx.snapshot.skills.map((s) => ({ value: s.name, label: s.name, hint: s.description })) },
      { kind: 'chips', key: 'mcp', label: 'MCP servers', options: ctx.snapshot.mcp.map((m) => ({ value: m.name, label: m.name, hint: m.definition.type })) },
      { kind: 'path', key: 'workspace', label: 'Workspace', pick: 'folder', placeholder: 'the folder it works in', hint: 'Needed to start a session; the default for new sessions.' },
      { kind: 'select', key: 'memory', label: 'Memory', initial: DEFAULT_MEMORY, options: asOptions(MEMORY_ACCESS) },
    ],
    derive: (values, changed, edited) => {
      const out: FormValues = {};
      // The suggestion follows the task until the user names the agent (a name cleared to empty follows it again).
      const named = edited.has('name') && str(values['name']).trim() !== '';
      if (changed !== 'name' && !named) out['name'] = suggestName(str(values['task']), taken);
      if (changed === 'start_from') Object.assign(out, prefill(baseOf(agents, values['start_from'])));
      return out;
    },
  };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * The `agent.create` definition for the launcher's `values`: model, skills, MCP servers, workspace and memory as
 * chosen; a blank agent's prompt is the task, with the default guard rails; a copy (`base`) keeps its runtime,
 * description, prompt, permissions, effort, model fallback and `inherit_user_settings`. An empty workspace leaves
 * `workspace.default` out; a new agent never shares its workspace.
 */
export function definitionFromLauncher(values: FormValues, base: AgentDefinition | null): AgentDefinition {
  const workspace = str(values['workspace']).trim();
  const memory = str(values['memory']);
  const effort = base?.model.effort;
  return {
    schema_version: 1,
    name: str(values['name']).trim(),
    description: base?.description ?? '',
    system_prompt: base === null ? str(values['task']).trim() : base.system_prompt,
    runtime: base?.runtime ?? DEFAULT_RUNTIME,
    model: { default: str(values['model']).trim() || DEFAULT_MODEL, ...(effort === undefined ? {} : { effort }), fallback: base?.model.fallback ?? 'error' },
    skills: strings(values['skills']),
    mcp_servers: strings(values['mcp']),
    memory: { access: memory === 'off' || memory === 'read-only' ? memory : DEFAULT_MEMORY },
    permissions: base === null ? { mode: 'ask', disallowed_tools: [] } : { mode: base.permissions.mode, disallowed_tools: [...base.permissions.disallowed_tools] },
    workspace: { ...(workspace === '' ? {} : { default: workspace }), allow_shared: false },
    inherit_user_settings: base?.inherit_user_settings ?? false,
  };
}
