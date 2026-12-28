import type { InputRequest, PermissionPrompt, SessionListItem } from '@ando/protocol';
import { type Tone, eventLine } from './event-line.js';
import { age } from './format.js';
import type { FeedEntry } from './snapshot.js';

/** What a session is doing right now: the dim text after its task. `live` = shimmer (the turn is running). */
export type Activity = { text: string; tone: Tone; live: boolean };

function needsYou(request: InputRequest | undefined): string {
  if (request === undefined) return 'needs you';
  if (request.kind === 'permission') return `needs you · permission: ${(request.prompt as PermissionPrompt).tool_name}`;
  return `needs you · ${request.kind}`;
}

/** The first line of the session's latest tool start or message in its current turn, or `thinking`. */
function current(sessionId: string, recent: FeedEntry[]): string {
  for (let i = recent.length - 1; i >= 0; i--) {
    const { ev } = recent[i] as FeedEntry;
    if (ev.session_id !== sessionId) continue;
    if (ev.type === 'turn.started') break;
    if (ev.type !== 'tool.started' && !ev.type.startsWith('message.')) continue;
    const l = eventLine(ev, { deltas: 'skip' });
    if (l === null) continue;
    const text = [l.icon, l.text.split('\n')[0]?.trim() ?? '', l.detail ?? ''].filter((s) => s !== '').join(' ');
    if (text !== '') return text;
  }
  return 'thinking';
}

/**
 * `item`'s activity from its pending `requests` and `recent` events across sessions (oldest first; the model's
 * `activity`), at `now` (ms since the epoch).
 */
export function activityFor(item: SessionListItem, requests: InputRequest[], recent: FeedEntry[], now: number): Activity {
  if (item.task_status === 'completed') return { text: 'done', tone: 'dim', live: false };
  if (requests.length > 0 || item.execution_state === 'waiting_for_input') return { text: needsYou(requests[0]), tone: 'waiting', live: false };
  switch (item.execution_state) {
    case 'running':
      return { text: current(item.id, recent), tone: 'muted', live: true };
    case 'failed':
    case 'recovery_required': {
      const reason = item.state_reason?.replace(/\s+/g, ' ').trim() ?? '';
      return { text: `failed · ${reason === '' ? 'see log' : reason}`, tone: 'failed', live: false };
    }
    case 'stopped':
    case 'interrupted':
      return { text: item.execution_state, tone: 'dim', live: false };
    case 'idle':
    case 'created': {
      const turn = item.last_turn;
      if (turn === null) return { text: 'new', tone: 'dim', live: false };
      return { text: turn.ended_at === null ? 'idle' : `idle · last turn ${age(turn.ended_at, now)} ago`, tone: 'dim', live: false };
    }
  }
}
