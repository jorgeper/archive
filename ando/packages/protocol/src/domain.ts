import { z } from 'zod';
import type { AttachmentRecord } from './attachments.js';
import type { AndoConfig } from './config.js';
import type { InputRequest } from './input.js';

export const NameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const EffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);

export const AgentDefinitionSchema = z.strictObject({
  schema_version: z.literal(1),
  name: NameSchema,
  description: z.string().default(''),
  system_prompt: z.string().min(1),
  runtime: z.literal('claude-code').default('claude-code'),
  model: z.strictObject({
    default: z.string().min(1),
    effort: EffortSchema.optional(),
    fallback: z.literal('error').default('error'),
  }),
  skills: z.array(NameSchema).default([]),
  mcp_servers: z.array(NameSchema).default([]),
  memory: z.strictObject({ access: z.enum(['off', 'read-only', 'read-write']).default('read-write') }).prefault({}),
  permissions: z
    .strictObject({
      mode: z.enum(['ask', 'accept-edits', 'plan']).default('ask'),
      disallowed_tools: z.array(z.string()).default([]),
    })
    .prefault({}),
  workspace: z.strictObject({ default: z.string().optional(), allow_shared: z.boolean().default(false) }).prefault({}),
  inherit_user_settings: z.boolean().default(false),
});
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

export const AgentRecordSchema = z.object({
  id: z.string(),
  version: z.number().int().min(1),
  created_at: z.string(),
  updated_at: z.string(),
  definition: AgentDefinitionSchema,
});
export type AgentRecord = z.infer<typeof AgentRecordSchema>;

export const McpDefinitionSchema = z.discriminatedUnion('type', [
  z.strictObject({
    schema_version: z.literal(1),
    type: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.strictObject({ from_env: z.string().min(1) })).default({}),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    type: z.literal('http'),
    url: z.string().url(),
    headers: z.record(z.string(), z.strictObject({ from_env: z.string().min(1) })).default({}),
  }),
]);
export type McpDefinition = z.infer<typeof McpDefinitionSchema>;
export type McpRecord = { name: string; definition: McpDefinition; path: string };
export type SkillRecord = { name: string; description: string; path: string; sha256: string; files: string[] };

export const ExecutionStateSchema = z.enum([
  'created',
  'idle',
  'running',
  'waiting_for_input',
  'stopped',
  'interrupted',
  'failed',
  'recovery_required',
]);
export type ExecutionState = z.infer<typeof ExecutionStateSchema>;
export type TaskStatus = 'open' | 'completed';
export type Harness = 'claude-code' | 'fake';

export type SessionRecord = {
  id: string;
  agent_id: string;
  agent_name: string;
  agent_version: number;
  harness: Harness;
  task_objective: string;
  task_status: TaskStatus;
  execution_state: ExecutionState;
  workspace: string;
  model: string;
  effort: string | null;
  permission_mode: 'ask' | 'accept-edits' | 'plan';
  runtime_session_id: string | null;
  active_turn_id: string | null;
  last_event_seq: number;
  created_at: string;
  updated_at: string;
  state_reason: string | null;
};

export type SessionSnapshot = {
  schema_version: 1;
  agent: AgentRecord;
  workspace: string;
  model: string;
  effort: string | null;
  skills: Array<{ name: string; dir: string; sha256: string }>; // dir relative to session dir
  mcp_servers: Array<{ name: string; definition: McpDefinition }>;
  memory_dir: string;
  created_at: string;
};

/** What the runtime reported when it initialized (from the latest `runtime.initialized` event). */
export type SessionRuntimeInfo = {
  at: string;
  model: string;
  tools: string[];
  skills: string[];
  mcp_servers: Array<{ name: string; status: string }>;
  plugins: Array<{ name: string }>;
  /** The runtime's own slash commands (`/compact`, a skill, …), each with its leading `/`, sent to it as message text. */
  slash_commands: string[];
  inherited_settings: boolean;
};

export type TurnRecord = {
  id: string;
  session_id: string;
  text: string;
  /** The images sent with the text (files under the session directory). */
  attachments: AttachmentRecord[];
  status: 'active' | 'success' | 'error' | 'interrupted';
  started_at: string;
  ended_at: string | null;
  usage: unknown | null;
  cost_usd: number | null;
  error: string | null;
};

export type SessionListItem = SessionRecord & {
  cost_usd: number;
  turn_count: number;
  pending_inputs: number;
  last_turn: { id: string; status: TurnRecord['status']; started_at: string; ended_at: string | null } | null;
};

export type McpShowResult = McpRecord & { env_present: Record<string, boolean> };

export type ServerStatus = {
  pid: number;
  version: string;
  protocol: number;
  home: string;
  live_sessions: number;
  uptime_s: number;
  config: { max_concurrent_sessions: number; default_harness: Harness };
  harnesses: Harness[];
  /** Open client connections on the supervisor socket (including the caller). */
  clients: number;
};

export type AuthStatus = {
  runtime: Harness;
  logged_in: boolean;
  source: string;
  account: string | null;
  plan: string | null;
  expires_at: string | null;
  instructions: string;
};

export type MemoryEntry = {
  key: string;
  revision: number;
  sha256: string;
  bytes: number;
  created_at: string;
  updated_at: string;
  source_session_id: string | null;
};

/** A pinned skill copy whose contents no longer match the snapshot checksum; `actual` is null when it is missing. */
export type SkillDrift = { name: string; expected: string; actual: string | null };

export type SessionShowResult = {
  session: SessionRecord;
  snapshot: SessionSnapshot;
  runtime: SessionRuntimeInfo | null;
  skill_drift: SkillDrift[];
  pending_inputs: InputRequest[];
  controller: { lease_id: string; client: string; acquired_at: string } | null;
};

/** Priced turns only (`cost_usd` not null). Days are `YYYY-MM-DD` in the caller's UTC offset. */
export type CostSummary = {
  total_usd: number;
  today_usd: number;
  /** Newest first, at most 90. */
  by_day: Array<{ day: string; usd: number; turns: number }>;
  by_session: Array<{ session_id: string; agent_id: string; usd: number; turns: number }>;
  by_agent: Array<{ agent_id: string; agent_name: string; usd: number }>;
};

/** `config` is what `config.yaml` says now; `effective` is what the running supervisor loaded at start. */
export type ConfigShowResult = { path: string; config: AndoConfig; effective: AndoConfig; restart_required: boolean };

export type ServerLogResult = { path: string; lines: string[] };
