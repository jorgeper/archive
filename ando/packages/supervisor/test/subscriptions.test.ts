import { type AndoEvent, AndoError, type Push } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { ConnectionSubscriptions, REPLAY_PAGE, type SubscriptionSink, type SubscriptionSource } from '../src/subscriptions.js';

const LIMITS = { frames: 2000, bytes: 8 * 1024 * 1024 };

/** A sink that accepts everything and never applies backpressure. */
function eagerSink(sent: Push[], accept: () => boolean = () => true): SubscriptionSink {
  return {
    send: (p) => {
      if (!accept()) return false;
      sent.push(p);
      return true;
    },
    writable: () => true,
    waitWritable: () => Promise.resolve(),
    overflow: () => {
      throw new Error('unexpected overflow');
    },
  };
}

const ev = (seq: number): AndoEvent => ({
  schema_version: 1,
  id: `evt_${seq}`,
  seq,
  session_id: 'ses_a',
  turn_id: null,
  ts: '2026-11-07T00:00:00.000Z',
  type: 'message.delta',
  payload: {},
});

/** An in-memory log whose `list` can commit a new event mid-replay, as an async replay would see. */
function fakeSource(initial: number, duringList: (call: number, append: (n: number) => void, live: (e: AndoEvent) => void) => void) {
  const log = Array.from({ length: initial }, (_, i) => ev(i + 1));
  const listeners = new Set<(e: AndoEvent) => void>();
  let calls = 0;
  const live = (e: AndoEvent): void => {
    for (const fn of [...listeners]) fn(e);
  };
  const append = (n: number): void => {
    for (let i = 0; i < n; i++) {
      const e = ev(log.length + 1);
      log.push(e);
      live(e);
    }
  };
  const source = {
    repo: {
      get: (id: string) => {
        if (id !== 'ses_a') throw new AndoError('E_NOT_FOUND', 'nope');
        return {};
      },
    },
    changes: { subscribe: () => () => {} },
    events: {
      subscribeAll: () => () => {},
      list: (_id: string, opts: { after?: number; limit?: number }) => {
        calls += 1;
        const page = log.filter((e) => e.seq > (opts.after ?? 0)).slice(0, opts.limit ?? 1000);
        duringList(calls, append, live);
        return page;
      },
      subscribe: (_id: string, fn: (e: AndoEvent) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
  } as unknown as SubscriptionSource;
  return { source, append, listeners };
}

describe('ConnectionSubscriptions', () => {
  it('replays in pages and merges events committed mid-replay exactly once, in order', async () => {
    const { source, append } = fakeSource(REPLAY_PAGE * 2 + 3, (call, appendNow, live) => {
      if (call === 2) {
        appendNow(2); // committed while the replay is between pages
        live(ev(7)); // a stale duplicate must be ignored
      }
    });
    const sent: Push[] = [];
    const subs = new ConnectionSubscriptions(source, eagerSink(sent), LIMITS);
    const res = await subs.subscribe('ses_a', 0);
    append(1); // live after the switch to forwarding
    const seqs = sent.flatMap((p) => (p.push === 'event' ? [p.event.seq] : []));
    expect(seqs).toEqual(Array.from({ length: REPLAY_PAGE * 2 + 6 }, (_, i) => i + 1));
    expect(res.replayed).toBeGreaterThanOrEqual(REPLAY_PAGE * 2 + 3);
  });

  it('starts after the cursor, stops on unsubscribe, and refuses after closeAll', async () => {
    const { source, append, listeners } = fakeSource(5, () => {});
    const sent: Push[] = [];
    const subs = new ConnectionSubscriptions(source, eagerSink(sent), LIMITS);
    const { subscription, replayed } = await subs.subscribe('ses_a', 3);
    expect(replayed).toBe(2);
    subs.unsubscribe(subscription);
    expect(listeners.size).toBe(0);
    append(1);
    expect(sent.map((p) => (p.push === 'event' ? p.event.seq : 0))).toEqual([4, 5]);
    expect(() => subs.unsubscribe(subscription)).toThrow(AndoError);
    await expect(subs.subscribe('ses_missing', 0)).rejects.toThrow(/nope/);
    await subs.subscribe('ses_a', 0);
    subs.closeAll();
    expect(listeners.size).toBe(0);
    expect(subs.ids()).toEqual([]);
    await expect(subs.subscribe('ses_a', 0)).rejects.toThrow(AndoError);
  });

  it('stops replaying once send reports the connection gone', async () => {
    const { source } = fakeSource(10, () => {});
    let n = 0;
    const subs = new ConnectionSubscriptions(source, eagerSink([], () => ++n <= 3), LIMITS);
    expect((await subs.subscribe('ses_a', 0)).replayed).toBe(3);
    expect(n).toBe(4);
  });

  /** A sink with a controllable queue: `drain()` empties it and wakes a waiting replay. */
  function queuedSink(lowWater: number) {
    const sent: Push[] = [];
    let queued = 0;
    let waiter: (() => void) | null = null;
    let overflows = 0;
    const sink: SubscriptionSink = {
      send: (p) => {
        sent.push(p);
        queued += 1;
        return true;
      },
      writable: () => queued < lowWater,
      waitWritable: () => new Promise<void>((r) => (waiter = r)),
      overflow: () => (overflows += 1),
    };
    const drain = (): void => {
      queued = 0;
      const w = waiter;
      waiter = null;
      w?.();
    };
    return { sink, sent, drain, overflows: () => overflows, waiting: () => waiter !== null };
  }

  it('waits for the queue to drain between replayed frames, merging live events committed meanwhile', async () => {
    const { source, append } = fakeSource(30, () => {});
    const q = queuedSink(10);
    const subs = new ConnectionSubscriptions(source, q.sink, LIMITS);
    const done = subs.subscribe('ses_a', 0);
    let settled = false;
    void done.then(() => (settled = true));
    await Promise.resolve();
    expect(q.sent).toHaveLength(10);
    expect(q.waiting()).toBe(true);
    append(5); // committed while the replay is parked
    while (!settled) {
      q.drain();
      await new Promise((r) => setImmediate(r));
    }
    const res = await done;
    append(1);
    const seqs = q.sent.flatMap((p) => (p.push === 'event' ? [p.event.seq] : []));
    expect(seqs).toEqual(Array.from({ length: 36 }, (_, i) => i + 1));
    expect(res.replayed).toBe(35);
    expect(q.overflows()).toBe(0);
  });

  it('reports overflow when live events outgrow the buffer while the replay is parked', async () => {
    const { source, append } = fakeSource(20, () => {});
    const q = queuedSink(5);
    const subs = new ConnectionSubscriptions(source, q.sink, { frames: 8, bytes: LIMITS.bytes });
    const done = subs.subscribe('ses_a', 0);
    await Promise.resolve();
    expect(q.waiting()).toBe(true);
    append(8);
    expect(q.overflows()).toBe(0);
    append(1);
    expect(q.overflows()).toBe(1);
    subs.closeAll();
    q.drain();
    expect((await done).replayed).toBe(5);
  });
});
