import BetterSqlite3 from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { Database } from '../src/db/database.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import { SessionRepo } from '../src/sessions/repo.js';
import { withTmpHome } from './helpers/tmp-home.js';

const addSession = (db: Database, id: string, createdAt: string): void => {
  db.raw
    .prepare(
      `INSERT INTO sessions (id, agent_id, agent_name, agent_version, harness, task_objective, task_status,
        execution_state, workspace, model, permission_mode, created_at, updated_at)
       VALUES (?, 'a1', 'alpha', 1, 'claude', 'obj', 'open', 'idle', '/w', 'm', 'default', ?, ?)`,
    )
    .run(id, createdAt, createdAt);
};

const addTurn = (db: Database, id: string, sid: string, status: string, startedAt: string, endedAt: string | null, cost: number | null): void => {
  db.raw
    .prepare(`INSERT INTO turns (id, session_id, text, status, started_at, ended_at, cost_usd) VALUES (?, ?, 'x', ?, ?, ?, ?)`)
    .run(id, sid, status, startedAt, endedAt, cost);
};

describe('SessionRepo.listItems and idx_turns_session', () => {
  it('uses idx_turns_session for per-session turn lookups', async () => {
    await withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      const plan = (sql: string): string =>
        (db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('s1') as Array<{ detail: string }>).map((r) => r.detail).join('\n');
      expect(plan(`SELECT COUNT(*) FROM turns WHERE session_id = ?`)).toContain('idx_turns_session');
      expect(plan(`SELECT id FROM turns WHERE session_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`)).toContain(
        'idx_turns_session',
      );
      db.close();
    });
  });

  it('returns aggregates and last_turn (ties on started_at resolved by rowid)', async () => {
    await withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      addSession(db, 's1', '2026-01-01T00:00:01Z');
      addSession(db, 's2', '2026-01-01T00:00:02Z');
      addSession(db, 's3', '2026-01-01T00:00:03Z');
      addTurn(db, 't1', 's1', 'completed', '2026-01-01T01:00:00Z', '2026-01-01T01:00:05Z', 0.5);
      addTurn(db, 't2', 's1', 'running', '2026-01-01T02:00:00Z', null, null);
      // s2: two turns share a started_at; the later insert (higher rowid) wins.
      addTurn(db, 'tb', 's2', 'completed', '2026-01-01T03:00:00Z', '2026-01-01T03:00:01Z', 0.25);
      addTurn(db, 'ta', 's2', 'failed', '2026-01-01T03:00:00Z', '2026-01-01T03:00:02Z', 0.25);
      db.raw
        .prepare(
          `INSERT INTO input_requests (id, session_id, turn_id, kind, native_ref, status, prompt, created_at)
           VALUES ('r1', 's1', 't2', 'permission', 'n', 'pending', 'p', 't')`,
        )
        .run();
      const items = new SessionRepo(db).listItems();
      expect(items.map((i) => i.id)).toEqual(['s1', 's2', 's3']);
      expect(items.map((i) => [i.turn_count, i.cost_usd, i.pending_inputs])).toEqual([
        [2, 0.5, 1],
        [2, 0.5, 0],
        [0, 0, 0],
      ]);
      expect(items[0]!.last_turn).toEqual({ id: 't2', status: 'running', started_at: '2026-01-01T02:00:00Z', ended_at: null });
      expect(items[1]!.last_turn).toEqual({ id: 'ta', status: 'failed', started_at: '2026-01-01T03:00:00Z', ended_at: '2026-01-01T03:00:02Z' });
      expect(items[2]!.last_turn).toBeNull();
      db.close();
    });
  });

  it('adds the index to an existing database at the previous version', async () => {
    await withTmpHome((home) => {
      const prev = new BetterSqlite3(home.dbPath);
      // A version 2 database: everything before the index.
      for (const m of MIGRATIONS.slice(0, 2)) prev.exec(m.sql);
      prev.pragma('user_version = 2');
      const before = prev.prepare(`SELECT name FROM sqlite_master WHERE name = 'idx_turns_session'`).all();
      prev.close();
      expect(before).toEqual([]);
      const db = Database.open(home.dbPath);
      expect(db.userVersion()).toBe(MIGRATIONS.length);
      expect(db.raw.prepare(`SELECT name FROM sqlite_master WHERE name = 'idx_turns_session'`).all()).toEqual([{ name: 'idx_turns_session' }]);
      db.close();
    });
  });
});
