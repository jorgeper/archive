import type { AndoApp } from '@ando/core';
import { type AndoEvent, AndoError, type EventType, type Push, newId } from '@ando/protocol';

export const REPLAY_PAGE = 500;

type Buffered = { ev: AndoEvent; bytes: number };

type Subscription = {
  readonly kind: 'session';
  readonly id: string;
  readonly sessionId: string;
  /** Highest seq handed to the connection; anything at or below it is a duplicate. */
  lastSeq: number;
  /** While true, live events are buffered instead of forwarded. */
  replaying: boolean;
  buffered: Buffered[];
  bufferedBytes: number;
  detach: () => void;
};

/** A server-wide subscription: every session's events (optionally filtered by type) plus every change. */
type GlobalSubscription = {
  readonly kind: 'global';
  readonly id: string;
  detach: () => void;
};

/** The `AndoApp` collaborators a subscription needs. */
export type SubscriptionSource = Pick<AndoApp, 'events' | 'repo' | 'changes'>;

/** The connection side of a subscription: an outbound queue with backpressure. */
export type SubscriptionSink = {
  /** Queues a push; false once the connection can no longer accept frames. */
  send(push: Push): boolean;
  /** True when the outbound queue is low enough to accept another replayed frame (or the connection is gone). */
  writable(): boolean;
  /** Resolves once `writable()` holds again. */
  waitWritable(): Promise<void>;
  /** The live buffer outgrew its limits during replay: the consumer cannot keep up. */
  overflow(): void;
};

/**
 * One connection's event subscriptions. Every event with `seq > after` is handed to the sink exactly once,
 * in increasing seq order: the live listener is attached before replay (buffering), replay reads pages
 * of 500 and waits for the outbound queue to drain between frames, then buffered events newer than the
 * replay are flushed and the subscription switches to direct forwarding.
 */
export class ConnectionSubscriptions {
  private readonly subs = new Map<string, Subscription | GlobalSubscription>();
  private closed = false;

  constructor(
    private readonly app: SubscriptionSource,
    private readonly sink: SubscriptionSink,
    private readonly limits: { frames: number; bytes: number },
  ) {}

  /** Resolves once the replay has been fully queued and the subscription is forwarding live events. */
  async subscribe(sessionId: string, after: number): Promise<{ subscription: string; replayed: number }> {
    if (this.closed) throw new AndoError('E_STATE', 'connection is closing');
    this.app.repo.get(sessionId);
    const sub: Subscription = {
      kind: 'session',
      id: newId('sub'),
      sessionId,
      lastSeq: after,
      replaying: true,
      buffered: [],
      bufferedBytes: 0,
      detach: () => {},
    };
    this.subs.set(sub.id, sub);
    sub.detach = this.app.events.subscribe(sessionId, (ev) => this.onLive(sub, ev));
    const result = (replayed: number): { subscription: string; replayed: number } => ({ subscription: sub.id, replayed });
    let replayed = 0;
    try {
      // The `{subscription, replayed}` response waits until this loop has caught up with live production.
      // While a turn keeps appending faster than the client drains, that can take a while; acceptable for a
      // local tool because turns end, and events keep streaming to the client in order meanwhile.
      for (;;) {
        const page = this.app.events.list(sessionId, { after: sub.lastSeq, limit: REPLAY_PAGE });
        let yielded = false;
        for (const ev of page) {
          if (!this.sink.writable()) {
            yielded = true;
            await this.sink.waitWritable();
          }
          if (!this.deliver(sub, ev)) return result(replayed);
          replayed += 1;
        }
        this.prune(sub);
        // Only a short page read with no await since is guaranteed to be the end of the log:
        // anything committed later is published after this point and forwarded directly.
        if (page.length < REPLAY_PAGE && !yielded) break;
      }
      sub.replaying = false;
      const buffered = sub.buffered;
      sub.buffered = [];
      sub.bufferedBytes = 0;
      for (const { ev } of buffered) if (!this.deliver(sub, ev)) break;
    } catch (err) {
      this.remove(sub);
      throw err;
    }
    return result(replayed);
  }

  /**
   * Forwards every session's live events (all of them when `types` is empty, otherwise only those types)
   * and every change. No replay and no seq bookkeeping: seqs are per session.
   */
  subscribeAll(types: EventType[] | undefined): { subscription: string } {
    if (this.closed) throw new AndoError('E_STATE', 'connection is closing');
    const wanted = types === undefined || types.length === 0 ? null : new Set<EventType>(types);
    const id = newId('sub');
    const sub: GlobalSubscription = { kind: 'global', id, detach: () => {} };
    this.subs.set(id, sub);
    const live = (push: Push): void => {
      if (this.subs.has(id) && !this.sink.send(push)) this.remove(sub);
    };
    const offEvents = this.app.events.subscribeAll((event) => {
      if (wanted === null || wanted.has(event.type)) live({ push: 'event', subscription: id, event });
    });
    const offChanges = this.app.changes.subscribe((change) => live({ push: 'change', subscription: id, change }));
    sub.detach = () => {
      offEvents();
      offChanges();
    };
    return { subscription: id };
  }

  unsubscribe(subscription: string): void {
    const sub = this.subs.get(subscription);
    if (sub === undefined) throw new AndoError('E_NOT_FOUND', `Subscription not found: ${subscription}`, { subscription });
    this.remove(sub);
  }

  ids(): string[] {
    return [...this.subs.keys()];
  }

  /** Detaches everything; later `subscribe` calls fail and in-flight replays stop. */
  closeAll(): void {
    this.closed = true;
    for (const sub of [...this.subs.values()]) this.remove(sub);
  }

  private onLive(sub: Subscription, ev: AndoEvent): void {
    if (!this.subs.has(sub.id)) return;
    if (!sub.replaying) {
      this.deliver(sub, ev);
      return;
    }
    if (ev.seq <= sub.lastSeq) return;
    const bytes = Buffer.byteLength(JSON.stringify(ev));
    sub.buffered.push({ ev, bytes });
    sub.bufferedBytes += bytes;
    if (sub.buffered.length > this.limits.frames || sub.bufferedBytes > this.limits.bytes) this.sink.overflow();
  }

  /** Drops buffered live events the replay has already delivered. */
  private prune(sub: Subscription): void {
    if (sub.buffered.length === 0) return;
    sub.buffered = sub.buffered.filter((b) => b.ev.seq > sub.lastSeq);
    sub.bufferedBytes = sub.buffered.reduce((n, b) => n + b.bytes, 0);
  }

  private deliver(sub: Subscription, ev: AndoEvent): boolean {
    if (!this.subs.has(sub.id)) return false;
    if (ev.seq <= sub.lastSeq) return true;
    if (!this.sink.send({ push: 'event', subscription: sub.id, event: ev })) return false;
    sub.lastSeq = ev.seq;
    return true;
  }

  private remove(sub: Subscription | GlobalSubscription): void {
    this.subs.delete(sub.id);
    if (sub.kind === 'session') {
      sub.buffered = [];
      sub.bufferedBytes = 0;
    }
    sub.detach();
  }
}
