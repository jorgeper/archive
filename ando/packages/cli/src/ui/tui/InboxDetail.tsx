import type { InputRequest, SessionListItem } from '@ando/protocol';
import { Box, useInput } from 'ink';
import { promptSummary } from '../../commands/input.js';
import { InputPanel } from '../attach/InputPanel.js';
import { NOTABLE_TYPES, shortId } from '../notable.js';
import { renderEvent } from '../render-event.js';
import { makeTheme } from '../theme.js';
import { DetailLines } from './DetailLines.js';
import { clip } from './layout.js';
import type { Focused, TuiModel } from './model.js';
import { Text } from '../dim.js';

export type InboxDetailProps = {
  model: TuiModel;
  request: InputRequest;
  session: SessionListItem | undefined;
  /** The focused session, once the selection settled on this request's session. */
  focused: Focused | null;
  width: number;
  color: boolean;
  /** Whether the pane owns the keyboard (the detail has focus). */
  keyboard: boolean;
  /** Esc hands the keyboard back (no argument); Tab moves it on (`next`, Shift-Tab `prev`). */
  onLeave: (to?: 'next' | 'prev') => void;
};

const CONTEXT_EVENTS = 10;
const READ_ONLY_HINT = 'read-only; detach the other client first';
const NOTABLE: ReadonlySet<string> = new Set(NOTABLE_TYPES);

/** The Inbox detail (§6.4): the session's last notable events above the request's card; answers go through `model.respond`. */
export function InboxDetail({ model, request, session, focused, width, color, keyboard, onLeave }: InboxDetailProps) {
  const t = makeTheme(color);
  const mine = focused !== null && focused.sessionId === request.session_id ? focused : null;
  const readOnly = mine?.readOnly ?? null;
  const context = (mine?.events ?? [])
    .filter((e) => NOTABLE.has(e.type))
    .slice(-CONTEXT_EVENTS)
    .flatMap((e) => {
      const first = renderEvent(e, { color: false, width, deltas: 'skip' })?.split('\n')[0];
      return first === undefined || first === '' ? [] : [clip(first, width)];
    });
  const cardKeys = keyboard && readOnly === null && request.kind !== 'auth';

  useInput((_input, key) => (key.tab ? onLeave(key.shift ? 'prev' : 'next') : key.escape ? onLeave() : undefined), { isActive: keyboard });

  return (
    <Box flexDirection="column" width={width}>
      <Text wrap="truncate">{`${t.bold(shortId(request.session_id))} ${session?.agent_name ?? ''} ${t.dim(session?.task_objective ?? '')}`}</Text>
      <DetailLines lines={context.length === 0 ? [] : [t.dim('context'), ...context]} />
      {readOnly !== null ? (
        <Text wrap="truncate">{`${t.warn('◐')} ${promptSummary(request)}  ${t.dim(READ_ONLY_HINT)}`}</Text>
      ) : (
        <InputPanel pending={[request]} onRespond={(r, response) => model.background(model.respond(r, response))} focused={cardKeys} color={color} buttons />
      )}
    </Box>
  );
}
