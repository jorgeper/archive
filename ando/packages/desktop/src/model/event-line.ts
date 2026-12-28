import type { AndoEvent, EventType } from '@ando/protocol';
import { formatCost } from './format.js';

/** Theme roles an event line is painted in (the components map them to tokens). */
export type Tone = 'text' | 'muted' | 'dim' | 'running' | 'waiting' | 'failed' | 'accent';

export type EventLine = {
  kind: 'you' | 'agent' | 'tool' | 'tool-result' | 'edit' | 'turn' | 'input' | 'session' | 'note' | 'runtime' | 'auth' | 'controller';
  icon: string;
  /** The line itself; an agent line keeps its newlines, every other line is one line. */
  text: string;
  /** Shown dim after the text. */
  detail?: string;
  tone: Tone;
  /** A `you` line: the images sent with the text, as chips after it. */
  attachments?: Array<{ name: string; bytes: number }>;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** Collapses whitespace runs (newlines included) to one space. */
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** `{ ...base, detail }` with `detail` left out when empty. */
const line = (base: Omit<EventLine, 'detail'>, detail = ''): EventLine => (detail === '' ? base : { ...base, detail });

/** Bash → its command, file tools → the path, anything else → compact JSON of the input ('' when empty). */
export function toolSummary(input: Record<string, unknown>): string {
  for (const k of ['command', 'file_path', 'notebook_path']) {
    const v = input[k];
    if (typeof v === 'string' && v !== '') return oneLine(v);
  }
  return Object.keys(input).length === 0 ? '' : JSON.stringify(input);
}

/** Lines in `s`: '' has none, a trailing newline does not start another. */
const lineCount = (s: string): number => (s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0));

/** Edit/MultiEdit: lines of `new_string` added and `old_string` removed; Write: lines of `content`; else null. */
export function editStats(toolName: string, input: Record<string, unknown>): { added: number; removed: number } | null {
  switch (toolName) {
    case 'Edit':
      return { added: lineCount(str(input['new_string'])), removed: lineCount(str(input['old_string'])) };
    case 'MultiEdit': {
      const edits = Array.isArray(input['edits']) ? input['edits'].map(obj) : [];
      return edits.reduce<{ added: number; removed: number }>(
        (acc, e) => ({ added: acc.added + lineCount(str(e['new_string'])), removed: acc.removed + lineCount(str(e['old_string'])) }),
        { added: 0, removed: 0 },
      );
    }
    case 'Write':
      return { added: lineCount(str(input['content'])), removed: 0 };
    default:
      return null;
  }
}

/** 20 → "20ms", 1500 → "1.5s", 41000 → "41s", 75000 → "1m 15s" (the CLI's formatMs). */
function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')}s`;
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [h > 0 ? `${h}h` : '', `${m}m`, `${s % 60}s`].filter((p) => p !== '').join(' ');
}

const SESSION_WORDS: Partial<Record<EventType, string>> = {
  'session.created': 'created',
  'session.resumed': 'resumed',
  'session.stopped': 'stopped',
  'session.failed': 'failed',
  'session.recovery_required': 'recovery required',
  'session.completed': 'task completed',
  'session.reopened': 'task reopened',
};

function sessionLine(ev: AndoEvent, word: string): EventLine {
  const p = ev.payload;
  const reason =
    ev.type === 'session.created' ? [str(p['agent_name']), str(p['harness'])].filter((s) => s !== '').join(', ') : oneLine(str(p['reason']));
  const failed = ev.type === 'session.failed' || ev.type === 'session.recovery_required';
  return line({ kind: 'session', icon: failed ? '✗' : '●', text: `session ${word}`, tone: failed ? 'failed' : 'dim' }, reason);
}

function inputRequested(p: Record<string, unknown>): EventLine {
  const kind = str(p['kind']) || 'input';
  const prompt = obj(p['prompt']);
  const base = { kind: 'input', icon: '?', tone: 'waiting' } as const;
  if (kind === 'permission') {
    const tool = oneLine(str(prompt['tool_name']));
    return line({ ...base, text: tool === '' ? 'permission' : `permission ${tool}` }, toolSummary(obj(prompt['input'])));
  }
  if (kind === 'question') {
    const first = Array.isArray(prompt['questions']) ? obj(prompt['questions'][0]) : {};
    return line({ ...base, text: 'question' }, oneLine(str(first['question'])));
  }
  return line({ ...base, text: kind }, oneLine(str(prompt['message'])));
}

function toolStarted(p: Record<string, unknown>): EventLine {
  const name = oneLine(str(p['tool_name'])) || 'tool';
  const input = obj(p['input']);
  const stats = editStats(name, input);
  if (stats === null) return line({ kind: 'tool', icon: '⚙', text: name, tone: 'muted' }, toolSummary(input));
  const file = oneLine(str(input['file_path']));
  return line({ kind: 'edit', icon: '✎', text: file === '' ? name : `${name} ${file}`, tone: 'muted' }, `+${stats.added} −${stats.removed}`);
}

function turnCompleted(p: Record<string, unknown>): EventLine {
  const status = str(p['status']) || 'success';
  if (status === 'error') return line({ kind: 'turn', icon: '✗', text: 'turn failed', tone: 'failed' }, oneLine(str(p['error'])));
  const parts: string[] = [];
  const ms = num(p['duration_ms']);
  const cost = num(p['cost_usd']);
  if (ms !== undefined) parts.push(formatMs(ms));
  if (cost !== undefined) parts.push(formatCost(cost));
  const interrupted = status === 'interrupted';
  return line({ kind: 'turn', icon: '■', text: `turn ${status}`, tone: interrupted ? 'waiting' : 'muted' }, parts.join(' · '));
}

function runtimeInitialized(p: Record<string, unknown>): EventLine {
  const parts = [`model ${oneLine(str(p['model'])) || 'unknown'}`];
  for (const [key, one, many] of [
    ['tools', 'tool', 'tools'],
    ['skills', 'skill', 'skills'],
    ['plugins', 'plugin', 'plugins'],
  ] as const) {
    const list = p[key];
    if (Array.isArray(list)) parts.push(`${list.length} ${list.length === 1 ? one : many}`);
  }
  if (p['inherited_settings'] === true) parts.push('inherited user settings');
  return line({ kind: 'runtime', icon: '●', text: 'runtime ready', tone: 'dim' }, parts.join(' · '));
}

function authStatus(p: Record<string, unknown>): EventLine {
  const error = oneLine(str(p['error']));
  if (error !== '') return line({ kind: 'auth', icon: '✗', text: 'auth failed', tone: 'failed' }, error);
  const output = Array.isArray(p['output']) ? p['output'].map(str).join(' ') : str(p['output']);
  return line({ kind: 'auth', icon: '●', text: p['is_authenticating'] === true ? 'authenticating' : 'auth status', tone: 'dim' }, oneLine(output));
}

/**
 * One rendering of `ev` for the session log, the feed and the activity line, or null when hidden. `'stream'`
 * (default): `message.delta` is the raw text and `message.completed` is hidden (the deltas already showed it);
 * `'skip'`: the reverse.
 */
export function eventLine(ev: AndoEvent, opts: { deltas?: 'stream' | 'skip' } = {}): EventLine | null {
  const p = ev.payload;
  const deltas = opts.deltas ?? 'stream';
  switch (ev.type) {
    case 'message.delta':
      return deltas === 'stream' ? { kind: 'agent', icon: '', text: str(p['text']), tone: 'text' } : null;
    case 'message.completed':
      return deltas === 'skip' ? { kind: 'agent', icon: '', text: str(p['text']), tone: 'text' } : null;
    case 'turn.started': {
      const images = (Array.isArray(p['attachments']) ? p['attachments'].map(obj) : []).map((a) => ({ name: str(a['name']), bytes: num(a['bytes']) ?? 0 }));
      const you: EventLine = { kind: 'you', icon: '›', text: oneLine(str(p['text'])), tone: 'text' };
      return images.length === 0 ? you : { ...you, attachments: images };
    }
    case 'tool.started':
      return toolStarted(p);
    case 'tool.completed':
      return p['is_error'] === true
        ? { kind: 'tool-result', icon: '↳', text: 'error', tone: 'failed' }
        : { kind: 'tool-result', icon: '↳', text: 'done', tone: 'dim' };
    case 'turn.completed':
      return turnCompleted(p);
    case 'turn.interrupted':
      return { kind: 'turn', icon: '■', text: 'turn interrupted', tone: 'waiting' };
    case 'input.requested':
      return inputRequested(p);
    case 'input.resolved': {
      const by = str(p['resolved_by']);
      return line({ kind: 'input', icon: '✔', text: 'input resolved', tone: 'dim' }, by === '' ? '' : `by ${by}`);
    }
    case 'input.invalidated':
      return line({ kind: 'input', icon: '✖', text: 'input invalidated', tone: 'dim' }, oneLine(str(p['reason'])));
    case 'progress.updated': {
      // Runtime warnings arrive as `{note}`; other progress (e.g. debug records) stays hidden.
      const note = oneLine(str(p['note']));
      return note === '' ? null : { kind: 'note', icon: '·', text: note, tone: 'dim' };
    }
    case 'runtime.initialized':
      return runtimeInitialized(p);
    case 'auth.status':
      return authStatus(p);
    case 'controller.acquired':
      return { kind: 'controller', icon: '●', text: `controller acquired by ${str(p['client']) || 'unknown client'}`, tone: 'dim' };
    case 'controller.released': {
      const client = str(p['client']);
      return { kind: 'controller', icon: '●', text: client === '' ? 'controller released' : `controller released by ${client}`, tone: 'dim' };
    }
    default: {
      const word = SESSION_WORDS[ev.type];
      return word === undefined ? null : sessionLine(ev, word);
    }
  }
}
