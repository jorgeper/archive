import { z } from 'zod';
import type { Harness } from './domain.js';

export const EventTypeSchema = z.enum([
  'session.created',
  'session.resumed',
  'session.stopped',
  'session.failed',
  'session.recovery_required',
  'session.completed',
  'session.reopened',
  'runtime.initialized',
  'auth.status',
  'turn.started',
  'turn.completed',
  'turn.interrupted',
  'message.delta',
  'message.completed',
  'tool.started',
  'tool.completed',
  'progress.updated',
  'input.requested',
  'input.resolved',
  'input.invalidated',
  'controller.acquired',
  'controller.released',
]);
export type EventType = z.infer<typeof EventTypeSchema>;

export type AndoEvent = {
  schema_version: 1;
  id: string;
  seq: number;
  session_id: string;
  turn_id: string | null;
  ts: string;
  type: EventType;
  payload: Record<string, unknown>;
  provider?: { runtime: Harness; detail: unknown };
};
export type RuntimeEvent = Pick<AndoEvent, 'type' | 'payload' | 'provider'> & { turn_id: string | null };
