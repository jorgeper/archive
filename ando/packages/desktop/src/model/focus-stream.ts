import type { ProtocolClient } from '@ando/client';
import type { AndoEvent, SessionShowResult } from '@ando/protocol';

/** How far back the focused session's log starts. */
export const FOCUS_REPLAY = 200;

/**
 * The focused session's `observe.subscribe` (copied from the TUI): one at a time, replaced wholesale. Each `open`
 * supersedes the previous one, whose late results and events are dropped; events are delivered once each, in seq
 * order.
 */
export class FocusStream {
  private token = 0;
  private sub: string | null = null;
  private lastSeq = 0;

  constructor(private readonly onEvent: (ev: AndoEvent) => void) {}

  /** The last seq delivered (the resubscribe point after a reconnect); 0 before any. */
  get seq(): number {
    return this.lastSeq;
  }

  /** Stops delivery of the current stream (unsubscribing over `client` when given); `reset` also forgets the seq. */
  drop(client: ProtocolClient | null, opts: { reset: boolean }): void {
    this.token += 1;
    const sub = this.sub;
    this.sub = null;
    if (opts.reset) this.lastSeq = 0;
    if (sub !== null && client !== null) void client.unsubscribe(sub).catch(() => {});
  }

  /**
   * `session.show` (handed to `onShow`), then subscribes from `after` (null: `last_event_seq − 200`). Resolves
   * quietly when superseded meanwhile; rejects with the supervisor's error otherwise.
   */
  async open(client: ProtocolClient, sessionId: string, after: number | null, onShow: (show: SessionShowResult) => void): Promise<void> {
    this.drop(client, { reset: false });
    const token = this.token;
    try {
      const show = await client.call<SessionShowResult>('session.show', { id: sessionId });
      if (token !== this.token) return;
      onShow(show);
      const from = after ?? Math.max(0, show.session.last_event_seq - FOCUS_REPLAY);
      const sub = await client.subscribe(sessionId, from, (ev) => this.deliver(token, sessionId, ev), () => {});
      if (token !== this.token) {
        void client.unsubscribe(sub).catch(() => {});
        return;
      }
      this.sub = sub;
    } catch (err) {
      // A superseded open's failure is nobody's concern.
      if (token === this.token) throw err;
    }
  }

  private deliver(token: number, sessionId: string, ev: AndoEvent): void {
    if (token !== this.token || ev.session_id !== sessionId || ev.seq <= this.lastSeq) return;
    this.lastSeq = ev.seq;
    this.onEvent(ev);
  }
}
