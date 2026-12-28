import type { TurnRecord } from '@ando/protocol';
import { Box, useInput } from 'ink';
import { useState } from 'react';
import { renderShow, type SessionShow } from '../../commands/session.js';
import { formatCost, formatMs } from '../render-event.js';
import { table } from '../table.js';
import { makeTheme, type Theme } from '../theme.js';
import { LineWindow, wrapAnsi } from './LogViewport.js';
import { tone } from './theme.js';
import { Text } from '../dim.js';

export type SessionInfoProps = {
  show: SessionShow | null;
  /** `session.turns`; null while loading. */
  turns: TurnRecord[] | null;
  width: number;
  height: number;
  color: boolean;
  /** Whether this view owns the keyboard (scrolling). */
  keyboard: boolean;
};

export const localTime = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toTimeString().slice(0, 8);
};

function turnsBlock(t: Theme, turns: TurnRecord[] | null): string {
  if (turns === null) return t.dim('loading turns…');
  if (turns.length === 0) return t.dim('no turns yet');
  const body = table(
    turns.map((x) => ({
      status: x.status,
      started: localTime(x.started_at),
      duration: x.ended_at === null ? '…' : formatMs(Date.parse(x.ended_at) - Date.parse(x.started_at)),
      cost: x.cost_usd === null ? '' : formatCost(x.cost_usd),
      error: x.error === null ? '' : x.error.replace(/\s+/g, ' '),
    })),
    [
      { key: 'status', header: 'STATUS' },
      { key: 'started', header: 'STARTED' },
      { key: 'duration', header: 'DURATION', align: 'right' },
      { key: 'cost', header: 'COST', align: 'right' },
      { key: 'error', header: 'ERROR' },
    ],
    { theme: t },
  );
  const total = turns.reduce((sum, x) => sum + (x.cost_usd ?? 0), 0);
  return `${body}\n${t.dim(`total ${formatCost(total)}`)}`;
}

/** What `ando session show` prints, then the turns table and the session total; wrapped to `width`. */
export function infoLines(show: SessionShow, turns: TurnRecord[] | null, color: boolean, width: number): string[] {
  const t = makeTheme(color);
  return `${renderShow({ theme: t }, show, width)}\n\n${t.bold('turns')}\n${turnsBlock(t, turns)}`.split('\n').flatMap((l) => wrapAnsi(l, width));
}

/** The info view (`I`): scrolls with PgUp/PgDn, ctrl-u/d and End/G. */
export function SessionInfo({ show, turns, width, height, color, keyboard }: SessionInfoProps) {
  const [top, setTop] = useState(0);
  const lines = show === null ? [] : infoLines(show, turns, color, width);
  const rows = Math.max(1, height - 1);
  const maxTop = Math.max(0, lines.length - rows);
  const start = Math.min(top, maxTop);
  useInput(
    (input, key) => {
      const step = key.pageUp || key.pageDown ? Math.max(1, rows - 1) : Math.max(1, Math.floor(rows / 2));
      if (key.pageUp || (key.ctrl && input === 'u')) setTop(Math.max(0, start - step));
      else if (key.pageDown || (key.ctrl && input === 'd')) setTop(Math.min(maxTop, start + step));
      else if (key.end || input === 'G') setTop(Number.POSITIVE_INFINITY); // clamped: stays at the bottom as the turns load
      else if (key.home) setTop(0);
    },
    { isActive: keyboard },
  );
  return (
    <Box width={width} height={height} flexDirection="column" overflow="hidden">
      <Box flexGrow={1} flexDirection="column">
        {show === null ? <Text {...tone(color, 'dim')}>loading…</Text> : <LineWindow lines={lines} start={start} rows={rows} width={width} />}
      </Box>
      <Text {...tone(color, 'dim')}>{'I back  PgUp/PgDn scroll'}</Text>
    </Box>
  );
}
