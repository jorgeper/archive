import type { ExecutionState, SessionListItem } from '@ando/protocol';
import type { SessionFilter } from './snapshot.js';

/** Sort groups (spec §4.1): needs-you, running, idle, ended, then completed tasks. */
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

/** A sorted copy, newest `updated_at` first within a group; `active` hides completed tasks, `done` shows only them. */
export function sortSessions(items: SessionListItem[], filter: SessionFilter): SessionListItem[] {
  const kept =
    filter === 'all' ? [...items] : items.filter((s) => (s.task_status === 'completed') === (filter === 'done'));
  return kept.sort((a, b) => groupOf(a) - groupOf(b) || (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
}
