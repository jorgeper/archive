import type { ExecutionState, InputRequest, SessionRecord } from '@ando/protocol';
import { Box, Static, Text, useApp, useInput, useWindowSize } from 'ink';
import Spinner from 'ink-spinner';
import { useEffect, useRef, useState } from 'react';
import type { Client } from '../client/connection.js';
import { type DoneReason, EventText, type FollowStop, followEvents } from './follow.js';
import { duration } from './format.js';
import { makeTheme } from './theme.js';

export type FollowViewProps = {
  client: Client;
  sessionId: string;
  /** Replay events after this seq first. */
  after: number;
  onDone: (reason: DoneReason) => void;
  /** When following ends (default: the first turn or session end after `after`). Read once, at mount. */
  stop?: FollowStop;
  color?: boolean;
};

type Line = { key: number; text: string };
type Status = { state: ExecutionState | null; turn: string | null; pending: number };

const POLL_MS = 1000;
const LIVE: ReadonlySet<ExecutionState> = new Set<ExecutionState>(['running', 'waiting_for_input']);

/**
 * Live view of a session: the event scrollback (deltas appended to the current line) above a status footer
 * (`state · turn · elapsed · pending inputs`). Ends — calling `onDone`, then exiting Ink — when `stop` says so or
 * the connection drops; Ctrl-C only detaches (the turn keeps running).
 */
export function FollowView({ client, sessionId, after, onDone, stop, color = true }: FollowViewProps): React.JSX.Element {
  const { exit } = useApp();
  const { columns } = useWindowSize();
  const theme = makeTheme(color);
  const [lines, setLines] = useState<Line[]>([]);
  const [partial, setPartial] = useState('');
  const [status, setStatus] = useState<Status>({ state: null, turn: null, pending: 0 });
  const [done, setDone] = useState<DoneReason | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const started = useRef(Date.now());
  // Read at mount only: a resize or a re-render must not resubscribe.
  const mount = useRef({ stop: stop ?? { afterSeq: after }, color, width: columns > 0 ? columns : 100, onDone });
  const detach = useRef(new AbortController());

  // Events → scrollback.
  useEffect(() => {
    const { stop: until, color: paint, width } = mount.current;
    const text = new EventText({ color: paint, width });
    const abort = new AbortController();
    detach.current = abort;
    let tail = '';
    let key = 0;
    const append = (chunk: string): void => {
      if (chunk === '') return;
      const parts = (tail + chunk).split('\n');
      tail = parts.pop() ?? '';
      setPartial(tail);
      if (parts.length > 0) setLines((prev) => [...prev, ...parts.map((t) => ({ key: key++, text: t }))]);
    };
    let unmounted = false;
    followEvents(client, sessionId, after, until, (ev) => append(text.next(ev)), abort.signal)
      .catch((): DoneReason => 'disconnected')
      .then((r) => {
        if (unmounted) return;
        append(text.end());
        setDone(r);
      });
    return () => {
      unmounted = true;
      abort.abort();
    };
  }, [client, sessionId, after]);

  // Footer status: poll the session once a second.
  useEffect(() => {
    let alive = true;
    const poll = (): void => {
      setNow(Date.now());
      client
        .call<{ session: SessionRecord; pending_inputs: InputRequest[] }>('session.show', { id: sessionId })
        .then((s) => {
          if (alive) setStatus({ state: s.session.execution_state, turn: s.session.active_turn_id, pending: s.pending_inputs.length });
        })
        .catch(() => {});
    };
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [client, sessionId]);

  useInput((input, key) => {
    if (key.ctrl && input === 'c') detach.current.abort();
  });

  useEffect(() => {
    if (done === null) return;
    mount.current.onDone(done);
    exit();
  }, [done, exit]);

  const elapsed = duration((now - started.current) / 1000);
  const pending = status.pending === 1 ? '1 pending input' : `${status.pending} pending inputs`;
  const live = status.state !== null && LIVE.has(status.state);
  let footer: React.JSX.Element | null = null;
  if (done === 'detached') {
    footer = <Text>{theme.warn(`still running; ando session observe ${sessionId} --follow to continue`)}</Text>;
  } else if (done === null) {
    footer = (
      <Text>
        {live ? <Spinner type="dots" /> : null}
        {live ? ' ' : ''}
        {theme.dim(`${status.state ?? '…'} · turn ${status.turn ?? 'none'} · ${elapsed} · `)}
        {status.pending > 0 ? theme.warn(pending) : theme.dim(pending)}
      </Text>
    );
  }
  return (
    <Box flexDirection="column">
      <Static items={lines}>{(l) => <Text key={l.key}>{l.text}</Text>}</Static>
      {partial === '' ? null : <Text>{partial}</Text>}
      {footer}
    </Box>
  );
}
