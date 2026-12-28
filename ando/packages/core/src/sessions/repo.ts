import { AndoError, type SessionListItem, type SessionRecord, type SessionSnapshot, type TurnRecord } from '@ando/protocol';
import type { Database } from '../db/database.js';
import { nowIso } from '../time.js';

const COLUMNS = [
  'id',
  'agent_id',
  'agent_name',
  'agent_version',
  'harness',
  'task_objective',
  'task_status',
  'execution_state',
  'workspace',
  'model',
  'effort',
  'permission_mode',
  'runtime_session_id',
  'active_turn_id',
  'last_event_seq',
  'created_at',
  'updated_at',
  'state_reason',
] as const satisfies ReadonlyArray<keyof SessionRecord>;

type SqlValue = string | number | null;

/** `SessionRecord` columns only: the row also holds internal columns (e.g. `allow_shared_workspace`). */
const SELECT = `SELECT ${COLUMNS.join(', ')} FROM sessions`;

/** Thin SQL layer over the `sessions` and `session_snapshots` tables. */
export class SessionRepo {
  constructor(private readonly db: Database) {}

  insert(s: SessionRecord, snapshot: SessionSnapshot): void {
    this.db.transaction(() => {
      this.insertSession(s);
      this.insertSnapshot(s.id, snapshot);
    });
  }

  /** Row insert without its own transaction, for callers composing a larger one. */
  insertSession(s: SessionRecord): void {
    const placeholders = COLUMNS.map(() => '?').join(', ');
    this.db.raw
      .prepare(`INSERT INTO sessions (${COLUMNS.join(', ')}) VALUES (${placeholders})`)
      .run(...COLUMNS.map((c): SqlValue => s[c]));
  }

  /** Records the explicit `allow_shared_workspace` choice made at create; later sends honour it. */
  setAllowSharedWorkspace(id: string, allow: boolean): void {
    this.db.raw.prepare('UPDATE sessions SET allow_shared_workspace = ? WHERE id = ?').run(allow ? 1 : 0, id);
  }

  allowsSharedWorkspace(id: string): boolean {
    const row = this.db.raw.prepare('SELECT allow_shared_workspace AS v FROM sessions WHERE id = ?').get(id) as
      | { v: number }
      | undefined;
    if (row === undefined) throw new AndoError('E_NOT_FOUND', `Session not found: ${id}`, { session_id: id });
    return row.v === 1;
  }

  insertSnapshot(id: string, snapshot: SessionSnapshot): void {
    this.db.raw.prepare('INSERT INTO session_snapshots (session_id, json) VALUES (?, ?)').run(id, JSON.stringify(snapshot));
  }

  get(id: string): SessionRecord {
    const row = this.db.raw.prepare(`${SELECT} WHERE id = ?`).get(id) as SessionRecord | undefined;
    if (row === undefined) throw new AndoError('E_NOT_FOUND', `Session not found: ${id}`, { session_id: id });
    return row;
  }

  list(): SessionRecord[] {
    return this.db.raw.prepare(`${SELECT} ORDER BY created_at, id`).all() as SessionRecord[];
  }

  /** Sessions with turn aggregates, pending input count and the latest turn; same order as `list()`. */
  listItems(): SessionListItem[] {
    const cols = COLUMNS.map((c) => `s.${c}`).join(', ');
    const rows = this.db.raw
      .prepare(
        `SELECT ${cols},
           (SELECT COUNT(*) FROM turns t WHERE t.session_id = s.id) AS turn_count,
           (SELECT COALESCE(SUM(t.cost_usd), 0) FROM turns t WHERE t.session_id = s.id) AS cost_usd,
           (SELECT COUNT(*) FROM input_requests r WHERE r.session_id = s.id AND r.status = 'pending') AS pending_inputs,
           lt.id AS lt_id, lt.status AS lt_status, lt.started_at AS lt_started_at, lt.ended_at AS lt_ended_at
         FROM sessions s
         LEFT JOIN turns lt ON lt.rowid = (
           SELECT t.rowid FROM turns t WHERE t.session_id = s.id ORDER BY t.started_at DESC, t.rowid DESC LIMIT 1
         )
         ORDER BY s.created_at, s.id`,
      )
      .all() as Array<
      SessionRecord & {
        turn_count: number;
        cost_usd: number;
        pending_inputs: number;
        lt_id: string | null;
        lt_status: TurnRecord['status'] | null;
        lt_started_at: string | null;
        lt_ended_at: string | null;
      }
    >;
    return rows.map(({ lt_id, lt_status, lt_started_at, lt_ended_at, ...rest }) => ({
      ...rest,
      last_turn:
        lt_id === null || lt_status === null || lt_started_at === null
          ? null
          : { id: lt_id, status: lt_status, started_at: lt_started_at, ended_at: lt_ended_at },
    }));
  }

  /** Turns of one session, oldest first. */
  turns(sessionId: string): TurnRecord[] {
    const rows = this.db.raw
      .prepare(
        `SELECT id, session_id, text, attachments, status, started_at, ended_at, usage, cost_usd, error
         FROM turns WHERE session_id = ? ORDER BY started_at, rowid`,
      )
      .all(sessionId) as Array<Omit<TurnRecord, 'usage' | 'attachments'> & { usage: string | null; attachments: string }>;
    return rows.map((r) => ({
      ...r,
      attachments: JSON.parse(r.attachments) as TurnRecord['attachments'],
      usage: r.usage === null ? null : (JSON.parse(r.usage) as unknown),
    }));
  }

  update(id: string, patch: Partial<SessionRecord>): SessionRecord {
    const entries = Object.entries({ ...patch, updated_at: nowIso() }).filter(
      (e): e is [keyof SessionRecord & string, SqlValue] =>
        (COLUMNS as readonly string[]).includes(e[0]) && e[0] !== 'id' && e[1] !== undefined,
    );
    const sets = entries.map(([k]) => `${k} = ?`).join(', ');
    const info = this.db.raw.prepare(`UPDATE sessions SET ${sets} WHERE id = ?`).run(...entries.map(([, v]) => v), id);
    if (info.changes === 0) throw new AndoError('E_NOT_FOUND', `Session not found: ${id}`, { session_id: id });
    return this.get(id);
  }

  snapshot(id: string): SessionSnapshot {
    const row = this.db.raw.prepare('SELECT json FROM session_snapshots WHERE session_id = ?').get(id) as
      | { json: string }
      | undefined;
    if (row === undefined) throw new AndoError('E_NOT_FOUND', `Session not found: ${id}`, { session_id: id });
    return JSON.parse(row.json) as SessionSnapshot;
  }

  delete(id: string): void {
    this.db.raw.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  activeWritersOn(workspace: string): SessionRecord[] {
    return this.db.raw
      .prepare(
        `${SELECT} WHERE workspace = ? AND execution_state IN ('running', 'waiting_for_input') AND permission_mode <> 'plan' ORDER BY created_at, id`,
      )
      .all(workspace) as SessionRecord[];
  }
}
