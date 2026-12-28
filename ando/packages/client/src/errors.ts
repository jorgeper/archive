import { AndoError, type ErrorCode, ErrorCodes } from '@ando/protocol';

type WireError = { code?: unknown; message?: unknown; details?: unknown };

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isErrorCode = (c: unknown): c is ErrorCode => typeof c === 'string' && Object.hasOwn(ErrorCodes, c);

/** Rebuilds the server's `{code, message, details}` as an AndoError, keeping `code` (and so `exitCode`). */
export function errorFromWire(e: unknown): AndoError {
  const w: WireError = isObject(e) ? e : {};
  const code = isErrorCode(w.code) ? w.code : 'E_INTERNAL';
  const message = typeof w.message === 'string' ? w.message : 'unknown error';
  return new AndoError(code, message, isObject(w.details) ? w.details : undefined);
}

export const closedError = (): AndoError => new AndoError('E_SERVER_UNAVAILABLE', 'connection closed');
