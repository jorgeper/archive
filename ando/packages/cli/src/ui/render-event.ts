import type { AndoEvent } from '@ando/protocol';
import { makeTheme, type Theme } from './theme.js';

export type RenderEventOptions = {
  color: boolean;
  /** Terminal columns; metadata lines are truncated to fit (message text never is). */
  width: number;
  /**
   * `'stream'` (default): `message.delta` is the raw text and `message.completed` is hidden (the deltas already
   * printed it). `'skip'`: deltas are hidden and `message.completed` is the full text (one-shot `observe`).
   */
  deltas?: 'stream' | 'skip';
};

const ELLIPSIS = '…';
const MIN_WIDTH = 20;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Collapses whitespace runs (newlines included) to one space. */
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** `s` cut to at most `max` columns, ending in `…` when cut. */
export function truncate(s: string, max: number): string {
  const n = Math.max(1, Math.floor(max));
  const chars = [...s];
  if (chars.length <= n) return s;
  return `${chars.slice(0, n - 1).join('')}${ELLIPSIS}`;
}

/** Bash → its command, file tools → the path, anything else → compact JSON of the input. */
function toolSummary(input: Record<string, unknown>): string {
  for (const k of ['command', 'file_path', 'notebook_path']) {
    const v = input[k];
    if (typeof v === 'string' && v !== '') return oneLine(v);
  }
  return Object.keys(input).length === 0 ? '' : JSON.stringify(input);
}

/** 20 → "20ms", 1500 → "1.5s", 75000 → "1m 15s". */
export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')}s`;
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [h > 0 ? `${h}h` : '', `${m}m`, `${s % 60}s`].filter((p) => p !== '').join(' ');
}

export const formatCost = (usd: number): string => `$${usd < 1 ? usd.toFixed(4) : usd.toFixed(2)}`;

const SESSION_WORDS: Partial<Record<AndoEvent['type'], string>> = {
  'session.created': 'created',
  'session.resumed': 'resumed',
  'session.stopped': 'stopped',
  'session.failed': 'failed',
  'session.recovery_required': 'recovery required',
  'session.completed': 'task completed',
  'session.reopened': 'task reopened',
};

function sessionReason(ev: AndoEvent): string {
  const p = ev.payload;
  if (ev.type === 'session.created') {
    const parts = [str(p['agent_name']), str(p['harness'])].filter((s) => s !== '');
    return parts.join(', ');
  }
  return oneLine(str(p['reason']));
}

function inputRequested(t: Theme, p: Record<string, unknown>, width: number): string {
  const id = str(p['request_id']);
  const kind = str(p['kind']);
  let head: string;
  let hint: string;
  if (kind === 'permission') {
    head = `? permission ${oneLine(str(obj(p['prompt'])['tool_name']))} — request ${id}`;
    hint = `(ando approval respond ${id} --allow|--deny)`;
  } else if (kind === 'question') {
    head = `? question — request ${id}`;
    hint = `(ando input respond ${id} --text …)`;
  } else {
    head = `? ${kind === '' ? 'input' : kind} — request ${id}`;
    hint = oneLine(str(obj(p['prompt'])['message']));
  }
  // Drop the hint before cutting into the request id.
  const full = hint === '' ? head : `${head}  ${hint}`;
  return t.warn(truncate([...full].length <= width ? full : head, width));
}

/**
 * One human rendering of `ev` (no trailing newline), or `null` for events hidden by default. Pure: no I/O, no
 * terminal state; with `color: false` the result has zero ANSI codes.
 * Deliberate exception to "one line per event": `turn.started` adds the user text and a failed `turn.completed`
 * adds the error, each on a second line.
 */
export function renderEvent(ev: AndoEvent, opts: RenderEventOptions): string | null {
  const t = makeTheme(opts.color);
  const width = Math.max(MIN_WIDTH, Math.floor(opts.width));
  const fit = (s: string): string => truncate(s, width);
  const p = ev.payload;
  const deltas = opts.deltas ?? 'stream';

  switch (ev.type) {
    case 'message.delta':
      return deltas === 'stream' ? str(p['text']) : null;
    case 'message.completed': {
      const text = str(p['text']);
      if (deltas === 'skip') return text;
      return text === '' ? '' : null;
    }
    case 'tool.started': {
      const name = oneLine(str(p['tool_name'])) || 'tool';
      const shown = truncate(name, width - 2);
      const room = Math.min(width - 20, width - 4 - [...shown].length);
      const summary = room < 1 ? '' : truncate(toolSummary(obj(p['input'])), Math.max(1, room));
      return `${t.key('⚙')} ${t.bold(shown)}${summary === '' ? '' : `  ${t.dim(summary)}`}`;
    }
    case 'tool.completed':
      return p['is_error'] === true ? t.err('  ↳ error') : t.dim('  ↳ done');
    case 'turn.started': {
      const images = Array.isArray(p['attachments']) ? p['attachments'].length : 0;
      const head = t.dim(images === 0 ? '▶ turn started' : `▶ turn started · ${images} image${images === 1 ? '' : 's'}`);
      const text = oneLine(str(p['text']));
      return text === '' ? head : `${head}\n${t.dim(truncate(`    ${text}`, width))}`;
    }
    case 'turn.completed': {
      const status = str(p['status']) || 'completed';
      const parts: string[] = [];
      const ms = num(p['duration_ms']);
      const cost = num(p['cost_usd']);
      if (ms !== undefined) parts.push(formatMs(ms));
      if (cost !== undefined) parts.push(formatCost(cost));
      const line = fit(`■ turn ${status}${parts.length === 0 ? '' : ` (${parts.join(', ')})`}`);
      const paint = status === 'success' ? t.ok : t.err;
      const error = oneLine(str(p['error']));
      return error === '' ? paint(line) : `${paint(line)}\n${t.err(truncate(`  ${error}`, width))}`;
    }
    case 'turn.interrupted':
      return t.warn('■ turn interrupted');
    case 'input.requested':
      return inputRequested(t, p, width);
    case 'input.resolved': {
      const by = str(p['resolved_by']);
      return t.dim(fit(`✔ input ${str(p['request_id'])} resolved${by === '' ? '' : ` by ${by}`}`));
    }
    case 'input.invalidated': {
      const reason = oneLine(str(p['reason']));
      return t.dim(fit(`✖ input ${str(p['request_id'])} invalidated${reason === '' ? '' : ` (${reason})`}`));
    }
    case 'runtime.initialized': {
      const parts = ['runtime ready', `model ${oneLine(str(p['model'])) || 'unknown'}`];
      for (const [key, one, many] of [
        ['tools', 'tool', 'tools'],
        ['skills', 'skill', 'skills'],
        ['plugins', 'plugin', 'plugins'],
      ] as const) {
        const list = p[key];
        if (Array.isArray(list)) parts.push(`${list.length} ${list.length === 1 ? one : many}`);
      }
      if (p['inherited_settings'] === true) parts.push('inherited user settings');
      return t.dim(fit(`● ${parts.join(' · ')}`));
    }
    case 'controller.acquired':
      return t.dim(fit(`● controller acquired by ${str(p['client']) || 'unknown client'}`));
    case 'controller.released': {
      const client = str(p['client']);
      return t.dim(fit(`● controller released${client === '' ? '' : ` (${client})`}`));
    }
    case 'progress.updated': {
      // Runtime warnings arrive as `{note}`; other progress (e.g. debug records) stays hidden.
      const note = oneLine(str(p['note']));
      return note === '' ? null : t.dim(fit(`· ${note}`));
    }
    case 'auth.status':
      return null;
    default: {
      const word = SESSION_WORDS[ev.type];
      if (word === undefined) return null;
      const reason = sessionReason(ev);
      return t.dim(fit(`● session ${word}${reason === '' ? '' : ` (${reason})`}`));
    }
  }
}
