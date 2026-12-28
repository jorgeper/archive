import type { InputRequest, PermissionPrompt, SessionListItem } from '@ando/protocol';
import { duration } from '../format.js';
import { renderEvent } from '../render-event.js';
import type { TickerEntry } from './model.js';
import type { Token } from './theme.js';

/** What a session is doing right now: the board row's second line (§4.11). */
export type Activity = { text: string; token: Token };

/** Wide enough that the sidebar, not `renderEvent`, decides where the text is cut. */
const RENDER_WIDTH = 200;

function needsYou(request: InputRequest | undefined): string {
  if (request === undefined) return 'needs you';
  if (request.kind === 'permission') return `needs you · permission: ${(request.prompt as PermissionPrompt).tool_name}`;
  return `needs you · ${request.kind}`;
}

/** The first line of the session's latest tool start or message in its current turn, or `thinking`. */
function current(sessionId: string, recent: TickerEntry[]): string {
  for (let i = recent.length - 1; i >= 0; i--) {
    const { ev } = recent[i] as TickerEntry;
    if (ev.session_id !== sessionId) continue;
    if (ev.type === 'turn.started') break;
    if (ev.type !== 'tool.started' && !ev.type.startsWith('message.')) continue;
    const first = renderEvent(ev, { color: false, width: RENDER_WIDTH, deltas: 'skip' })?.split('\n')[0];
    if (first !== undefined && first !== '') return first;
  }
  return 'thinking';
}

/**
 * `item`'s activity from its pending `requests` and `recent` events across sessions (oldest first; the model's
 * `activity`, as the ticker hides tool starts and messages), at `now` (ms since the epoch).
 */
export function activityFor(item: SessionListItem, requests: InputRequest[], recent: TickerEntry[], now: number): Activity {
  const since = (iso: string): string => duration((now - Date.parse(iso)) / 1000);
  if (item.task_status === 'completed') return { text: 'done', token: 'dim' };
  if (requests.length > 0 || item.execution_state === 'waiting_for_input') return { text: needsYou(requests[0]), token: 'warn' };
  switch (item.execution_state) {
    case 'running': {
      const started = item.last_turn?.started_at;
      return { text: `${current(item.id, recent)}${started === undefined ? '' : ` · ${since(started)}`}`, token: 'muted' };
    }
    case 'failed':
    case 'recovery_required': {
      const reason = item.state_reason?.replace(/\s+/g, ' ').trim() ?? '';
      return { text: `failed · ${reason === '' ? 'see log' : reason}`, token: 'danger' };
    }
    case 'stopped':
    case 'interrupted':
      return { text: item.execution_state, token: 'dim' };
    case 'idle':
    case 'created': {
      const turn = item.last_turn;
      if (turn === null) return { text: 'new', token: 'dim' };
      return { text: turn.ended_at === null ? 'idle' : `idle · last turn ${since(turn.ended_at)} ago`, token: 'dim' };
    }
  }
}
