import type { EffortLevel, Options, PermissionMode, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import type { PreparedSession } from '@ando/core';
import { EffortSchema, type SessionRecord } from '@ando/protocol';
import { resolveMcpEnv } from './mcp-env.js';
import { sessionPluginDir } from './plugin.js';

const PERMISSION_MODES: Record<SessionRecord['permission_mode'], PermissionMode> = {
  ask: 'default',
  'accept-edits': 'acceptEdits',
  plan: 'plan',
};

/** Copy of `env` for the Claude child process: no `ANDO_*` vars, no undefined values. */
function childEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !key.startsWith('ANDO_')) out[key] = value;
  }
  return out;
}

/**
 * Maps a prepared session to Claude Agent SDK options. Pure: no filesystem I/O (callers run
 * `writeSessionPlugin` first) and no `canUseTool` (the worker owns the permission callback).
 */
export function buildSdkOptions(prep: PreparedSession, env: NodeJS.ProcessEnv): { options: Options; warnings: string[] } {
  const { snapshot, session } = prep;
  const { definition } = snapshot.agent;
  const warnings: string[] = [];

  const { mcpServers, missing } = resolveMcpEnv(snapshot.mcp_servers, env);
  for (const m of missing) warnings.push(`mcp server "${m.server}" skipped: env var ${m.var} is not set`);

  const append = prep.memory_overview === '' ? definition.system_prompt : `${definition.system_prompt}\n\n${prep.memory_overview}`;

  const options: Options = {
    cwd: snapshot.workspace,
    model: snapshot.model,
    permissionMode: PERMISSION_MODES[session.permission_mode],
    settingSources: definition.inherit_user_settings ? ['user'] : [],
    systemPrompt: { type: 'preset', preset: 'claude_code', append },
    includePartialMessages: true,
    persistSession: true,
    mcpServers,
    strictMcpConfig: true,
    env: childEnv(env),
  };

  if (snapshot.effort !== null) {
    const effort = EffortSchema.safeParse(snapshot.effort);
    if (effort.success) options.effort = effort.data satisfies EffortLevel;
    else warnings.push(`effort "${snapshot.effort}" is not supported by the Claude runtime; using the model default`);
  }
  if (definition.inherit_user_settings) {
    warnings.push(`agent "${definition.name}" uses inherited settings from ~/.claude (settingSources: user); they may add tools, hooks, or permission rules`);
  }
  if (prep.resume_id !== null) options.resume = prep.resume_id;
  if (snapshot.skills.length > 0) options.plugins = [{ type: 'local', path: sessionPluginDir(prep.session_dir) }];
  if (definition.permissions.disallowed_tools.length > 0) options.disallowedTools = [...definition.permissions.disallowed_tools];

  return { options, warnings };
}

/**
 * Permission suggestions the worker may offer back to the SDK: session-scoped ones always,
 * `localSettings` only for agents that inherit user settings; anything persisting elsewhere is dropped.
 */
export function filterPermissionSuggestions(suggestions: PermissionUpdate[] | undefined, inheritUserSettings: boolean): PermissionUpdate[] {
  return (suggestions ?? []).filter((s) => s.destination === 'session' || (inheritUserSettings && s.destination === 'localSettings'));
}
