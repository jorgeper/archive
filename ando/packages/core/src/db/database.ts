import { AndoError } from '@ando/protocol';
import BetterSqlite3 from 'better-sqlite3';
import { MIGRATIONS } from './migrations.js';

export class Database {
  /** One callback list per open `transaction()` frame; inner frames merge into their parent on success. */
  private readonly commitFrames: Array<Array<() => void>> = [];

  private constructor(readonly raw: BetterSqlite3.Database) {}

  static open(path: string): Database {
    const raw = new BetterSqlite3(path);
    try {
      raw.pragma('busy_timeout = 5000');
      const current = raw.pragma('user_version', { simple: true }) as number;
      const latest = MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0);
      if (current > latest) {
        // A newer Ando migrated this file; running older code against it could corrupt it.
        throw new AndoError('E_VALIDATION', `database schema ${current} is newer than this version of Ando (supports ${latest})`, {
          user_version: current,
          supported: latest,
        });
      }
      raw.pragma('journal_mode = WAL');
      raw.pragma('foreign_keys = ON');
      for (const m of MIGRATIONS) {
        if (m.version <= current) continue;
        raw.transaction(() => {
          raw.exec(m.sql);
          raw.pragma(`user_version = ${m.version}`);
        })();
      }
    } catch (err) {
      raw.close();
      throw err;
    }
    return new Database(raw);
  }

  /** Runs `fn` in a transaction (a savepoint when nested); `afterCommit` callbacks run once the outermost commits. */
  transaction<T>(fn: () => T): T {
    const frame: Array<() => void> = [];
    this.commitFrames.push(frame);
    let result: T;
    try {
      result = this.raw.transaction(fn)();
    } finally {
      this.commitFrames.pop();
    }
    const parent = this.commitFrames.at(-1);
    if (parent !== undefined) parent.push(...frame);
    else for (const cb of frame) cb();
    return result;
  }

  /** Defers `cb` until the enclosing `transaction()` commits (discarded on rollback); runs it now when none is open. */
  afterCommit(cb: () => void): void {
    const frame = this.commitFrames.at(-1);
    if (frame === undefined) cb();
    else frame.push(cb);
  }

  close(): void {
    this.raw.close();
  }

  userVersion(): number {
    return this.raw.pragma('user_version', { simple: true }) as number;
  }
}
