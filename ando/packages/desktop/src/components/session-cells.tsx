import type { InputRequest, SessionListItem } from '@ando/protocol';
import type { Activity } from '../model/activity.js';
import type { Tone } from '../model/event-line.js';
import { age, elapsed } from '../model/format.js';
import { stateClass, type StateClass } from '../model/snapshot.js';
import { cls } from './cls.js';
import { StateDot } from './StateDot.js';

/* Session row helpers shared by the Overview's sessions table and the Sessions tab's list. */

/** The class painting a theme `tone` (`text` is the default colour, so none). */
export function toneClass(tone: Tone): string | undefined {
  switch (tone) {
    case 'text':
      return undefined;
    case 'muted':
      return 'muted';
    case 'dim':
      return 'dim';
    case 'accent':
      return 'accent';
    default:
      return `state-${tone}`;
  }
}

/** Running and waiting sessions move (pulse, glow); the rest are still. */
export const isLiveState = (state: StateClass): boolean => state === 'running' || state === 'waiting';

/** Active (open tasks) and done (completed tasks) counts for the filter chips. */
export function sessionCounts(all: readonly SessionListItem[]): { active: number; done: number } {
  const done = all.filter((s) => s.task_status === 'completed').length;
  return { active: all.length - done, done };
}

export const turnsText = (n: number): string => `${n} ${n === 1 ? 'turn' : 'turns'}`;

/** The state dot (live while running or waiting) and the agent name. */
export function AgentCell({ item }: { item: SessionListItem }) {
  const state = stateClass(item);
  return (
    <>
      <StateDot state={state} live={isLiveState(state)} />
      {item.agent_name}
    </>
  );
}

/** The state word in the state colour. */
export function StateWord({ state }: { state: StateClass }) {
  return <span className={`state-${state}`}>{state}</span>;
}

/** The task, then ` · ` and the activity dim (waiting and failed in their colour), shimmering while `live`. */
export function TaskCell({ item, activity }: { item: SessionListItem; activity: Activity }) {
  const tone = activity.tone === 'text' || activity.tone === 'muted' ? 'dim' : toneClass(activity.tone);
  return (
    <>
      <span className="task">{item.task_objective}</span>
      <span className={cls('activity', tone, activity.live && 'shimmer', activity.live && 'is-live')}> · {activity.text}</span>
    </>
  );
}

/** A running session's turn timer (`m:ss`, in the running colour), else how long since it last changed. */
export function ageCell(item: SessionListItem, now: number): { text: string; className: string } {
  if (stateClass(item) === 'running') {
    const since = item.last_turn !== null && item.last_turn.ended_at === null ? item.last_turn.started_at : item.updated_at;
    return { text: elapsed(since, now), className: 'cell-age state-running' };
  }
  return { text: age(item.updated_at, now), className: 'cell-age' };
}

/** Pending requests by session id. */
export function requestsBySession(inbox: readonly InputRequest[]): Map<string, InputRequest[]> {
  const map = new Map<string, InputRequest[]>();
  for (const r of inbox) map.set(r.session_id, [...(map.get(r.session_id) ?? []), r]);
  return map;
}
