import { type AgentDefinition, AgentDefinitionSchema } from '@ando/protocol';
import { parse, stringify } from 'yaml';

/* The agent form's pure half (spec §4.3, §11.1): what the form shows, how a save merges it back, what changed. */

export type PermissionMode = AgentDefinition['permissions']['mode'];

/** The fields the agent form shows (Runtime is read-only and not a value). */
export type AgentFormValues = {
  name: string;
  model: string;
  /** '' is the runtime's default (no `model.effort`). */
  effort: string | '';
  /** '' leaves `workspace.default` out. */
  workspace: string;
  permissionMode: PermissionMode;
  skills: string[];
  mcp: string[];
  systemPrompt: string;
};

/** Each shown field in form order, with the word the `unsaved:` note uses for it. */
const FIELDS: ReadonlyArray<[keyof AgentFormValues, string]> = [
  ['name', 'name'],
  ['model', 'model'],
  ['effort', 'effort'],
  ['workspace', 'workspace'],
  ['permissionMode', 'permissions'],
  ['skills', 'skills'],
  ['mcp', 'mcp servers'],
  ['systemPrompt', 'system prompt'],
];

/**
 * The schema fields the form does not show; they pass through a save unchanged and are edited in the YAML (the
 * YAML sub-tab lists them).
 */
export const UNSHOWN_FIELDS: readonly string[] = [
  'schema_version',
  'description',
  'runtime',
  'model.fallback',
  'memory.access',
  'permissions.disallowed_tools',
  'workspace.allow_shared',
  'inherit_user_settings',
];

export function toForm(def: AgentDefinition): AgentFormValues {
  return {
    name: def.name,
    model: def.model.default,
    effort: def.model.effort ?? '',
    workspace: def.workspace.default ?? '',
    permissionMode: def.permissions.mode,
    skills: [...def.skills],
    mcp: [...def.mcp_servers],
    systemPrompt: def.system_prompt,
  };
}

/**
 * `def` with the shown fields replaced by `v`. Every other field (description, model.fallback, memory,
 * permissions.disallowed_tools, workspace.allow_shared, inherit_user_settings, runtime, schema_version) passes through
 * unchanged; effort '' deletes `model.effort`, an empty workspace deletes `workspace.default`. `def` is not mutated.
 */
export function fromForm(def: AgentDefinition, v: AgentFormValues): AgentDefinition {
  const { effort: _effort, ...model } = def.model;
  const { default: _workspace, ...workspace } = def.workspace;
  const effort = v.effort as NonNullable<AgentDefinition['model']['effort']> | '';
  return {
    ...def,
    name: v.name,
    system_prompt: v.systemPrompt,
    model: { ...model, default: v.model, ...(effort === '' ? {} : { effort }) },
    skills: [...v.skills],
    mcp_servers: [...v.mcp],
    permissions: { ...def.permissions, mode: v.permissionMode },
    workspace: { ...(v.workspace === '' ? {} : { default: v.workspace }), ...workspace },
  };
}

const same = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : a === b;

/** The shown fields `v` changes against `def`, in form order, as the `unsaved: …` note names them. */
export function dirtyFields(def: AgentDefinition, v: AgentFormValues): string[] {
  const saved = toForm(def);
  return FIELDS.filter(([key]) => !same(saved[key], v[key])).map(([, word]) => word);
}

/** The definition as the YAML file says it. */
export function toYaml(def: AgentDefinition): string {
  return stringify(def);
}

type Issue = { path: PropertyKey[]; message: string; code?: string; keys?: string[] };

/** `model.colour: Unrecognized key: "colour"`; an unknown key's path includes the key itself. */
function issueLine(i: Issue): string {
  const path = [...i.path, ...(i.code === 'unrecognized_keys' && i.keys !== undefined ? i.keys : [])].map(String).join('.');
  return `${path === '' ? '(root)' : path}: ${i.message}`;
}

/** A YAML text as an agent definition (`AgentDefinitionSchema`, defaults applied); the error lists every issue's path. */
export function parseYaml(text: string): { ok: true; def: AgentDefinition } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (err) {
    return { ok: false, error: `not YAML: ${err instanceof Error ? err.message : String(err)}` };
  }
  const res = AgentDefinitionSchema.safeParse(raw);
  if (res.success) return { ok: true, def: res.data };
  return { ok: false, error: res.error.issues.map((i) => issueLine(i as Issue)).join('; ') };
}
