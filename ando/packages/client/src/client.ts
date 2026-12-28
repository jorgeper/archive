import { type AndoEvent, AndoError, type Change, type EventType, type Frame, type Push, PROTOCOL_VERSION, type Request } from '@ando/protocol';
import { closedError, errorFromWire, isObject } from './errors.js';
import type { Transport } from './transport.js';

export const DEFAULT_CONNECT_TIMEOUT_MS = 10000;

type Pending = { resolve: (v: unknown) => void; reject: (e: AndoError) => void };
type Subscription = { onEvent: (e: AndoEvent) => void; onChange?: (c: Change) => void; onEnd: (reason: string) => void };

const encodeLine = (f: Frame): string => `${JSON.stringify(f)}\n`;

/** In Node a pending handshake timer must not keep the process alive; browsers have no `unref`. */
const unref = (timer: unknown): void => (timer as { unref?: () => void }).unref?.();

/** NDJSON client of the supervisor over any `Transport`: request/response by id plus `observe.*` push subscriptions. */
export class ProtocolClient {
  private readonly pending = new Map<string, Pending>();
  private readonly subs = new Map<string, Subscription>();
  /** Pushes for subscriptions whose `observe.subscribe` response has not arrived yet, in arrival order. */
  private readonly early = new Map<string, Push[]>();
  private subscribesInFlight = 0;
  private next = 0;
  private closed = false;
  private onFirstFrame: ((f: unknown) => void) | null = null;
  /** Rejects the in-flight handshake when the connection goes away first. */
  private abortHandshake: (() => void) | null = null;
  private helloVersion = '';

  constructor(private readonly transport: Transport) {
    transport.onFrame((f) => this.onFrame(f));
    transport.onClose(() => this.teardown());
  }

  /** Wraps `transport` and completes the hello handshake; closes the transport if the handshake fails. */
  static async open(transport: Transport, opts: { clientName: string; timeoutMs?: number }): Promise<ProtocolClient> {
    const client = new ProtocolClient(transport);
    try {
      await client.handshake(opts.clientName, opts.timeoutMs);
    } catch (err) {
      client.close();
      throw err;
    }
    return client;
  }

  /** The supervisor's version from `hello_ok.server_version` ('' if it sent none). */
  get serverVersion(): string {
    return this.helloVersion;
  }

  /** Sends `{hello: 1, protocol: PROTOCOL_VERSION, client}` and resolves on a matching `hello_ok`. */
  handshake(clientName: string, timeoutMs: number = DEFAULT_CONNECT_TIMEOUT_MS): Promise<void> {
    if (this.closed) return Promise.reject(new AndoError('E_SERVER_UNAVAILABLE', 'connection closed before hello_ok'));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        settle();
        reject(new AndoError('E_SERVER_UNAVAILABLE', `supervisor handshake timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      unref(timer);
      const settle = (): void => {
        clearTimeout(timer);
        this.onFirstFrame = null;
        this.abortHandshake = null;
      };
      this.abortHandshake = () => {
        settle();
        reject(new AndoError('E_SERVER_UNAVAILABLE', 'connection closed before hello_ok'));
      };
      this.onFirstFrame = (f) => {
        settle();
        if (isObject(f) && f['hello_ok'] === true) {
          if (f['protocol'] === PROTOCOL_VERSION) {
            if (typeof f['server_version'] === 'string') this.helloVersion = f['server_version'];
            resolve();
          } else {
            reject(
              new AndoError('E_PROTOCOL_VERSION', `supervisor speaks protocol ${String(f['protocol'])}, expected ${PROTOCOL_VERSION}`, {
                expected: PROTOCOL_VERSION,
                received: f['protocol'],
              }),
            );
          }
        } else if (isObject(f) && f['ok'] === false) reject(errorFromWire(f['error']));
        else reject(new AndoError('E_PROTOCOL_VERSION', 'unexpected first frame from supervisor'));
      };
      this.transport.send(encodeLine({ hello: 1, protocol: PROTOCOL_VERSION, client: clientName }));
    });
  }

  call<T = unknown>(method: string, params: unknown, opts: { idempotencyKey?: string } = {}): Promise<T> {
    if (this.closed) return Promise.reject(closedError());
    const id = String(++this.next);
    const req: Request = opts.idempotencyKey === undefined
      ? { id, method, params }
      : { id, method, params, idempotency_key: opts.idempotencyKey };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (v) => resolve(v as T), reject });
      this.transport.send(encodeLine(req));
    });
  }

  /**
   * Subscribes to a session's events after `after`. The replay is pushed before the response arrives; those
   * pushes are buffered and handed to `onEvent` in order before this resolves. Returns the subscription id.
   */
  subscribe(
    sessionId: string,
    after: number,
    onEvent: (e: AndoEvent) => void,
    onEnd: (reason: string) => void,
  ): Promise<string> {
    return this.open('observe.subscribe', { id: sessionId, after }, { onEvent, onEnd });
  }

  /**
   * Subscribes to every session's live events (optionally only `types`) and to the change feed. Live only: no
   * replay (use `events.recent` for history). Returns the subscription id.
   */
  subscribeAll(
    opts: { types?: EventType[] },
    handlers: { onEvent: (e: AndoEvent) => void; onChange: (c: Change) => void; onEnd: (reason: string) => void },
  ): Promise<string> {
    const params = opts.types === undefined ? {} : { types: opts.types };
    return this.open('observe.subscribe_all', params, handlers);
  }

  /** Sends a subscribe request and registers `sub`; pushes that beat the response are buffered and delivered first. */
  private async open(method: string, params: unknown, sub: Subscription): Promise<string> {
    this.subscribesInFlight += 1;
    let subscription: string;
    try {
      const res = await this.call<{ subscription: string }>(method, params);
      subscription = res.subscription;
    } finally {
      this.subscribesInFlight -= 1;
    }
    const buffered = this.early.get(subscription) ?? [];
    this.early.delete(subscription);
    if (this.subscribesInFlight === 0) this.early.clear();
    if (this.closed) {
      sub.onEnd('disconnected');
      return subscription;
    }
    this.subs.set(subscription, sub);
    for (const push of buffered) this.deliver(subscription, sub, push);
    return subscription;
  }

  async unsubscribe(id: string): Promise<void> {
    // Stop delivering right away; anything still in flight for it is dropped.
    this.subs.delete(id);
    await this.call('observe.unsubscribe', { subscription: id });
  }

  close(): void {
    if (this.closed) return;
    this.transport.close();
    this.teardown();
  }

  /** `f` is whatever JSON the server sent; its shape is checked, not trusted. */
  private onFrame(f: unknown): void {
    if (this.onFirstFrame !== null) {
      this.onFirstFrame(f);
      return;
    }
    if (!isObject(f)) return;
    if (typeof f['push'] === 'string') {
      this.onPush(f as Push);
      return;
    }
    if (typeof f['id'] === 'string' && typeof f['ok'] === 'boolean') {
      const p = this.pending.get(f['id']);
      if (p === undefined) return;
      this.pending.delete(f['id']);
      if (f['ok']) p.resolve(f['result']);
      else p.reject(errorFromWire(f['error']));
    }
  }

  private onPush(push: Push): void {
    const sub = this.subs.get(push.subscription);
    if (sub !== undefined) {
      this.deliver(push.subscription, sub, push);
      return;
    }
    // Not ours yet: only worth keeping while some subscribe response is outstanding.
    if (this.subscribesInFlight === 0) return;
    const list = this.early.get(push.subscription);
    if (list === undefined) this.early.set(push.subscription, [push]);
    else list.push(push);
  }

  private deliver(id: string, sub: Subscription, push: Push): void {
    if (this.subs.get(id) !== sub) return;
    if (push.push === 'event') sub.onEvent(push.event);
    else if (push.push === 'change') sub.onChange?.(push.change);
    else if (push.push === 'subscription.ended') {
      this.subs.delete(id);
      sub.onEnd(push.reason);
    }
  }

  /**
   * Connection gone (transport closed, possibly more than once, or `close()`): fail an in-flight handshake, reject
   * every pending call and end every subscription. Idempotent.
   */
  private teardown(): void {
    if (this.closed) return;
    this.closed = true;
    this.abortHandshake?.();
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) p.reject(closedError());
    const subs = [...this.subs.values()];
    this.subs.clear();
    this.early.clear();
    for (const s of subs) s.onEnd('disconnected');
  }
}
