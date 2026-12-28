import type { AgentRecord, SessionListItem } from '@ando/protocol';
import { Box, useInput } from 'ink';
import { useState } from 'react';
import { keyValues, list } from '../format.js';
import { makeTheme } from '../theme.js';
import { DetailLines } from './DetailLines.js';
import type { MemoryEntry, TuiModel } from './model.js';
import { Text } from '../dim.js';

export type AgentDetailProps = {
  model: TuiModel;
  agent: AgentRecord;
  sessions: SessionListItem[];
  /** Null until the selection settles and `memory.list` answers. */
  memory: MemoryEntry[] | null;
  height: number;
  color: boolean;
  keyboard: boolean;
  /** Esc hands the keyboard back (no argument); Tab moves it on (`next`, Shift-Tab `prev`). */
  onLeave: (to?: 'next' | 'prev') => void;
};

/** `running 1 · idle 2` (empty when there are none). */
function countsByState(sessions: SessionListItem[]): string {
  const counts = new Map<string, number>();
  for (const s of sessions) counts.set(s.execution_state, (counts.get(s.execution_state) ?? 0) + 1);
  return [...counts].map(([state, n]) => `${state} ${n}`).join(' · ');
}

/** The Agents tab detail: definition fields, its sessions, and memory keys (↑/↓ move, Enter reads one, Esc back). */
export function AgentDetail({ model, agent, sessions, memory, height, color, keyboard, onLeave }: AgentDetailProps) {
  const t = makeTheme(color);
  const d = agent.definition;
  const mine = sessions.filter((s) => s.agent_id === agent.id);
  const [cursor, setCursor] = useState(0);
  const [reading, setReading] = useState<{ key: string; content: string } | null>(null);
  const counts = countsByState(mine);
  const entries = memory ?? [];
  const at = Math.min(cursor, Math.max(0, entries.length - 1));

  useInput(
    (_input, key) => {
      if (key.tab) onLeave(key.shift ? 'prev' : 'next');
      else if (key.escape) {
        if (reading !== null) setReading(null);
        else onLeave();
      } else if (reading !== null) return;
      else if (key.upArrow) setCursor(Math.max(0, at - 1));
      else if (key.downArrow) setCursor(Math.min(entries.length - 1, at + 1));
      else if (key.return) {
        const entry = entries[at];
        if (entry !== undefined) model.background(model.readMemory(agent.id, entry.key).then((r) => r !== null && setReading({ key: entry.key, content: r.content })));
      }
    },
    { isActive: keyboard },
  );

  const pairs: Array<[string, string]> = [
    ['name', d.name],
    ['description', d.description === '' ? t.dim('none') : d.description],
    ['model', d.model.default],
    ['permissions', d.permissions.mode],
    ['workspace', d.workspace.default ?? t.dim('none')],
    ['skills', list(d.skills, t.dim('none'))],
    ['mcp', list(d.mcp_servers, t.dim('none'))],
    ['sessions', counts === '' ? t.dim('none') : counts],
    ['cost', `$${mine.reduce((sum, s) => sum + s.cost_usd, 0).toFixed(2)}`],
  ];
  const head = keyValues(t, pairs).split('\n');
  const room = Math.max(1, height - head.length - 2);
  const start = Math.min(Math.max(0, at - room + 1), Math.max(0, entries.length - room));

  if (reading !== null) {
    return (
      <Box flexDirection="column">
        <Text wrap="truncate">{t.bold(`memory ${reading.key}`)}</Text>
        <DetailLines lines={reading.content.split('\n').slice(0, Math.max(1, height - 1))} />
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      <DetailLines lines={head} />
      <Text>{t.bold('memory')}</Text>
      {memory !== null && entries.length === 0 ? <Text>{t.dim('none')}</Text> : null}
      {entries.slice(start, start + room).map((e, i) => (
        <Text key={e.key} wrap="truncate">
          {start + i === at && keyboard ? t.brand('› ') : '  '}
          {e.key}
          {t.dim(`  rev ${e.revision} · ${e.bytes} bytes`)}
        </Text>
      ))}
    </Box>
  );
}
