import { AndoError, type InputRequest, type InputResponse, InputResponseSchema, newId } from '@ando/protocol';
import type { Database } from '../db/database.js';
import type { EventLog } from '../events/log.js';
import { nowIso } from '../time.js';

export type NewInputRequest = Omit<
  InputRequest,
  'id' | 'status' | 'created_at' | 'resolved_at' | 'response' | 'resolved_by' | 'invalidated_reason'
>;

type InputRow = Omit<InputRequest, 'prompt' | 'response'> & { prompt: string; response: string | null };

function fromRow(r: InputRow): InputRequest {
  return {
    ...r,
    prompt: JSON.parse(r.prompt) as InputRequest['prompt'],
    response: r.response === null ? null : (JSON.parse(r.response) as InputResponse),
  };
}

/** Pending permission/question requests. Every state change is a guarded single-row UPDATE plus an event. */
export class InputRequests {
  constructor(
    private readonly db: Database,
    private readonly log: EventLog,
  ) {}

  create(r: NewInputRequest): InputRequest {
    const req: InputRequest = {
      id: newId('req'),
      session_id: r.session_id,
      turn_id: r.turn_id,
      kind: r.kind,
      native_ref: r.native_ref,
      status: 'pending',
      prompt: r.prompt,
      created_at: nowIso(),
      resolved_at: null,
      response: null,
      resolved_by: null,
      invalidated_reason: null,
    };
    this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO input_requests (id, session_id, turn_id, kind, native_ref, status, prompt, created_at)
           VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(req.id, req.session_id, req.turn_id, req.kind, req.native_ref, JSON.stringify(req.prompt), req.created_at);
      this.log.append(req.session_id, {
        type: 'input.requested',
        turn_id: req.turn_id,
        payload: { request_id: req.id, kind: req.kind, native_ref: req.native_ref, prompt: req.prompt },
      });
    });
    return req;
  }

  list(filter: { session_id?: string; status?: InputRequest['status'] } = {}): InputRequest[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.session_id !== undefined) {
      where.push('session_id = ?');
      args.push(filter.session_id);
    }
    if (filter.status !== undefined) {
      where.push('status = ?');
      args.push(filter.status);
    }
    const sql = `SELECT * FROM input_requests${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, id`;
    return (this.db.raw.prepare(sql).all(...args) as InputRow[]).map(fromRow);
  }

  get(id: string): InputRequest {
    const row = this.db.raw.prepare('SELECT * FROM input_requests WHERE id = ?').get(id) as InputRow | undefined;
    if (row === undefined) throw new AndoError('E_NOT_FOUND', `Input request not found: ${id}`, { request_id: id });
    return fromRow(row);
  }

  /**
   * Resolves a pending request exactly once. The `WHERE status = 'pending'` guard makes concurrent claims safe:
   * only one UPDATE can change the row; every other caller gets E_CONFLICT.
   */
  claim(id: string, response: InputResponse, resolvedBy: string): InputRequest {
    const parsed = InputResponseSchema.safeParse(response);
    if (!parsed.success) {
      throw new AndoError('E_VALIDATION', 'Invalid input response', {
        errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
      });
    }
    const request = this.get(id);
    if (parsed.data.kind !== request.kind) {
      throw new AndoError('E_VALIDATION', `Response kind "${parsed.data.kind}" does not match request kind "${request.kind}"`, {
        expected: request.kind,
        got: parsed.data.kind,
      });
    }
    return this.db.transaction(() => {
      const info = this.db.raw
        .prepare(
          `UPDATE input_requests SET status = 'resolved', response = ?, resolved_at = ?, resolved_by = ?
           WHERE id = ? AND status = 'pending'`,
        )
        .run(JSON.stringify(parsed.data), nowIso(), resolvedBy, id);
      if (info.changes === 0) {
        const current = this.get(id);
        throw new AndoError('E_CONFLICT', `Input request ${id} is already ${current.status}`, { status: current.status });
      }
      this.log.append(request.session_id, {
        type: 'input.resolved',
        turn_id: request.turn_id,
        payload: { request_id: id, kind: request.kind, resolved_by: resolvedBy },
      });
      return this.get(id);
    });
  }

  invalidateForSession(sessionId: string, reason: string): InputRequest[] {
    return this.db.transaction(() => {
      const pending = this.list({ session_id: sessionId, status: 'pending' });
      if (pending.length === 0) return [];
      this.db.raw
        .prepare(
          `UPDATE input_requests SET status = 'invalidated', invalidated_reason = ?, resolved_at = ?
           WHERE session_id = ? AND status = 'pending'`,
        )
        .run(reason, nowIso(), sessionId);
      this.log.appendMany(
        sessionId,
        pending.map((r) => ({ type: 'input.invalidated' as const, turn_id: r.turn_id, payload: { request_id: r.id, reason } })),
      );
      return pending.map((r) => this.get(r.id));
    });
  }
}
