import { AndoError, type AgentRecord, type Harness, type InputRequest, type SessionListItem } from '@ando/protocol';
import type { FormSpec } from '../forms/spec.js';
import type { ActionContext } from './registry.js';

export const connected = (ctx: ActionContext): boolean => ctx.snapshot.connection.status === 'connected';

/** A form value as a string ('' when absent). */
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A client-side refusal in a form's `run`: the form shows it under its buttons as `E_VALIDATION: message`. */
export const invalid = (message: string): AndoError => new AndoError('E_VALIDATION', message);

/** An error as a toast says it: `CODE: message` for an `AndoError` (as the model does), else its message. */
export const describeError = (err: unknown): string =>
  err instanceof AndoError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);

/** POSIX `/…`, Windows `C:\…` / `C:/…` or a UNC `\\host\…` path. The app has no cwd to resolve a relative one. */
export const isAbsolutePath = (p: string): boolean => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');

/** The last path segment without its extension (`/defs/gh.yaml` → `gh`). */
export const baseName = (p: string): string => (p.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '');

/** A running or waiting session: it holds a worker, so it cannot be deleted (nor can its agent). */
export const isLive = (s: Pick<SessionListItem, 'execution_state'>): boolean => s.execution_state === 'running' || s.execution_state === 'waiting_for_input';

/** The pending request `ctx` is about: the selected one on the Inbox tab, or an Overview "Needs you" row. */
export const requestOf = (ctx: ActionContext): InputRequest | undefined =>
  connected(ctx) && (ctx.tab === 'inbox' || ctx.tab === 'overview') ? ctx.snapshot.inbox.find((r) => r.id === ctx.selected) : undefined;

/**
 * The session `ctx` is about, while connected: the selected row on Sessions or the Overview (whose session rows put
 * their id in `selected`), or the selected Inbox request's session.
 */
export const sessionOf = (ctx: ActionContext): SessionListItem | undefined => {
  if (!connected(ctx)) return undefined;
  const id = ctx.tab === 'sessions' || ctx.tab === 'overview' ? ctx.selected : ctx.tab === 'inbox' ? (requestOf(ctx)?.session_id ?? null) : null;
  return id === null ? undefined : ctx.snapshot.sessions.find((s) => s.id === id);
};

/** The agent `ctx` is about, while connected: the selected row on Agents, or an Overview agents-table row. */
export const agentOf = (ctx: ActionContext): AgentRecord | undefined =>
  connected(ctx) && (ctx.tab === 'agents' || ctx.tab === 'overview') ? ctx.snapshot.agents.find((a) => a.id === ctx.selected) : undefined;

/**
 * The Harness select of the forms that start a session (spec §11.5): the supervisor's harnesses, its default
 * (`server.status`, else the loaded config) pre-selected and marked; hidden until the supervisor has listed some.
 */
export function harnessField(ctx: ActionContext): FormSpec['fields'][number] {
  const status = ctx.snapshot.server.status;
  const harnesses: Harness[] = status?.harnesses ?? [];
  const defaultHarness = status?.config.default_harness ?? ctx.snapshot.server.config?.effective.default_harness;
  return {
    kind: 'select',
    key: 'harness',
    label: 'Harness',
    options: harnesses.map((h) => ({ value: h, label: h === defaultHarness ? `${h} (default)` : h })),
    ...(defaultHarness === undefined ? {} : { initial: defaultHarness }),
    when: () => harnesses.length > 0,
  };
}

/** A one-line summary of what `r` asks: the tool and its command, or the first question. */
export function askedOf(r: InputRequest): string {
  const p = r.prompt;
  if ('tool_name' in p) {
    const command = p.input['command'];
    return typeof command === 'string' ? `${p.tool_name} ${command}` : p.tool_name;
  }
  if ('questions' in p) return p.questions[0]?.question ?? 'question';
  return p.message;
}

/**
 * A command line's arguments as a POSIX shell splits them, without expansion: whitespace separates; `'…'` is
 * literal; `"…"` keeps spaces and takes `\"` and `\\` as escapes (any other backslash stays); outside quotes a
 * backslash escapes the next character. Quoted parts join their neighbours (`--root="/a b"` → `--root=/a b`) and `''`
 * is an empty argument. An unterminated quote or a trailing backslash is `E_VALIDATION` rather than a guess.
 */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let started = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      if (started) out.push(cur);
      cur = '';
      started = false;
      i++;
      continue;
    }
    started = true;
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) throw invalid("unterminated ' quote in the arguments");
      cur += text.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      i++;
      for (;;) {
        if (i >= text.length) throw invalid('unterminated " quote in the arguments');
        const d = text[i]!;
        if (d === '"') break;
        if (d === '\\' && (text[i + 1] === '"' || text[i + 1] === '\\')) {
          cur += text[i + 1];
          i += 2;
        } else {
          cur += d;
          i++;
        }
      }
      i++;
    } else if (c === '\\') {
      if (i + 1 >= text.length) throw invalid('unterminated \\ at the end of the arguments');
      cur += text[i + 1];
      i += 2;
    } else {
      cur += c;
      i++;
    }
  }
  if (started) out.push(cur);
  return out;
}
