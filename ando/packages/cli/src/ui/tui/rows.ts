import type { ExecutionState, SessionListItem } from '@ando/protocol';
import { promptSummary } from '../../commands/input.js';
import { type Activity, activityFor } from './activity.js';
import { stateGlyph } from './glyphs.js';
import { clip } from './layout.js';
import type { Tab, TuiSnapshot } from './model.js';
import { rowWidth, type SidebarRow, type SidebarSegment } from './Sidebar.js';
import type { Token } from './theme.js';

/** The execution states the Agents tab counts as live sessions. */
const LIVE = new Set(['running', 'waiting_for_input', 'idle', 'created']);
/** Below this many terminal rows a board row is one line, the activity appended to the task (§4.11). */
export const COMPACT_ROWS = 30;
/** The narrowest sidebar that still shows a session's cost. */
const COST_COLUMNS = 36;

/** A one-line sidebar row of plain text. */
const plainRow = (id: string, text: string, dim = false): SidebarRow => ({ id, lines: [[{ text }]], ...(dim ? { dim } : {}) });

const STATE_TOKEN: Record<ExecutionState, Token> = {
  running: 'ok',
  waiting_for_input: 'warn',
  failed: 'danger',
  recovery_required: 'danger',
  idle: 'dim',
  created: 'dim',
  stopped: 'dim',
  interrupted: 'dim',
};

/** The narrowest head `fitActivity` cuts down to before it gives up keeping the tail. */
const MIN_HEAD = 4;
/** `text` clipped to `width`, keeping its last ` · ` part (the elapsed time, the tool asked about) whole when it can. */
function fitActivity(text: string, width: number): string {
  const cut = text.lastIndexOf(' · ');
  if ([...text].length <= width || cut < 0) return clip(text, width);
  const tail = text.slice(cut);
  const room = width - [...tail].length;
  return room < MIN_HEAD ? clip(text, width) : `${clip(text.slice(0, cut), room)}${tail}`;
}

/** The shortest task stub (ellipsis included) a compact row keeps beside its activity. */
const MIN_TASK = 4;
/** The fewest cells the activity must keep for a compact row to show a task stub at all. */
const MIN_COMPACT_ACTIVITY = 12;

/**
 * A compact row's task and activity in `room` cells, the activity first: it is what the row is for on a small
 * terminal. The task gets what is left, down to a stub, or is dropped when even a stub would starve the activity.
 */
function compactParts(task: string, activity: string, room: number): { task: string; activity: string } {
  const sep = ' · ';
  if ([...task].length + sep.length + [...activity].length <= room) return { task, activity: `${sep}${activity}` };
  const beside = room - sep.length - MIN_TASK;
  if (beside < MIN_COMPACT_ACTIVITY) return { task: '', activity: fitActivity(activity, room) };
  const shown = fitActivity(activity, Math.min([...activity].length, beside));
  return { task: clip(task, room - sep.length - [...shown].length), activity: `${sep}${shown}` };
}

/**
 * A board row (§4.11): the glyph in its state's token, the agent bold, the task muted and the cost dim at the right
 * edge; then the activity, indented two cells. `compact` folds the activity into the first line after the task,
 * keeping the activity over the task when the room is short (`compactParts`).
 */
function boardRow(x: SessionListItem, act: Activity, sidebarWidth: number, compact: boolean): SidebarRow {
  const width = rowWidth(sidebarWidth);
  const glyph = stateGlyph(x);
  const cost = sidebarWidth >= COST_COLUMNS ? ` $${x.cost_usd.toFixed(2)}` : '';
  const head = `${glyph} ${x.agent_name}  `;
  const room = Math.max(0, width - [...head].length - [...cost].length);
  const parts = compact ? compactParts(x.task_objective, act.text, room) : { task: clip(x.task_objective, room), activity: '' };
  const used = [...parts.task].length + [...parts.activity].length;
  const line: SidebarSegment[] = [
    { text: glyph, token: x.task_status === 'completed' ? 'dim' : STATE_TOKEN[x.execution_state] },
    { text: ' ' },
    { text: x.agent_name, bold: true },
    { text: '  ' },
    ...(parts.task === '' ? [] : [{ text: parts.task, token: 'muted' as const }]),
    ...(parts.activity === '' ? [] : [{ text: parts.activity, token: act.token }]),
    ...(cost === '' ? [] : [{ text: `${' '.repeat(Math.max(0, room - used))}${cost}`, token: 'dim' as const }]),
  ];
  const lines = compact ? [line] : [line, [{ text: '  ' }, { text: fitActivity(act.text, width - 2), token: act.token }]];
  return { id: x.id, lines, ...(x.task_status === 'completed' ? { dim: true } : {}) };
}

/** The sidebar rows of `tab`: the sessions board (§4.11), one-line rows for the other lists, none on the Server tab. */
export function rowsFor(tab: Tab, s: TuiSnapshot, sidebarWidth: number, now: number, compact: boolean): SidebarRow[] {
  switch (tab) {
    case 'sessions':
      return s.sessions.map((x) => boardRow(x, activityFor(x, s.inbox.filter((r) => r.session_id === x.id), s.activity, now), sidebarWidth, compact));
    case 'agents':
      return s.agents.map((a) => {
        const live = s.sessions.filter((x) => x.agent_id === a.id && LIVE.has(x.execution_state)).length;
        return plainRow(a.id, `${a.definition.name}  ${a.definition.model.default}  ${live}`);
      });
    case 'inbox':
      return s.inbox.map((r) => {
        const agent = s.sessions.find((x) => x.id === r.session_id)?.agent_name ?? r.session_id;
        return plainRow(r.id, `${r.kind === 'question' ? '?' : '◐'} ${agent} ${promptSummary(r)}`);
      });
    case 'skills':
      return s.skills.map((k) => plainRow(k.name, `${k.name}  ${k.sha256.slice(0, 7)}`));
    case 'mcp':
      return s.mcp.map((m) => plainRow(m.name, `${m.name}  ${m.definition.type}`));
    case 'server':
      return [];
  }
}
