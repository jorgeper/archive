import { AndoError } from '@ando/protocol';

const olderSupervisor = (what: string): AndoError =>
  new AndoError('E_PROTOCOL_VERSION', `the running supervisor is older than this CLI (${what} missing)`, {
    hint: 'ando server stop && ando server start',
  });

/** Throws E_PROTOCOL_VERSION when a field added in Phase 2 is absent from a supervisor answer. */
export function requireField(obj: unknown, key: string, what: string): void {
  if (typeof obj !== 'object' || obj === null || (obj as Record<string, unknown>)[key] === undefined) throw olderSupervisor(what);
}

/** Runs a Phase 2 method; E_NOT_FOUND (an unknown method on an older supervisor) becomes E_PROTOCOL_VERSION. */
export async function needsPhase2<T>(what: string, p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof AndoError && err.code === 'E_NOT_FOUND') throw olderSupervisor(what);
    throw err;
  }
}
