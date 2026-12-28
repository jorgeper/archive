import { EffortSchema } from '@ando/protocol';

/**
 * The model dropdown's choices per runtime (copied from the TUI launcher). Not the harness's list:
 * `server.status` has none. Free text is allowed next to them.
 */
export const MODELS_BY_RUNTIME: Record<string, string[]> = { 'claude-code': ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] };

/** `model.effort` values the agent schema accepts. */
export const EFFORTS: readonly string[] = EffortSchema.options;
/** `permissions.mode` values the agent schema accepts. */
export const PERMISSION_MODES: readonly string[] = ['ask', 'accept-edits', 'plan'];
/** `memory.access` values the agent schema accepts. */
export const MEMORY_ACCESS: readonly string[] = ['off', 'read-only', 'read-write'];
