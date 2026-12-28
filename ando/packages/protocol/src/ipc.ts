import type { AndoError } from './errors.js';
import type { AndoEvent } from './events.js';
import type { Change } from './changes.js';

export const PROTOCOL_VERSION = 1;

export type Hello = { hello: 1; protocol: number; client: string };
export type HelloOk = { hello_ok: true; protocol: number; server_version: string; pid: number };
export type Request = { id: string; method: string; params: unknown; idempotency_key?: string };
export type Response =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: ReturnType<AndoError['toJSON']> };
export type Push =
  | { push: 'event'; subscription: string; event: AndoEvent }
  | { push: 'change'; subscription: string; change: Change }
  | { push: 'subscription.ended'; subscription: string; reason: string };
export type Frame = Hello | HelloOk | Request | Response | Push;
