import { existsSync } from 'node:fs';
import path from 'node:path';
import { AndoError } from '@ando/protocol';
import BetterSqlite3 from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { backupDatabase } from '../src/db/backup.js';
import { Database } from '../src/db/database.js';
import { MIGRATIONS } from '../src/db/migrations.js';
import { withTmpHome } from './helpers/tmp-home.js';

const insertSession = (db: Database, id: string): void => {
  db.raw
    .prepare(
      `INSERT INTO sessions (id, agent_id, agent_name, agent_version, harness, task_objective, task_status,
        execution_state, workspace, model, permission_mode, created_at, updated_at)
       VALUES (?, 'a1', 'alpha', 1, 'claude', 'obj', 'open', 'idle', '/w', 'm', 'default', 't', 't')`,
    )
    .run(id);
};

const insertEvent = (db: Database, sessionId: string, seq: number): void => {
  db.raw
    .prepare(`INSERT INTO events (session_id, seq, id, ts, type, payload) VALUES (?, ?, ?, 't', 'x', '{}')`)
    .run(sessionId, seq, `e-${sessionId}-${seq}`);
};

const tableNames = (db: Database): string[] =>
  (db.raw.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all() as { name: string }[]).map(
    (r) => r.name,
  );

describe('Database', () => {
  it('migrates a fresh file and sets pragmas', async () => {
    await withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      expect(db.userVersion()).toBe(MIGRATIONS.length);
      expect(db.raw.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.raw.pragma('foreign_keys', { simple: true })).toBe(1);
      db.close();
    });
  });

  it('rejects events with an unknown session', async () => {
    await withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      expect(() => insertEvent(db, 'nope', 1)).toThrow();
      db.close();
    });
  });

  it('cascades session deletion to child tables', async () => {
    await withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      insertSession(db, 's1');
      insertEvent(db, 's1', 1);
      db.raw.prepare(`INSERT INTO session_snapshots (session_id, json) VALUES ('s1', '{}')`).run();
      db.raw
        .prepare(`INSERT INTO turns (id, session_id, text, status, started_at) VALUES ('t1', 's1', 'hi', 'running', 't')`)
        .run();
      db.raw
        .prepare(
          `INSERT INTO input_requests (id, session_id, turn_id, kind, native_ref, status, prompt, created_at)
           VALUES ('i1', 's1', 't1', 'q', 'n', 'pending', '{}', 't')`,
        )
        .run();
      db.raw
        .prepare(`INSERT INTO controller_leases (session_id, lease_id, client, acquired_at) VALUES ('s1', 'l1', 'c', 't')`)
        .run();
      db.raw.prepare(`DELETE FROM sessions WHERE id = 's1'`).run();
      for (const t of ['events', 'session_snapshots', 'turns', 'input_requests', 'controller_leases']) {
        const row = db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number };
        expect(row.n, t).toBe(0);
      }
      db.close();
    });
  });

  it('does not re-run migrations on reopen', async () => {
    await withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      insertSession(db, 's1');
      db.close();
      const again = Database.open(home.dbPath);
      expect(again.userVersion()).toBe(MIGRATIONS.length);
      const row = again.raw.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number };
      expect(row.n).toBe(1);
      again.close();
    });
  });

  it('upgrades a version 1 database: adds allow_shared_workspace defaulting to 0', async () => {
    await withTmpHome((home) => {
      const v1 = new BetterSqlite3(home.dbPath);
      v1.exec(MIGRATIONS[0]!.sql);
      v1.pragma('user_version = 1');
      v1.close();
      const db = Database.open(home.dbPath);
      expect(db.userVersion()).toBe(MIGRATIONS.length);
      insertSession(db, 's1');
      expect(db.raw.prepare(`SELECT allow_shared_workspace AS v FROM sessions WHERE id = 's1'`).get()).toEqual({ v: 0 });
      db.close();
    });
  });

  it('upgrades a version 3 database: turns gain an attachments column defaulting to []', async () => {
    await withTmpHome((home) => {
      const v3 = new BetterSqlite3(home.dbPath);
      for (const m of MIGRATIONS.slice(0, 3)) v3.exec(m.sql);
      v3.pragma('user_version = 3');
      v3.close();
      const db = Database.open(home.dbPath);
      expect(db.userVersion()).toBe(MIGRATIONS.length);
      insertSession(db, 's1');
      db.raw.prepare(`INSERT INTO turns (id, session_id, text, status, started_at) VALUES ('t1', 's1', 'hi', 'active', '2026-11-10T00:00:00.000Z')`).run();
      expect(db.raw.prepare(`SELECT attachments AS v FROM turns WHERE id = 't1'`).get()).toEqual({ v: '[]' });
      db.close();
    });
  });

  it('refuses a database whose schema is newer than the code', async () => {
    await withTmpHome((home) => {
      const newer = new BetterSqlite3(home.dbPath);
      newer.pragma(`user_version = ${MIGRATIONS.length + 5}`);
      newer.close();
      let err: unknown;
      try {
        Database.open(home.dbPath);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(AndoError);
      expect((err as AndoError).code).toBe('E_VALIDATION');
      expect((err as AndoError).message).toBe(
        `database schema ${MIGRATIONS.length + 5} is newer than this version of Ando (supports ${MIGRATIONS.length})`,
      );
      // Left untouched.
      const check = new BetterSqlite3(home.dbPath, { readonly: true });
      expect(check.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length + 5);
      check.close();
    });
  });

  it('backs up to a file that opens with the same tables', async () => {
    await withTmpHome(async (home) => {
      const db = Database.open(home.dbPath);
      insertSession(db, 's1');
      const dest = path.join(home.root, 'backup.db');
      await backupDatabase(db, dest);
      expect(existsSync(dest)).toBe(true);
      const copy = new BetterSqlite3(dest, { readonly: true });
      const names = (copy.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all() as {
        name: string;
      }[]).map((r) => r.name);
      expect(names).toEqual(tableNames(db));
      copy.close();
      db.close();
    });
  });

  it('rolls back a transaction that throws', async () => {
    await withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      expect(() =>
        db.transaction(() => {
          insertSession(db, 's1');
          throw new Error('boom');
        }),
      ).toThrow('boom');
      const row = db.raw.prepare(`SELECT COUNT(*) AS n FROM sessions`).get() as { n: number };
      expect(row.n).toBe(0);
      db.close();
    });
  });
});
