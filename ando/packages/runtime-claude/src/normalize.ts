import type { TurnOutcome } from '@ando/core';
import type { RuntimeEvent } from '@ando/protocol';
import type { SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';

export type NormalizeContext = {
  /** Turn the message belongs to (the worker's current turn). */
  turn_id: string | null;
  /** True once the worker has emitted `runtime.initialized`; the SDK re-sends `init` at every turn. */
  initialized: boolean;
  /** Whether the session loads `~/.claude` settings (`settingSources` includes `user`). */
  inherited_settings: boolean;
};

const SUMMARY_CHARS = 200;

type Block = { type?: unknown; text?: unknown; id?: unknown; name?: unknown; input?: unknown; tool_use_id?: unknown; is_error?: unknown; content?: unknown };

const blocks = (content: unknown): Block[] => (Array.isArray(content) ? (content as Block[]) : []);

/** Text of a tool_result `content` (a string or text blocks). */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return blocks(content)
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n');
}

/**
 * Maps one SDK message to Ando runtime events. Pure: no env reads, no state; the worker supplies the context.
 * `result` yields nothing (the worker turns it into `turn_done`), as does every message type not handled here.
 */
export function normalize(msg: SDKMessage, ctx: NormalizeContext): RuntimeEvent[] {
  const { turn_id } = ctx;
  switch (msg.type) {
    case 'system': {
      // A local slash command's output (`/compact`, `/usage`, …) reads as the agent's text.
      if (msg.subtype === 'local_command_output') return [{ type: 'message.completed', turn_id, payload: { text: msg.content, uuid: msg.uuid } }];
      if (msg.subtype !== 'init' || ctx.initialized) return [];
      const terminal = new Set(msg.terminal_slash_commands ?? []);
      return [
        {
          type: 'runtime.initialized',
          turn_id,
          payload: {
            runtime_session_id: msg.session_id,
            model: msg.model,
            tools: msg.tools ?? [],
            skills: msg.skills ?? [],
            mcp_servers: (msg.mcp_servers ?? []).map(({ name, status }) => ({ name, status })),
            plugins: (msg.plugins ?? []).map(({ name }) => ({ name })),
            // Commands bound to a terminal (`exit`, `statusline`) are of no use through Ando.
            slash_commands: (msg.slash_commands ?? []).filter((c) => !terminal.has(c)).map((c) => (c.startsWith('/') ? c : `/${c}`)),
            api_key_source: msg.apiKeySource,
            inherited_settings: ctx.inherited_settings,
          },
        },
      ];
    }
    case 'stream_event': {
      const ev = msg.event;
      if (ev.type !== 'content_block_delta' || ev.delta.type !== 'text_delta') return [];
      return [{ type: 'message.delta', turn_id, payload: { text: ev.delta.text } }];
    }
    case 'assistant': {
      const content = blocks(msg.message.content);
      const out: RuntimeEvent[] = [];
      const texts = content.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string);
      if (texts.length > 0) out.push({ type: 'message.completed', turn_id, payload: { text: texts.join(''), uuid: msg.uuid } });
      for (const b of content) {
        if (b.type !== 'tool_use') continue;
        out.push({ type: 'tool.started', turn_id, payload: { tool_name: b.name, tool_use_id: b.id, input: b.input } });
      }
      return out;
    }
    case 'user': {
      return blocks(msg.message.content)
        .filter((b) => b.type === 'tool_result')
        .map((b) => ({
          type: 'tool.completed' as const,
          turn_id,
          payload: { tool_use_id: b.tool_use_id, is_error: b.is_error === true, summary: resultText(b.content).slice(0, SUMMARY_CHARS) },
        }));
    }
    case 'tool_progress':
      return [
        {
          type: 'progress.updated',
          turn_id,
          payload: { tool_use_id: msg.tool_use_id, tool_name: msg.tool_name, elapsed_time_seconds: msg.elapsed_time_seconds },
        },
      ];
    case 'auth_status':
      return [
        {
          type: 'auth.status',
          turn_id,
          payload: { is_authenticating: msg.isAuthenticating, output: msg.output, ...(msg.error !== undefined ? { error: msg.error } : {}) },
        },
      ];
    default:
      return [];
  }
}

/**
 * Turn outcome for a `result` message. An interrupted turn is `interrupted` whatever the result says. A `success`
 * with `is_error` is a turn that ended on an API error (the SDK puts the error text in `result`).
 */
export function outcomeFromResult(r: SDKResultMessage, turn_id: string, interrupted: boolean): TurnOutcome {
  const base = { turn_id, runtime_session_id: r.session_id, usage: r.usage ?? null, cost_usd: r.total_cost_usd ?? null };
  if (interrupted) return { ...base, status: 'interrupted', error: null };
  if (r.subtype === 'success') {
    return r.is_error ? { ...base, status: 'error', error: r.result || 'api error' } : { ...base, status: 'success', error: null };
  }
  return { ...base, status: 'error', error: r.errors.length > 0 ? r.errors.join('; ') : r.subtype };
}
