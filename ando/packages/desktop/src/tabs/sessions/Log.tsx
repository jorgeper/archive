import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { AndoEvent } from '@ando/protocol';
import { cls } from '../../components/cls.js';
import { Markdown } from '../../components/Markdown.js';
import { toneClass } from '../../components/session-cells.js';
import { type EventLine, eventLine } from '../../model/event-line.js';
import { clockTime } from '../../model/format.js';
import { formatBytes } from './attachments.js';
import { type MarkdownStyle, useSettings } from '../../settings.js';

/** One entry of the log: an agent paragraph (streamed deltas, then the completed message) or one event line. */
export type LogItem =
  | { kind: 'agent'; key: string; ts: string; text: string }
  | { kind: 'line'; key: string; ts: string; line: EventLine; result?: { text: string; error: boolean } };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** The first non-blank line of a tool result. */
const firstLine = (s: string): string => s.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
type Line = Extract<LogItem, { kind: 'line' }>;
const isToolLine = (i: LogItem | null | undefined): i is Line => i?.kind === 'line' && (i.line.kind === 'tool' || i.line.kind === 'edit');

/** The latest tool line still without a result, or -1. */
function lastWaitingTool(slots: ReadonlyArray<LogItem | null>): number {
  for (let i = slots.length - 1; i >= 0; i--) {
    const item = slots[i];
    if (isToolLine(item) && item.result === undefined) return i;
  }
  return -1;
}

/**
 * The session's events as log items. Consecutive `message.delta`s (hidden events between them do not count) fill one
 * agent paragraph. A message whose deltas resume after another line has several partial paragraphs; its
 * `message.completed` drops every partial paragraph of the turn and puts the whole text where the latest one was
 * (so nothing shows twice). A completed message with no deltas before it is its own paragraph. A `tool.completed`
 * appends its summary to its `tool.started` line by `tool_use_id` (without one: to the latest tool line still
 * waiting) and is not a line of its own. Everything else goes through `eventLine` (`stream`).
 */
export function logItems(events: readonly AndoEvent[]): LogItem[] {
  /** Dropped partial paragraphs leave a null, so the tool-line indexes stay valid. */
  const slots: Array<LogItem | null> = [];
  const tools = new Map<string, number>();
  /** The streamed paragraphs of the message under way (this turn), oldest first; the last one may still grow. */
  let partials: number[] = [];
  for (const ev of events) {
    const p = ev.payload;
    if (ev.type === 'message.delta') {
      const at = partials[partials.length - 1];
      const last = at === undefined ? undefined : slots[at];
      if (at !== undefined && at === slots.length - 1 && last?.kind === 'agent') slots[at] = { ...last, text: last.text + str(p['text']) };
      else {
        slots.push({ kind: 'agent', key: ev.id, ts: ev.ts, text: str(p['text']) });
        partials.push(slots.length - 1);
      }
      continue;
    }
    if (ev.type === 'message.completed') {
      const text = str(p['text']);
      const at = partials[partials.length - 1];
      const target = at === undefined ? undefined : slots[at];
      for (const i of partials.slice(0, -1)) slots[i] = null;
      if (at !== undefined && target?.kind === 'agent') slots[at] = { ...target, text };
      else slots.push({ kind: 'agent', key: ev.id, ts: ev.ts, text });
      partials = [];
      continue;
    }
    if (ev.type === 'tool.completed') {
      const id = str(p['tool_use_id']);
      const at = id === '' ? lastWaitingTool(slots) : (tools.get(id) ?? -1);
      const target = slots[at];
      if (isToolLine(target)) {
        const error = p['is_error'] === true;
        const summary = firstLine(str(p['summary']));
        slots[at] = { ...target, result: { text: summary === '' && error ? 'error' : summary, error } };
        continue;
      }
    }
    if (ev.type.startsWith('turn.')) partials = [];
    const line = eventLine(ev, { deltas: 'stream' });
    if (line === null) continue;
    slots.push({ kind: 'line', key: ev.id, ts: ev.ts, line });
    if (ev.type === 'tool.started' && str(p['tool_use_id']) !== '') tools.set(str(p['tool_use_id']), slots.length - 1);
  }
  return slots.filter((i): i is LogItem => i !== null);
}

/** One line; memoised, as the detail re-renders every second while a turn runs. */
const Item = memo(function Item({ item, markdown }: { item: LogItem; markdown: MarkdownStyle }) {
  const time = <span className="log__time dim">{clockTime(item.ts)}</span>;
  if (item.kind === 'agent')
    return (
      <div className="log__line">
        {time}
        <span className="log__agent">
          <Markdown text={item.text} style={markdown} />
        </span>
      </div>
    );
  const { line, result } = item;
  if (line.kind === 'you')
    return (
      <div className="log__line">
        {time}
        <span className="log__you accent">you</span>{' '}
        {line.attachments?.map((a, i) => (
          // Before the text, which the line's ellipsis may cut short.
          <span key={`${a.name}:${i}`} className="log__attachment dim" title={a.name}>
            🖼 {a.name} · {formatBytes(a.bytes)}
          </span>
        ))}
        <span className="log__text">{line.text}</span>
      </div>
    );
  return (
    <div className="log__line">
      {time}
      <span className={cls('log__text', toneClass(line.tone))}>{[line.icon, line.text].filter((s) => s !== '').join(' ')}</span>
      {line.detail !== undefined && <span className="log__detail dim"> {line.detail}</span>}
      {result !== undefined && result.text !== '' && <span className={cls('log__result', result.error ? 'state-failed' : 'dim')}> {result.text}</span>}
    </div>
  );
});

/** Within this many px of the end counts as at the bottom. */
const SLACK = 4;

/**
 * The session log, 11px mono: each line's time dim, `you` in the accent, the agent's text, tool lines `⚙ Tool args`
 * with their results dim (errors in the failed colour), edits `+n −m`. It follows the bottom while scrolled there;
 * scrolled up it stays put and offers `↓ n new` (a click follows again). PgUp/PgDn page, Home/End jump (End follows).
 * `thinking` adds a shimmering `thinking…` line while the turn runs (still when `reduced`).
 */
export function Log({ events, thinking = false, reduced = false }: { events: readonly AndoEvent[]; thinking?: boolean; reduced?: boolean }) {
  const items = useMemo(() => logItems(events), [events]);
  const { markdown } = useSettings();
  const ref = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const count = useRef(items.length);
  const [unseen, setUnseen] = useState(0);
  const last = items[items.length - 1];
  const signature = `${items.length}:${last?.kind === 'agent' ? last.text.length : ''}:${thinking}`;

  const toBottom = (): void => {
    const el = ref.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  };
  /** Reads where the scroll is: at the bottom it follows (and nothing is unseen). */
  const check = (): void => {
    const el = ref.current;
    if (el === null) return;
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= SLACK;
    if (follow.current) setUnseen(0);
  };

  useLayoutEffect(() => {
    const added = items.length - count.current;
    count.current = items.length;
    if (follow.current) toBottom();
    else if (added > 0) setUnseen((n) => n + added);
    // The signature covers the item count, a growing paragraph and the thinking line.
  }, [signature]);

  const jump = (): void => {
    follow.current = true;
    setUnseen(0);
    toBottom();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const el = ref.current;
    if (el === null || e.metaKey || e.ctrlKey || e.altKey) return;
    const page = el.clientHeight * 0.9;
    switch (e.key) {
      case 'PageUp':
        el.scrollTop = Math.max(0, el.scrollTop - page);
        break;
      case 'PageDown':
        el.scrollTop = el.scrollTop + page;
        break;
      case 'Home':
        el.scrollTop = 0;
        break;
      case 'End':
        e.preventDefault();
        return jump();
      default:
        return;
    }
    e.preventDefault();
    check();
  };

  return (
    <div className="log-wrap">
      <div className="log" ref={ref} role="log" aria-label="Session log" tabIndex={0} onScroll={check} onKeyDown={onKeyDown}>
        {items.map((item) => (
          <Item key={item.key} item={item} markdown={markdown} />
        ))}
        {thinking && (
          <div className="log__line">
            <span className={cls('log__thinking', 'dim', 'shimmer', !reduced && 'is-live')}>thinking…</span>
          </div>
        )}
      </div>
      {unseen > 0 && (
        <button type="button" className="log__pill" onClick={jump}>
          ↓ {unseen} new
        </button>
      )}
    </div>
  );
}
