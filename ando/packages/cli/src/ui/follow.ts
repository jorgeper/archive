import type { AndoEvent } from '@ando/protocol';
import type { Client } from '../client/connection.js';
import { renderEvent, type RenderEventOptions } from './render-event.js';

/** Why following stopped. `detached` is the user leaving (Ctrl-C); the turn keeps running. */
export type DoneReason = 'turn_completed' | 'turn_interrupted' | 'session_ended' | 'disconnected' | 'detached';

/**
 * When following ends. With `turnId`: when that turn ends, at any seq (it may be in the replayed history, e.g. a
 * send replayed by `--request-id`). Without: on the first turn end past `afterSeq`. A session end counts only past
 * `afterSeq`, so an old one in the history never ends it. `onlyTurn` shows only `turnId`'s events (plus the
 * session end that stops the follow). `endAfterReplay` ends it once the replay is printed (a session that has no
 * worker will not produce live events).
 */
export type FollowStop = { afterSeq: number; turnId?: string; onlyTurn?: boolean; endAfterReplay?: boolean };

const SESSION_END = new Set<AndoEvent['type']>(['session.stopped', 'session.failed', 'session.recovery_required']);

export function isTerminal(ev: AndoEvent, stop: FollowStop): DoneReason | null {
  if (SESSION_END.has(ev.type)) return ev.seq > stop.afterSeq ? 'session_ended' : null;
  if (ev.type !== 'turn.completed' && ev.type !== 'turn.interrupted') return null;
  if (stop.turnId !== undefined ? ev.turn_id !== stop.turnId : ev.seq <= stop.afterSeq) return null;
  return ev.type === 'turn.completed' ? 'turn_completed' : 'turn_interrupted';
}

/**
 * Turns an event stream into terminal text: deltas are appended as they come (the line stays open), any other
 * event first closes an open line. `message.completed` prints only what the deltas did not (a runtime that sends
 * no deltas, or text added after them), so a reply is never lost nor printed twice.
 */
export class EventText {
  private streamed = '';
  private open = false;

  constructor(private readonly opts: Omit<RenderEventOptions, 'deltas'>) {}

  /** The text to append for `ev`: '' when hidden; ends in '\n' unless a delta left the line open. */
  next(ev: AndoEvent): string {
    if (ev.type === 'message.delta') {
      const text = renderEvent(ev, { ...this.opts, deltas: 'stream' }) ?? '';
      this.streamed += text;
      if (text !== '') this.open = !text.endsWith('\n');
      return text;
    }
    if (ev.type === 'message.completed') {
      const full = renderEvent(ev, { ...this.opts, deltas: 'skip' }) ?? '';
      const before = this.streamed;
      this.streamed = '';
      const rest = before === '' ? full : full.startsWith(before) ? full.slice(before.length) : '';
      const open = this.open;
      this.open = false;
      if (rest !== '') return rest.endsWith('\n') ? rest : `${rest}\n`;
      return open ? '\n' : '';
    }
    const line = renderEvent(ev, this.opts);
    const close = this.open ? '\n' : '';
    if (line === null) return '';
    this.open = false;
    return `${close}${line}\n`;
  }

  /** '\n' when a delta left the line open (call once at the end). */
  end(): string {
    const close = this.open ? '\n' : '';
    this.open = false;
    return close;
  }
}

/**
 * Subscribes to `sessionId` after `after`, hands each event to `onEvent` in seq order and resolves when `stop`
 * says the follow is over, the connection drops, or `signal` aborts (`detached`). Unsubscribes before resolving.
 */
export async function followEvents(
  client: Client,
  sessionId: string,
  after: number,
  stop: FollowStop,
  onEvent: (ev: AndoEvent) => void,
  signal?: AbortSignal,
): Promise<DoneReason> {
  let reason: DoneReason | null = null;
  let resolveDone: (r: DoneReason) => void = () => {};
  const done = new Promise<DoneReason>((resolve) => {
    resolveDone = resolve;
  });
  const finish = (r: DoneReason): void => {
    if (reason !== null) return;
    reason = r;
    resolveDone(r);
  };
  const subscription = await client.subscribe(
    sessionId,
    after,
    (ev) => {
      if (reason !== null) return;
      const r = isTerminal(ev, stop);
      if (stop.onlyTurn !== true || ev.turn_id === stop.turnId || r !== null) onEvent(ev);
      if (r !== null) finish(r);
    },
    () => finish('disconnected'),
  );
  if (stop.endAfterReplay === true) finish('session_ended');
  if (signal?.aborted === true) finish('detached');
  else signal?.addEventListener('abort', () => finish('detached'), { once: true });
  const r = await done;
  if (r !== 'disconnected') await client.unsubscribe(subscription).catch(() => {});
  return r;
}
