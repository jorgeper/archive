import { type AndoEvent, AndoError } from '@ando/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProtocolClient, type Transport } from '@ando/client';

/** In-memory transport: `send` records lines; `emit` and `end` drive the client's callbacks. */
class FakeTransport implements Transport {
  readonly sent: string[] = [];
  closeCalls = 0;
  private frameCbs: Array<(frame: unknown) => void> = [];
  private closeCbs: Array<(reason: string) => void> = [];

  send(line: string): void {
    this.sent.push(line);
  }
  close(): void {
    this.closeCalls += 1;
  }
  onFrame(cb: (frame: unknown) => void): void {
    this.frameCbs.push(cb);
  }
  onClose(cb: (reason: string) => void): void {
    this.closeCbs.push(cb);
  }
  emit(frame: unknown): void {
    for (const cb of this.frameCbs) cb(frame);
  }
  end(reason: string): void {
    for (const cb of this.closeCbs) cb(reason);
  }
  /** The parsed `n`th line sent (each must be one `\n`-terminated JSON line). */
  frame(n: number): Record<string, unknown> {
    const line = this.sent[n];
    if (line === undefined) throw new Error(`no line ${n}`);
    expect(line.endsWith('\n')).toBe(true);
    return JSON.parse(line) as Record<string, unknown>;
  }
  lastId(): string {
    return String(this.frame(this.sent.length - 1)['id']);
  }
}

const HELLO_OK = { hello_ok: true, protocol: 1, server_version: '9.9.9', pid: 1 };

/** A client over a fake transport, already past the handshake. */
async function connected(): Promise<{ client: ProtocolClient; t: FakeTransport }> {
  const t = new FakeTransport();
  const client = new ProtocolClient(t);
  const done = client.handshake('t');
  t.emit(HELLO_OK);
  await done;
  return { client, t };
}

const event = (seq: number): AndoEvent =>
  ({ v: 1, seq, session_id: 's1', ts: '2026-11-09T00:00:00.000Z', type: 'session.created', payload: {} }) as unknown as AndoEvent;

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('ProtocolClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('handshakes: sends hello and resolves on hello_ok with the server version', async () => {
    const t = new FakeTransport();
    const client = new ProtocolClient(t);
    const done = client.handshake('t');
    expect(t.frame(0)).toEqual({ hello: 1, protocol: 1, client: 't' });
    t.emit(HELLO_OK);
    await done;
    expect(client.serverVersion).toBe('9.9.9');
  });

  it('rejects a protocol mismatch with E_PROTOCOL_VERSION and details {expected, received}', async () => {
    const t = new FakeTransport();
    const done = new ProtocolClient(t).handshake('t');
    t.emit({ ...HELLO_OK, protocol: 2 });
    const err = await done.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AndoError);
    expect(err).toMatchObject({ code: 'E_PROTOCOL_VERSION', details: { expected: 1, received: 2 } });
  });

  it('rejects an error first frame with the wire error code', async () => {
    const t = new FakeTransport();
    const done = new ProtocolClient(t).handshake('t');
    t.emit({ id: '?', ok: false, error: { code: 'E_PROTOCOL_VERSION', message: 'x' } });
    await expect(done).rejects.toMatchObject({ code: 'E_PROTOCOL_VERSION', message: 'x' });
  });

  it('times out the handshake with E_SERVER_UNAVAILABLE', async () => {
    vi.useFakeTimers();
    const t = new FakeTransport();
    const done = new ProtocolClient(t).handshake('t', 10);
    const settled = done.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    expect(await settled).toMatchObject({ code: 'E_SERVER_UNAVAILABLE', message: expect.stringContaining('timed out after 10 ms') });
  });

  it('matches responses by id and rebuilds AndoError with code, message, details, exitCode', async () => {
    const { client, t } = await connected();
    const a = client.call('session.show', { id: 'a' });
    const idA = t.lastId();
    const b = client.call('session.show', { id: 'b' });
    const idB = t.lastId();
    expect(t.frame(1)).toMatchObject({ method: 'session.show', params: { id: 'a' } });
    expect(idA).not.toBe(idB);
    t.emit({ id: idB, ok: false, error: { code: 'E_NOT_FOUND', message: 'no such session', details: { id: 'b' } } });
    t.emit({ id: idA, ok: true, result: { id: 'a' } });
    expect(await a).toEqual({ id: 'a' });
    const err = await b.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AndoError);
    expect(err).toMatchObject({ code: 'E_NOT_FOUND', message: 'no such session', details: { id: 'b' }, exitCode: 3 });
  });

  it('passes idempotency_key through', async () => {
    const { client, t } = await connected();
    void client.call('session.send', { id: 's1', text: 'hi' }, { idempotencyKey: 'k1' });
    void client.call('session.list', {});
    expect(t.frame(1)).toMatchObject({ method: 'session.send', idempotency_key: 'k1' });
    expect(t.frame(2)).not.toHaveProperty('idempotency_key');
  });

  it('buffers pushes that arrive before the subscribe response and delivers them in order, then live ones', async () => {
    const { client, t } = await connected();
    const seen: number[] = [];
    const sub = client.subscribe('s1', 0, (e) => seen.push(e.seq), () => {});
    const id = t.lastId();
    expect(t.frame(1)).toMatchObject({ method: 'observe.subscribe', params: { id: 's1', after: 0 } });
    t.emit({ push: 'event', subscription: 'sub-1', event: event(1) });
    t.emit({ push: 'event', subscription: 'sub-1', event: event(2) });
    expect(seen).toEqual([]);
    t.emit({ id, ok: true, result: { subscription: 'sub-1' } });
    expect(await sub).toBe('sub-1');
    expect(seen).toEqual([1, 2]);
    t.emit({ push: 'event', subscription: 'sub-1', event: event(3) });
    expect(seen).toEqual([1, 2, 3]);
  });

  it('ends a subscription on subscription.ended and stops delivering after unsubscribe', async () => {
    const { client, t } = await connected();
    const ends: string[] = [];
    const seenA: number[] = [];
    const a = client.subscribe('s1', 0, (e) => seenA.push(e.seq), (r) => ends.push(r));
    t.emit({ id: t.lastId(), ok: true, result: { subscription: 'sub-a' } });
    await a;
    t.emit({ push: 'subscription.ended', subscription: 'sub-a', reason: 'session_deleted' });
    t.emit({ push: 'event', subscription: 'sub-a', event: event(1) });
    expect(ends).toEqual(['session_deleted']);
    expect(seenA).toEqual([]);

    const changes: unknown[] = [];
    const seenB: number[] = [];
    const b = client.subscribeAll({ types: ['session.created'] }, { onEvent: (e) => seenB.push(e.seq), onChange: (c) => changes.push(c), onEnd: () => {} });
    expect(t.frame(t.sent.length - 1)).toMatchObject({ method: 'observe.subscribe_all', params: { types: ['session.created'] } });
    t.emit({ id: t.lastId(), ok: true, result: { subscription: 'sub-b' } });
    await b;
    t.emit({ push: 'change', subscription: 'sub-b', change: { kind: 'session', id: 's1' } });
    const off = client.unsubscribe('sub-b');
    expect(t.frame(t.sent.length - 1)).toMatchObject({ method: 'observe.unsubscribe', params: { subscription: 'sub-b' } });
    t.emit({ push: 'event', subscription: 'sub-b', event: event(4) });
    t.emit({ id: t.lastId(), ok: true, result: {} });
    await off;
    expect(changes).toEqual([{ kind: 'session', id: 's1' }]);
    expect(seenB).toEqual([]);
  });

  it('rejects pending calls and ends subscriptions with "connection closed" / "disconnected" on close', async () => {
    const { client, t } = await connected();
    const ends: string[] = [];
    const sub = client.subscribe('s1', 0, () => {}, (r) => ends.push(r));
    t.emit({ id: t.lastId(), ok: true, result: { subscription: 'sub-1' } });
    await sub;
    const pending = client.call('session.list', {});
    t.end('closed');
    await expect(pending).rejects.toMatchObject({ code: 'E_SERVER_UNAVAILABLE', message: 'connection closed' });
    expect(ends).toEqual(['disconnected']);

    // client.close() tears down the same way and closes the transport.
    const second = await connected();
    const ends2: string[] = [];
    const sub2 = second.client.subscribe('s1', 0, () => {}, (r) => ends2.push(r));
    second.t.emit({ id: second.t.lastId(), ok: true, result: { subscription: 'sub-2' } });
    await sub2;
    const pending2 = second.client.call('session.list', {});
    second.client.close();
    await expect(pending2).rejects.toMatchObject({ code: 'E_SERVER_UNAVAILABLE', message: 'connection closed' });
    expect(ends2).toEqual(['disconnected']);
    expect(second.t.closeCalls).toBe(1);
  });

  it('call() after close rejects with E_SERVER_UNAVAILABLE', async () => {
    const { client, t } = await connected();
    client.close();
    const sentBefore = t.sent.length;
    await expect(client.call('session.list', {})).rejects.toMatchObject({ code: 'E_SERVER_UNAVAILABLE' });
    expect(t.sent.length).toBe(sentBefore);
  });

  it('tolerates onClose firing more than once and after close()', async () => {
    const { client, t } = await connected();
    const ends: string[] = [];
    const sub = client.subscribe('s1', 0, () => {}, (r) => ends.push(r));
    t.emit({ id: t.lastId(), ok: true, result: { subscription: 'sub-1' } });
    await sub;
    client.close();
    t.end('closed');
    t.end('closed');
    await tick();
    expect(ends).toEqual(['disconnected']);
    expect(t.closeCalls).toBe(1);
    client.close();
    expect(t.closeCalls).toBe(1);
  });
});

describe('ProtocolClient.open', () => {
  it('handshakes with the given client name and closes the transport if the handshake fails', async () => {
    const t = new FakeTransport();
    const opening = ProtocolClient.open(t, { clientName: 'desktop' });
    expect(t.frame(0)).toMatchObject({ client: 'desktop' });
    t.emit({ id: '?', ok: false, error: { code: 'E_PROTOCOL_VERSION', message: 'x' } });
    await expect(opening).rejects.toMatchObject({ code: 'E_PROTOCOL_VERSION' });
    expect(t.closeCalls).toBe(1);
  });

  it('rejects the handshake when the transport closes before hello_ok', async () => {
    const t = new FakeTransport();
    const opening = ProtocolClient.open(t, { clientName: 'desktop' });
    t.end('closed');
    t.end('closed');
    await expect(opening).rejects.toMatchObject({ code: 'E_SERVER_UNAVAILABLE', message: 'connection closed before hello_ok' });
  });
});
