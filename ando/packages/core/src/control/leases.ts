import { AndoError, newId } from '@ando/protocol';
import type { Database } from '../db/database.js';
import type { EventLog } from '../events/log.js';
import { SessionRepo } from '../sessions/repo.js';
import { nowIso } from '../time.js';

type LeaseRow = { session_id: string; lease_id: string; client: string; acquired_at: string };

/** At most one controller per session. Leases live in SQLite and are released on client disconnect. */
export class ControllerLeases {
  private readonly repo: SessionRepo;

  constructor(
    private readonly db: Database,
    private readonly log: EventLog,
  ) {
    this.repo = new SessionRepo(db);
  }

  acquire(sessionId: string, client: string): { lease_id: string } {
    this.repo.get(sessionId);
    return this.db.transaction(() => {
      const row = this.row(sessionId);
      if (row !== undefined) {
        if (row.client !== client) {
          throw new AndoError('E_CONTROLLER_HELD', `Session ${sessionId} is controlled by ${row.client}`, {
            client: row.client,
            acquired_at: row.acquired_at,
          });
        }
        return { lease_id: row.lease_id };
      }
      const lease_id = newId('ctl');
      this.db.raw
        .prepare('INSERT INTO controller_leases (session_id, lease_id, client, acquired_at) VALUES (?, ?, ?, ?)')
        .run(sessionId, lease_id, client, nowIso());
      this.log.append(sessionId, { turn_id: null, type: 'controller.acquired', payload: { lease_id, client } });
      return { lease_id };
    });
  }

  release(leaseId: string): void {
    const row = this.db.raw.prepare('SELECT * FROM controller_leases WHERE lease_id = ?').get(leaseId) as LeaseRow | undefined;
    if (row !== undefined) this.releaseRows([row]);
  }

  releaseAllForClient(client: string): string[] {
    const rows = this.db.raw.prepare('SELECT * FROM controller_leases WHERE client = ?').all(client) as LeaseRow[];
    this.releaseRows(rows);
    return rows.map((r) => r.session_id);
  }

  holder(sessionId: string): { lease_id: string; client: string; acquired_at: string } | null {
    const row = this.row(sessionId);
    return row === undefined ? null : { lease_id: row.lease_id, client: row.client, acquired_at: row.acquired_at };
  }

  private row(sessionId: string): LeaseRow | undefined {
    return this.db.raw.prepare('SELECT * FROM controller_leases WHERE session_id = ?').get(sessionId) as LeaseRow | undefined;
  }

  private releaseRows(rows: LeaseRow[]): void {
    this.db.transaction(() => {
      for (const r of rows) {
        const res = this.db.raw.prepare('DELETE FROM controller_leases WHERE lease_id = ?').run(r.lease_id);
        if (res.changes > 0) {
          this.log.append(r.session_id, {
            turn_id: null,
            type: 'controller.released',
            payload: { lease_id: r.lease_id, client: r.client },
          });
        }
      }
    });
  }
}
