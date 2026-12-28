import type { InputRequest, InputResponse, SessionListItem } from '@ando/protocol';
import { Box, measureElement, type DOMElement, useInput } from 'ink';
import Spinner from 'ink-spinner';
import { useEffect, useRef, useState } from 'react';
import { promptSummary } from '../../commands/input.js';
import { StopConfirm } from '../attach/AttachApp.js';
import { Composer } from '../attach/Composer.js';
import { InputPanel } from '../attach/InputPanel.js';
import { byAge } from '../attach/pending.js';
import { parseComposerInput } from '../attach/slash.js';
import { duration } from '../format.js';
import { shortId } from '../notable.js';
import { makeTheme } from '../theme.js';
import { LogViewport, renderLines } from './LogViewport.js';
import type { Focused, TuiModel } from './model.js';
import { Ribbon } from './Ribbon.js';
import { localTime, SessionInfo } from './SessionInfo.js';
import { Text } from '../dim.js';

export type SessionViewProps = {
  model: TuiModel;
  focused: Focused;
  item: SessionListItem;
  width: number;
  height: number;
  color: boolean;
  /** Whether the pane owns the keyboard (the detail has focus). */
  keyboard: boolean;
  /** The info view is showing (`I` asks `onInfo` to toggle it). */
  info: boolean;
  onInfo: (open: boolean) => void;
  /** Hand the keyboard back: `/detach` or Esc with nothing to cancel (no argument), or Tab without a card (`next`/`prev`). */
  onLeave: (to?: 'next' | 'prev') => void;
  /**
   * Where an action asked the keyboard to land (`Answer pending input`: the card; `Send a message`: the composer),
   * whichever had it before; `n` changes with each request. One made before this view mounted is not replayed.
   */
  land?: DetailLanding;
};

export type DetailLanding = { to: 'card' | 'composer'; n: number };

const HELP = '/interrupt cancel turn · /stop · /detach · //text sends "/text" · I info · Tab card/composer · PgUp/PgDn scroll · Esc back';
const READ_ONLY_HINT = 'read-only; detach the other client first';

/** When the active turn started: from the loaded turns, else from its `turn.started` event. */
function turnStart(f: Focused): string | null {
  const active = f.show?.session.active_turn_id ?? null;
  if (active === null) return null;
  return f.turns?.find((t) => t.id === active)?.started_at ?? [...f.events].reverse().find((e) => e.type === 'turn.started' && e.turn_id === active)?.ts ?? null;
}

const rowsOf = (el: DOMElement | null): number => (el === null ? 0 : measureElement(el).height);

/** The detail pane for a session: header, log viewport, the oldest pending card and the composer, or the info view. */
export function SessionView({ model, focused, item, width, height, color, keyboard, info, onInfo, onLeave, land }: SessionViewProps) {
  const t = makeTheme(color);
  const session = focused.show?.session ?? item;
  const state = session.execution_state;
  const busy = state === 'running';
  const pending = [...(focused.show?.pending_inputs ?? [])].filter((r) => r.status === 'pending').sort(byAge);
  const card = pending[0];
  const readOnly = focused.readOnly;

  const [scroll, setScroll] = useState({ follow: true, offset: 0 });
  const [draft, setDraft] = useState('');
  const [composerKey, setComposerKey] = useState(0);
  const [cardKeys, setCardKeys] = useState(true);
  const [editing, setEditing] = useState(false);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [headRows, setHeadRows] = useState(1);
  const [bottomRows, setBottomRows] = useState(1);
  const [now, setNow] = useState(() => Date.now());
  const headRef = useRef<DOMElement>(null);
  const bottomRef = useRef<DOMElement>(null);

  const startedAt = turnStart(focused);
  useEffect(() => {
    if (startedAt === null) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  useEffect(() => {
    if (info) model.background(model.loadTurns());
  }, [info, model]);
  // A new card takes the keyboard back.
  useEffect(() => setCardKeys(true), [card?.id]);
  // A landing request applies during render (React's adjust-state-on-prop-change), so no frame, and no text input's
  // key listener, has the keyboard on the other target first.
  const [landed, setLanded] = useState(land?.n);
  if (land !== undefined && land.n !== landed) {
    setLanded(land.n);
    setCardKeys(land.to === 'card');
  }
  // Clears what a shortcut key (`I`, `G`, ctrl-u/d) leaked into the composer (ink-text-input inserts any character).
  useEffect(() => setDraft(''), [composerKey, info]);
  useEffect(() => {
    const h = rowsOf(headRef.current);
    if (h > 0 && h !== headRows) setHeadRows(h);
    const b = rowsOf(bottomRef.current);
    if (b !== bottomRows) setBottomRows(b);
  });

  const cardTakesKeys = card !== undefined && card.kind !== 'auth' && readOnly === null;
  const cardFocused = keyboard && !info && cardTakesKeys && cardKeys && !confirmingStop;
  const composerFocused = keyboard && !info && !cardFocused && !confirmingStop;

  const logRows = Math.max(1, height - headRows - bottomRows);
  const total = renderLines(focused.events, width, color).length;
  const maxStart = Math.max(0, total - logRows);

  const scrollBy = (delta: number): void => {
    const from = scroll.follow ? maxStart : Math.min(scroll.offset, maxStart);
    const offset = Math.min(maxStart, Math.max(0, from + delta));
    setScroll({ follow: offset >= maxStart, offset });
  };
  const bumpComposer = (): void => setComposerKey((k) => k + 1);

  useInput(
    (input, key) => {
      if (confirmingStop) return;
      const page = Math.max(1, logRows - 1);
      const half = Math.max(1, Math.floor(logRows / 2));
      // Letter shortcuts only when the composer cannot take the message: a card (not in a text sub-mode) has the
      // keyboard, or the composer is disabled and empty. With an enabled composer they type.
      const free = (cardFocused && !editing) || (composerFocused && (busy || readOnly !== null) && draft === '');
      if (key.escape) {
        // The stop confirm (returned above) and a card's text sub-mode cancel first; the view stays.
        if (!(cardFocused && editing)) onLeave();
      } else if (key.tab) {
        if (cardTakesKeys) setCardKeys(!cardKeys);
        else onLeave(key.shift ? 'prev' : 'next');
      } else if (key.pageUp) scrollBy(-page);
      else if (key.pageDown) scrollBy(page);
      else if (key.end) setScroll({ follow: true, offset: 0 });
      else if (key.ctrl && (input === 'u' || input === 'd') && free) {
        scrollBy(input === 'u' ? -half : half);
        bumpComposer();
      } else if (input === 'G' && free) {
        setScroll({ follow: true, offset: 0 });
        bumpComposer();
      } else if (input === 'I' && free) onInfo(true);
    },
    { isActive: keyboard && !info },
  );
  useInput(
    (input, key) => {
      if (key.escape) onLeave();
      else if (input === 'I') onInfo(false);
    },
    { isActive: keyboard && info },
  );

  const respond = (request: InputRequest, response: InputResponse): void => model.background(model.respond(request, response));

  const submit = (raw: string): void => {
    const cmd = parseComposerInput(raw);
    switch (cmd.kind) {
      case 'detach':
        onLeave();
        return;
      case 'help':
        model.setMessage({ kind: 'ok', text: HELP });
        return;
      case 'stop':
        setConfirmingStop(true);
        return;
      case 'interrupt':
        model.background(model.interrupt());
        return;
      case 'message':
        if (cmd.text !== '') model.background(model.send(cmd.text));
        return;
    }
  };
  const answerStop = (yes: boolean): void => {
    setConfirmingStop(false);
    if (yes) model.background(model.stopSession());
    else model.setMessage({ kind: 'ok', text: 'not stopped' });
  };

  const stateText = state === 'failed' || state === 'recovery_required' ? t.err(state) : state === 'stopped' ? t.warn(state) : t.state(state);
  const spinning = state === 'running' || state === 'waiting_for_input';
  const pendingText = `${pending.length} pending`;
  const elapsed = startedAt === null ? null : duration((now - Date.parse(startedAt)) / 1000);
  const dot = t.dim(' · ');

  const header = (
    <Box ref={headRef} width={width} flexShrink={0} flexDirection="column">
      <Text wrap="wrap">
        {t.bold(shortId(session.id))}
        {dot}
        {session.agent_name}
        {dot}
        {spinning ? <Spinner type="dots" /> : null}
        {spinning ? ' ' : ''}
        {stateText}
        {elapsed === null ? '' : t.dim(` ${elapsed}`)}
        {dot}
        {session.model}
        {dot}
        {`$${item.cost_usd.toFixed(2)}`}
        {dot}
        {pending.length > 0 ? t.warn(pendingText) : t.dim(pendingText)}
        {readOnly === null ? '' : `${dot}${t.warn(`controlled by ${readOnly.client} since ${localTime(readOnly.since)}`)}`}
      </Text>
      {/* §5b: the brand ribbon moves only while a turn runs. */}
      <Ribbon width={width} active={busy} color={color} />
    </Box>
  );

  if (info) {
    return (
      <Box width={width} height={height} flexDirection="column" overflow="hidden">
        {header}
        <SessionInfo show={focused.show} turns={focused.turns} width={width} height={Math.max(1, height - headRows)} color={color} keyboard={keyboard} />
      </Box>
    );
  }

  const hint = readOnly !== null ? READ_ONLY_HINT : undefined;
  return (
    <Box width={width} height={height} flexDirection="column" overflow="hidden">
      {header}
      <LogViewport events={focused.events} width={width} height={logRows} color={color} follow={scroll.follow} offset={scroll.offset} onWheel={scrollBy} />
      <Box ref={bottomRef} flexDirection="column" flexShrink={0}>
        {readOnly !== null && card !== undefined ? (
          <Text wrap="truncate">{`${t.warn('◐')} ${promptSummary(card)}  ${t.dim(READ_ONLY_HINT)}`}</Text>
        ) : (
          <InputPanel pending={pending} onRespond={respond} focused={cardFocused} onEditing={setEditing} color={color} buttons />
        )}
        {confirmingStop ? <StopConfirm onAnswer={answerStop} color={color} /> : null}
        <Composer
          key={composerKey}
          disabled={busy || readOnly !== null}
          {...(hint === undefined ? {} : { busyHint: hint })}
          onSubmit={submit}
          onChange={setDraft}
          focus={composerFocused}
          color={color}
          sendButton
        />
      </Box>
    </Box>
  );
}
