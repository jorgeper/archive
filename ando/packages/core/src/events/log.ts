import { type AndoEvent, AndoError, type EventType, type RuntimeEvent, newId } from '@ando/protocol';
import type { Database } from '../db/database.js';
import { nowIso } from '../time.js';

export const DEFAULT_EVENT_PAGE = 1000;
export const MAX_EVENT_PAGE = 10000;
export const DEFAULT_RECENT = 50;
export const MAX_RECENT = 500;

type EventRow = {
  session_id: string;
  seq: number;
  id: string;
  turn_id: string | null;
  ts: string;
  type: EventType;
  payload: string;
  provider: string | null;
};

function fromRow(r: EventRow): AndoEvent {
  const ev: AndoEvent = {
    schema_version: 1,
    id: r.id,
    seq: r.seq,
    session_id: r.session_id,
    turn_id: r.turn_id,
    ts: r.ts,
    type: r.type,
    payload: JSON.parse(r.payload) as Record<string, unknown>,
  };
  if (r.provider !== null) ev.provider = JSON.parse(r.provider) as NonNullable<AndoEvent['provider']>;
  return ev;
}

/** Append-only per-session event log. `seq` is contiguous per session; subscribers see events only after commit. */
export class EventLog {
  private readonly subscribers = new Map<string, Set<(ev: AndoEvent) => void>>();

  private readonly globalSubscribers = new Set<(ev: AndoEvent) => void>();

  constructor(private readonly db: Database) {}

  append(sessionId: string, ev: RuntimeEvent): AndoEvent {
    return this.appendMany(sessionId, [ev])[0] as AndoEvent;
  }

  appendMany(sessionId: string, evs: RuntimeEvent[]): AndoEvent[] {
    if (evs.length === 0) return [];
    const written = this.db.transaction(() => {
      const row = this.db.raw.prepare('SELECT last_event_seq FROM sessions WHERE id = ?').get(sessionId) as
        | { last_event_seq: number }
        | undefined;
      if (row === undefined) throw new AndoError('E_NOT_FOUND', `Session not found: ${sessionId}`, { session_id: sessionId });
      const insert = this.db.raw.prepare(
        'INSERT INTO events (session_id, seq, id, turn_id, ts, type, payload, provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      let seq = row.last_event_seq;
      const out = evs.map((e): AndoEvent => {
        seq += 1;
        const ev: AndoEvent = {
          schema_version: 1,
          id: newId('evt'),
          seq,
          session_id: sessionId,
          turn_id: e.turn_id,
          ts: nowIso(),
          type: e.type,
          payload: e.payload,
        };
        if (e.provider !== undefined) ev.provider = e.provider;
        insert.run(
          sessionId,
          seq,
          ev.id,
          ev.turn_id,
          ev.ts,
          ev.type,
          JSON.stringify(ev.payload),
          ev.provider === undefined ? null : JSON.stringify(ev.provider),
        );
        return ev;
      });
      this.db.raw.prepare('UPDATE sessions SET last_event_seq = ? WHERE id = ?').run(seq, sessionId);
      this.db.afterCommit(() => this.publish(sessionId, out));
      return out;
    });
    return written;
  }

  list(sessionId: string, opts: { after?: number; limit?: number } = {}): AndoEvent[] {
    const after = opts.after ?? 0;
    const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_EVENT_PAGE, MAX_EVENT_PAGE));
    const rows = this.db.raw
      .prepare('SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(sessionId, after, limit) as EventRow[];
    return rows.map(fromRow);
  }

  /** The most recent event of `type` for the session, or null when none was recorded. */
  last(sessionId: string, type: EventType): AndoEvent | null {
    const row = this.db.raw
      .prepare('SELECT * FROM events WHERE session_id = ? AND type = ? ORDER BY seq DESC LIMIT 1')
      .get(sessionId, type) as EventRow | undefined;
    return row === undefined ? null : fromRow(row);
  }

  /** The newest events across all sessions (by commit order), oldest first. An empty `types` means no filter. */
  recent(opts: { limit?: number; types?: EventType[] } = {}): AndoEvent[] {
    const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_RECENT, MAX_RECENT));
    const types = opts.types ?? [];
    const where = types.length === 0 ? '' : `WHERE type IN (${types.map(() => '?').join(', ')})`;
    const rows = this.db.raw
      .prepare(`SELECT * FROM events ${where} ORDER BY rowid DESC LIMIT ?`)
      .all(...types, limit) as EventRow[];
    return rows.map(fromRow).reverse();
  }

  /** Every session's committed events, after the per-session subscribers of the same batch. */
  subscribeAll(fn: (ev: AndoEvent) => void): () => void {
    this.globalSubscribers.add(fn);
    return () => {
      this.globalSubscribers.delete(fn);
    };
  }

  subscribe(sessionId: string, fn: (ev: AndoEvent) => void): () => void {
    let set = this.subscribers.get(sessionId);
    if (set === undefined) {
      set = new Set();
      this.subscribers.set(sessionId, set);
    }
    set.add(fn);
    return () => {
      const current = this.subscribers.get(sessionId);
      if (current === undefined) return;
      current.delete(fn);
      if (current.size === 0) this.subscribers.delete(sessionId);
    };
  }

  private publish(sessionId: string, evs: AndoEvent[]): void {
    const sets = [this.subscribers.get(sessionId), this.globalSubscribers];
    for (const set of sets) {
      if (set === undefined) continue;
      for (const ev of evs) {
        for (const fn of [...set]) {
          try {
            fn(ev);
          } catch {
            // A misbehaving subscriber must never break the writer or other subscribers.
          }
        }
      }
    }
  }
}
