import { Box, Text } from 'ink';
import { renderEvent } from '../render-event.js';
import { shortId } from '../notable.js';
import { clip } from './layout.js';
import type { TickerEntry } from './model.js';
import { Clickable } from './mouse/ClickRegistry.js';
import { agentColor, tone } from './theme.js';

/** `dimmed`: faded behind an open popup. `onSession`: a click on a row, with its session's id. */
export type TickerProps = { entries: TickerEntry[]; rows: number; width: number; color: boolean; dimmed?: boolean; onSession?: (id: string) => void };

const AGENT_WIDTH = 12;
const localTime = (ts: string): string => {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '--:--:--' : d.toTimeString().slice(0, 8);
};

type Line = { key: string; time: string; agent: string; name: string; id: string; sessionId: string; text: string };

/** `HH:MM:SS agent shortId  <one-liner>` for the newest `rows` entries, newest at the bottom: time dim, agent in its colour, the id and text muted. */
export function Ticker({ entries, rows, width, color, dimmed = false, onSession }: TickerProps) {
  const lines: Line[] = [];
  for (const { ev, agent } of entries) {
    const time = localTime(ev.ts);
    const name = clip(agent, AGENT_WIDTH).padEnd(AGENT_WIDTH);
    const id = shortId(ev.session_id);
    const prefix = `${time} ${name} ${id}  `;
    const text = renderEvent(ev, { color: false, width: Math.max(20, width - prefix.length), deltas: 'skip' });
    const first = text?.split('\n')[0];
    if (first !== undefined && first !== '') lines.push({ key: `${ev.id}:${prefix}${first}`, time, agent, name, id, sessionId: ev.session_id, text: clip(first, Math.max(0, width - prefix.length)) });
  }
  const shown = lines.slice(-rows);
  return (
    <Box width={width} height={rows} flexDirection="column" overflow="hidden">
      {shown.map((l, i) => (
        <Clickable key={`${i}:${l.key}`} id={`ticker:${l.key}`} width={width} {...(onSession === undefined ? {} : { onClick: () => onSession(l.sessionId) })}>
          <Text wrap="truncate">
          <Text {...tone(color, 'dim')}>{l.time}</Text> <Text {...(color ? { color: agentColor(l.agent), ...(dimmed ? { dimColor: true } : {}) } : {})}>{l.name}</Text>{' '}
          <Text {...tone(color, 'muted', {}, dimmed)}>{l.id}</Text>
          {'  '}
          <Text {...tone(color, 'muted', {}, dimmed)}>{l.text}</Text>
          </Text>
        </Clickable>
      ))}
    </Box>
  );
}
