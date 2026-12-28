import type { AndoEvent } from '@ando/protocol';
import { Box } from 'ink';
import { useRef } from 'react';
import { EventText } from '../follow.js';
import { Clickable } from './mouse/ClickRegistry.js';
import { paint } from './style.js';
import { Text } from '../dim.js';
import { GRUVBOX } from '../theme.js';

/** At most this many rendered lines are kept (the oldest drop first). */
export const MAX_LINES = 2000;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/y;
const RESET = '\u001b[0m';

/** `line` cut into rows of at most `width` columns; colour state carries across rows. No word breaking. */
export function wrapAnsi(line: string, width: number): string[] {
  const w = Math.max(1, width);
  const rows: string[] = [];
  let cur = '';
  let count = 0;
  let active = '';
  for (let i = 0; i < line.length; ) {
    ANSI.lastIndex = i;
    const m = ANSI.exec(line);
    if (m !== null) {
      cur += m[0];
      if (m[0].endsWith('m')) active = m[0] === RESET || m[0] === '\u001b[m' ? '' : active + m[0];
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(line.codePointAt(i) ?? 0);
    if (count === w) {
      rows.push(active === '' ? cur : cur + RESET);
      cur = active;
      count = 0;
    }
    cur += ch;
    count += 1;
    i += ch.length;
  }
  rows.push(cur);
  return rows;
}

let cached: { events: AndoEvent[]; width: number; color: boolean; lines: string[] } | null = null;

/**
 * The events as display lines: deltas are joined into one line that the next non-delta event closes, every line is
 * wrapped to `width`, and only the last 2000 lines are kept.
 */
export function renderLines(events: AndoEvent[], width: number, color: boolean): string[] {
  if (cached !== null && cached.events === events && cached.width === width && cached.color === color) return cached.lines;
  const text = new EventText({ color, width });
  let out = '';
  for (const ev of events) out += text.next(ev);
  out += text.end();
  const lines = (out === '' ? [] : out.replace(/\n$/, '').split('\n')).flatMap((l) => wrapAnsi(l, width)).slice(-MAX_LINES);
  cached = { events, width, color, lines };
  return lines;
}

export type LineWindowProps = { lines: readonly string[]; start: number; rows: number; width: number };

/** `rows` lines from `start`, each on its own row (blank lines keep their row). */
export function LineWindow({ lines, start, rows, width }: LineWindowProps) {
  return (
    <>
      {lines.slice(start, start + rows).map((l, i) => (
        <Box key={`${start + i}`} width={width} flexShrink={0}>
          <Text wrap="truncate">{l === '' ? ' ' : l}</Text>
        </Box>
      ))}
    </>
  );
}

export type LogViewportProps = {
  events: AndoEvent[];
  width: number;
  height: number;
  color: boolean;
  /** Show the last `height` lines. */
  follow: boolean;
  /** When not following: the index of the first line shown (clamped to the log). */
  offset: number;
  /** The wheel over the log: scroll by `dy` lines. */
  onWheel?: (dy: number) => void;
};

/** A window of the session log: the tail while following, else a window at `offset` with `↓ n new` for lines that arrived since. */
export function LogViewport({ events, width, height, color, follow, offset, onWheel }: LogViewportProps) {
  const lines = renderLines(events, width, color);
  const seen = useRef(lines.length);
  if (follow) seen.current = lines.length;
  const fresh = follow ? 0 : Math.max(0, lines.length - seen.current);
  const rows = Math.max(0, fresh > 0 ? height - 1 : height);
  const maxStart = Math.max(0, lines.length - rows);
  const start = follow ? maxStart : Math.min(Math.max(0, offset), maxStart);
  return (
    <Clickable id="log" {...(onWheel === undefined ? {} : { onWheel })} width={width} height={height} flexDirection="column" overflow="hidden">
      <LineWindow lines={lines} start={start} rows={rows} width={width} />
      {fresh > 0 ? <Text {...paint(color, { color: GRUVBOX.yellow })}>{`↓ ${fresh} new`}</Text> : null}
    </Clickable>
  );
}
