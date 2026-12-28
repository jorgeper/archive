import {
  AndoError,
  type ExecutionState,
  type InputRequest,
  type InputResponse,
  type SessionRecord,
} from '@ando/protocol';
import { Box, Static, useApp, useInput, useWindowSize } from 'ink';
import Spinner from 'ink-spinner';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { Client } from '../../client/connection.js';
import type { SessionShow } from '../../commands/session.js';
import { EventText } from '../follow.js';
import { makeTheme, type Theme } from '../theme.js';
import { BUSY_HINT, Composer } from './Composer.js';
import { InputPanel } from './InputPanel.js';
import { byAge, type PendingView, pendingReducer } from './pending.js';
import { parseComposerInput } from './slash.js';
import { Text } from '../dim.js';

export type AttachExit = 'detached' | 'stopped' | 'disconnected';

export type AttachAppProps = {
  client: Client;
  sessionId: string;
  /** The controller lease this client holds (from `control.acquire`). */
  leaseId: string;
  /** The `client` sent with `session.send` / `input.respond` (the server binds it to the connection). */
  clientName: string;
  /** Called once, just before the app exits. The lease is already released unless `disconnected`. */
  onExit: (reason: AttachExit) => void;
  /** Pending requests known at attach time (from `session.show`), shown at once. */
  initialPending?: InputRequest[];
  /** The session as of attach time (from `session.show`): the footer starts from it instead of waiting for a poll. */
  initialSession?: SessionRecord;
  /** Replay events after this seq first (default 0). */
  after?: number;
  color?: boolean;
  /** Aborting it detaches, like `/detach` (the command layer aborts it on stdin EOF). */
  signal?: AbortSignal;
};

type Line = { key: number; text: string };

const POLL_MS = 1000;
const BUSY: ReadonlySet<ExecutionState> = new Set<ExecutionState>(['running', 'waiting_for_input']);

const describeError = (err: unknown): string =>
  err instanceof AndoError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);

function helpLines(t: Theme): string[] {
  return [
    t.bold('commands'),
    `  ${t.key('/detach')}      leave; the session keeps running (also Ctrl-C, Ctrl-D)`,
    `  ${t.key('/interrupt')}   interrupt the running turn`,
    `  ${t.key('/stop')}        stop the session (asks y/N)`,
    `  ${t.key('/help')}        show this help`,
    `  ${t.key('//text')}       send a message that starts with "/"`,
    t.bold('keys'),
    `  ${t.key('Tab')}          switch focus between the input card and the composer`,
    `  ${t.key('permission')}   a allow · d deny · r allow+remember · m deny with a message`,
    `  ${t.key('question')}     ↑/↓ move · space toggle · enter confirm · o other (free text)`,
    `  ${t.key('Esc')}          leave the deny-message or free-text line`,
  ];
}

export function StopConfirm({ onAnswer, color }: { onAnswer: (yes: boolean) => void; color: boolean }): React.JSX.Element {
  const t = makeTheme(color);
  useInput((input, key) => {
    if (key.ctrl) return;
    onAnswer(input === 'y' || input === 'Y');
  });
  return <Text>{t.warn('stop the session? (y/N)')}</Text>;
}

/**
 * The interactive attach view: the event log, a card for the oldest pending input, the composer and a status
 * footer. Holds `leaseId` while mounted; `/detach`, Ctrl-C, Ctrl-D or `signal` release it and exit.
 */
export function AttachApp({
  client,
  sessionId,
  leaseId,
  clientName,
  onExit,
  initialPending = [],
  initialSession,
  after = 0,
  color = true,
  signal,
}: AttachAppProps): React.JSX.Element {
  const { exit } = useApp();
  const { columns } = useWindowSize();
  const t = makeTheme(color);
  const [view, dispatch] = useReducer(pendingReducer, undefined, (): PendingView => ({
    state: initialSession?.execution_state ?? null,
    model: initialSession?.model ?? '',
    seq: initialSession?.last_event_seq ?? 0,
    pending: [...initialPending].filter((r) => r.status === 'pending').sort(byAge),
    done: new Set<string>(),
  }));
  const [lines, setLines] = useState<Line[]>([]);
  const [partial, setPartial] = useState('');
  const [composerFocus, setComposerFocus] = useState(false);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  // Read at mount only: a resize or re-render must not resubscribe or re-render the log.
  const mount = useRef({ color, width: columns > 0 ? columns : 100, onExit });
  const out = useRef({ key: 0, tail: '' });
  const left = useRef(false);

  const appendText = useCallback((chunk: string): void => {
    if (chunk === '') return;
    const o = out.current;
    const parts = (o.tail + chunk).split('\n');
    o.tail = parts.pop() ?? '';
    setPartial(o.tail);
    if (parts.length > 0) setLines((prev) => [...prev, ...parts.map((text) => ({ key: o.key++, text }))]);
  }, []);
  /** Whole lines of our own (help, errors), added to the log above any open delta line. */
  const note = useCallback((...texts: string[]): void => {
    const o = out.current;
    setLines((prev) => [...prev, ...texts.map((text) => ({ key: o.key++, text }))]);
  }, []);

  const leave = useCallback(
    async (reason: AttachExit, stop = false): Promise<void> => {
      if (left.current) return;
      left.current = true;
      setLeaving(stop ? 'stopping…' : 'detaching…');
      if (stop) {
        try {
          await client.call('session.stop', { id: sessionId });
        } catch (err) {
          // Could not stop: stay attached and say why.
          left.current = false;
          setLeaving(null);
          note(makeTheme(mount.current.color).err(`stop failed: ${describeError(err)}`));
          return;
        }
      }
      if (reason !== 'disconnected') await client.call('control.release', { lease_id: leaseId }).catch(() => {});
      mount.current.onExit(reason);
      exit();
    },
    [client, sessionId, leaseId, exit, note],
  );
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  // Events → log and view.
  useEffect(() => {
    const text = new EventText({ color: mount.current.color, width: mount.current.width });
    let alive = true;
    let subscription: string | null = null;
    client
      .subscribe(
        sessionId,
        after,
        (ev) => {
          if (!alive) return;
          dispatch({ type: 'event', ev });
          appendText(text.next(ev));
        },
        () => {
          if (alive) void leaveRef.current('disconnected');
        },
      )
      .then((id) => {
        if (alive) subscription = id;
        else client.unsubscribe(id).catch(() => {});
      })
      .catch(() => {
        if (alive) void leaveRef.current('disconnected');
      });
    return () => {
      alive = false;
      if (subscription !== null) client.unsubscribe(subscription).catch(() => {});
    };
  }, [client, sessionId, after, appendText]);

  // State, model and pending inputs: poll the session once a second.
  useEffect(() => {
    let alive = true;
    const poll = (): void => {
      client
        .call<SessionShow>('session.show', { id: sessionId })
        .then((show) => {
          if (alive) dispatch({ type: 'show', show });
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

  // The command layer's EOF (or any external) detach.
  useEffect(() => {
    if (signal === undefined) return;
    const onAbort = (): void => void leaveRef.current('detached');
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    return () => signal.removeEventListener('abort', onAbort);
  }, [signal]);

  const card = view.pending[0];
  const cardTakesKeys = card !== undefined && card.kind !== 'auth';
  // A new card takes the keyboard back.
  useEffect(() => setComposerFocus(false), [card?.id]);
  const cardFocused = cardTakesKeys && !composerFocus && !confirmingStop && leaving === null;
  const composerFocused = !cardFocused && !confirmingStop && leaving === null;

  useInput((input, key) => {
    if (key.ctrl && (input === 'c' || input === 'd')) {
      void leaveRef.current('detached');
      return;
    }
    if (key.tab && cardTakesKeys && !confirmingStop) setComposerFocus((f) => !f);
  });

  const respond = (request: InputRequest, response: InputResponse): void => {
    dispatch({ type: 'answered', id: request.id });
    client.call('input.respond', { id: request.id, response, client: clientName, lease_id: leaseId }).catch((err: unknown) => {
      dispatch({ type: 'unanswered', id: request.id });
      note(t.err(`answer to ${request.id} failed: ${describeError(err)}`));
    });
  };

  const submit = (raw: string): void => {
    const cmd = parseComposerInput(raw);
    switch (cmd.kind) {
      case 'detach':
        void leave('detached');
        return;
      case 'help':
        note(...helpLines(t));
        return;
      case 'stop':
        setConfirmingStop(true);
        return;
      case 'interrupt':
        client.call('session.interrupt', { id: sessionId }).catch((err: unknown) => note(t.err(`interrupt failed: ${describeError(err)}`)));
        return;
      case 'message':
        if (cmd.text === '') return;
        client
          .call('session.send', { id: sessionId, text: cmd.text, client: clientName, lease_id: leaseId })
          .catch((err: unknown) => note(err instanceof AndoError && err.code === 'E_BUSY' ? t.warn(BUSY_HINT) : t.err(`send failed: ${describeError(err)}`)));
        return;
    }
  };

  const answerStop = (yes: boolean): void => {
    setConfirmingStop(false);
    if (yes) void leave('stopped', true);
    else note(t.dim('not stopped'));
  };

  const busy = view.state !== null && BUSY.has(view.state);
  const stateText =
    view.state === null
      ? t.dim('…')
      : view.state === 'failed' || view.state === 'recovery_required'
        ? t.err(view.state)
        : view.state === 'stopped'
          ? t.warn(view.state)
          : t.state(view.state);
  const pendingText = `${view.pending.length} pending`;
  return (
    <Box flexDirection="column">
      <Static items={lines}>{(l) => <Text key={l.key}>{l.text}</Text>}</Static>
      {partial === '' ? null : <Text>{partial}</Text>}
      <InputPanel pending={view.pending} onRespond={respond} focused={cardFocused} color={color} />
      {confirmingStop ? <StopConfirm onAnswer={answerStop} color={color} /> : null}
      {leaving !== null ? <Text>{t.dim(leaving)}</Text> : <Composer disabled={busy} onSubmit={submit} focus={composerFocused} color={color} />}
      <Text>
        {busy ? <Spinner type="dots" /> : null}
        {busy ? ' ' : ''}
        {stateText}
        {t.dim(` · ${view.model === '' ? '…' : view.model} · `)}
        {view.pending.length > 0 ? t.warn(pendingText) : t.dim(pendingText)}
        {t.dim(' · /help')}
      </Text>
    </Box>
  );
}
