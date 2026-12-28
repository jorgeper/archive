import type { AndoEvent, ExecutionState, InputKind, InputRequest } from '@ando/protocol';
import type { SessionShow } from '../../commands/session.js';

export type PendingView = {
  state: ExecutionState | null;
  model: string;
  /** The newest seq the state reflects: older events and staler polls do not change it. */
  seq: number;
  pending: InputRequest[];
  /** Requests answered here or seen resolved/invalidated: never shown again. */
  done: ReadonlySet<string>;
};

export type PendingAction =
  | { type: 'show'; show: SessionShow }
  | { type: 'event'; ev: AndoEvent }
  | { type: 'answered'; id: string }
  | { type: 'unanswered'; id: string };

const KINDS: ReadonlySet<string> = new Set<InputKind>(['permission', 'question', 'auth']);

export const byAge = (a: InputRequest, b: InputRequest): number => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

export const STATE_OF: Partial<Record<AndoEvent['type'], ExecutionState>> = {
  'turn.started': 'running',
  'turn.completed': 'idle',
  'turn.interrupted': 'interrupted',
  'input.requested': 'waiting_for_input',
  'session.stopped': 'stopped',
  'session.failed': 'failed',
  'session.recovery_required': 'recovery_required',
};

/** The pending request an `input.requested` event announces (the next poll replaces it with the stored row). */
export function requestFromEvent(ev: AndoEvent): InputRequest | null {
  const p = ev.payload;
  const id = p['request_id'];
  const kind = p['kind'];
  if (typeof id !== 'string' || typeof kind !== 'string' || !KINDS.has(kind)) return null;
  if (typeof p['prompt'] !== 'object' || p['prompt'] === null) return null;
  return {
    id,
    session_id: ev.session_id,
    turn_id: ev.turn_id ?? '',
    kind: kind as InputKind,
    native_ref: typeof p['native_ref'] === 'string' ? p['native_ref'] : '',
    status: 'pending',
    prompt: p['prompt'] as InputRequest['prompt'],
    created_at: ev.ts,
    resolved_at: null,
    response: null,
    resolved_by: null,
    invalidated_reason: null,
  };
}

export function pendingReducer(v: PendingView, a: PendingAction): PendingView {
  switch (a.type) {
    case 'show': {
      const s = a.show.session;
      if (s.last_event_seq < v.seq) return { ...v, model: s.model };
      const pending = a.show.pending_inputs.filter((r) => !v.done.has(r.id)).sort(byAge);
      return { ...v, state: s.execution_state, model: s.model, seq: s.last_event_seq, pending };
    }
    case 'event': {
      const ev = a.ev;
      let { pending, done } = v;
      if (ev.type === 'input.requested') {
        const r = requestFromEvent(ev);
        if (r !== null && !done.has(r.id) && !pending.some((x) => x.id === r.id)) pending = [...pending, r].sort(byAge);
      } else if (ev.type === 'input.resolved' || ev.type === 'input.invalidated') {
        const id = ev.payload['request_id'];
        if (typeof id === 'string') {
          done = new Set(done).add(id);
          pending = pending.filter((x) => x.id !== id);
        }
      }
      if (ev.seq <= v.seq) return { ...v, pending, done };
      let state = STATE_OF[ev.type] ?? v.state;
      if ((ev.type === 'input.resolved' || ev.type === 'input.invalidated') && v.state === 'waiting_for_input' && pending.length === 0) state = 'running';
      return { ...v, state, seq: ev.seq, pending, done };
    }
    case 'answered':
      return { ...v, done: new Set(v.done).add(a.id), pending: v.pending.filter((x) => x.id !== a.id) };
    case 'unanswered': {
      const done = new Set(v.done);
      done.delete(a.id);
      return { ...v, done };
    }
  }
}
