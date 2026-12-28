import type { ExecutionState, SessionListItem, SessionRecord } from '@ando/protocol';

const GLYPH: Record<ExecutionState, string> = {
  running: '●',
  waiting_for_input: '◐',
  idle: '○',
  created: '○',
  stopped: '■',
  interrupted: '■',
  failed: '✕',
  recovery_required: '✕',
};

/** §6.2: a completed task is `✓` whatever its state; otherwise the execution state's glyph. */
export function stateGlyph(s: Pick<SessionRecord, 'execution_state' | 'task_status'>): string {
  return s.task_status === 'completed' ? '✓' : GLYPH[s.execution_state];
}

/** Sort groups of §4.11: running, then resting, then ended; needs-you sits above all of them and completed tasks below. */
const GROUP: Record<ExecutionState, number> = {
  waiting_for_input: 0,
  running: 1,
  idle: 2,
  created: 2,
  interrupted: 2,
  stopped: 3,
  failed: 3,
  recovery_required: 3,
};
const NEEDS_YOU_GROUP = 0;
const COMPLETED_GROUP = 4;

const groupOf = (s: SessionListItem): number =>
  s.task_status === 'completed' ? COMPLETED_GROUP : s.pending_inputs > 0 ? NEEDS_YOU_GROUP : GROUP[s.execution_state];

/** A sorted copy (newest `updated_at` first within a group); `hideCompleted` drops completed tasks. */
export function sortSessions(items: SessionListItem[], hideCompleted: boolean): SessionListItem[] {
  const kept = hideCompleted ? items.filter((s) => s.task_status !== 'completed') : [...items];
  return kept.sort((a, b) => groupOf(a) - groupOf(b) || (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
}
