import { AndoError } from '@ando/protocol';
import type { ActionContext } from './registry.js';

export const connected = (ctx: ActionContext): boolean => ctx.connection.status === 'connected';

/** A form value as a string ('' when absent). */
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A client-side refusal in a form's `run`: shown under the buttons as `E_VALIDATION: message`. */
export const invalid = (message: string): AndoError => new AndoError('E_VALIDATION', message);
