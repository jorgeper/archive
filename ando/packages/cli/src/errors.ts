import { AndoError, type ErrorCode } from '@ando/protocol';
import { CommanderError } from 'commander';
import type { Output } from './output.js';

export type ExitFn = (code: number) => never;

/** Thrown by the default exit so `main` can set `process.exitCode` and let stdout/stderr drain. */
export class ExitSignal extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
    this.name = 'ExitSignal';
  }
}

export const throwExit: ExitFn = (code) => {
  throw new ExitSignal(code);
};

/** Exit code for command-line usage errors (unknown command/option, missing argument, bad choice). */
export const USAGE_EXIT_CODE = 2;

/** Standard hints the CLI attaches when the server did not supply one. */
export const HINTS: Partial<Record<ErrorCode, string>> = {
  E_SERVER_UNAVAILABLE: 'ando server start',
  E_CONFIRMATION_REQUIRED: 're-run with --yes',
};

/** Hints that need the session the operation targeted (used by the session commands). */
export const SESSION_HINTS: Partial<Record<ErrorCode, (sessionId: string) => string>> = {
  E_BUSY: (id) => `ando session observe ${id} --follow`,
};

/** Hints derived from an error's own details (referencing agents, current memory revision, login instructions). */
function detailHint(err: AndoError): string | undefined {
  const d = err.details;
  if (err.code === 'E_AUTH_REQUIRED' && typeof d?.['instructions'] === 'string' && d['instructions'] !== '') {
    return d['instructions'];
  }
  if (err.code === 'E_REFERENCED' && Array.isArray(d?.['agents'])) {
    const names = d['agents'].filter((a): a is string => typeof a === 'string');
    if (names.length > 0) return `referenced by agents: ${names.join(', ')}`;
  }
  if (err.code === 'E_CONFLICT' && typeof d?.['current_revision'] === 'number') {
    const n = d['current_revision'];
    return `current revision ${n}; re-run with --expected-revision ${n}`;
  }
  return undefined;
}

/** Returns `err` with `details.hint` set from `hint` (or the standard table) unless it already has one. */
export function withHint(err: AndoError, hint?: string): AndoError {
  if (typeof err.details?.['hint'] === 'string') return err;
  const h = hint ?? detailHint(err) ?? HINTS[err.code];
  if (h === undefined) return err;
  return new AndoError(err.code, err.message, { ...err.details, hint: h });
}

/** Adds the session-scoped hint for `err` (e.g. E_BUSY → observe the session). */
export function withSessionHint(err: unknown, sessionId: string): unknown {
  if (!(err instanceof AndoError)) return err;
  const make = SESSION_HINTS[err.code];
  return make === undefined ? err : withHint(err, make(sessionId));
}

const isCommanderExitOk = (code: string): boolean =>
  code === 'commander.help' || code === 'commander.helpDisplayed' || code === 'commander.version';

/**
 * Reports `err` on stderr and exits. AndoError → `error[CODE]: message` (+ `hint: ...`), or one
 * `{"error":{...}}` line under `--json`; exit `err.exitCode`. Commander usage errors (already printed) → 2,
 * help/version → 0. Anything else → `error[E_INTERNAL]: message` (stack with ANDO_DEBUG=1), exit 1.
 */
export function exitWith(err: unknown, out: Output, exit: ExitFn = throwExit): never {
  if (err instanceof ExitSignal) return exit(err.code);
  if (err instanceof CommanderError) return exit(isCommanderExitOk(err.code) ? 0 : USAGE_EXIT_CODE);
  const t = out.theme;
  if (err instanceof AndoError) {
    const e = withHint(err);
    if (out.json) out.stderr.write(`${JSON.stringify({ error: e.toJSON() })}\n`);
    else {
      out.stderr.write(`${t.err(`error[${e.code}]:`)} ${e.message}\n`);
      const hint = e.details?.['hint'];
      if (typeof hint === 'string') out.stderr.write(`${t.dim('hint:')} ${hint}\n`);
    }
    return exit(e.exitCode);
  }
  const message = err instanceof Error ? err.message : String(err);
  if (out.json) out.stderr.write(`${JSON.stringify({ error: { code: 'E_INTERNAL', message } })}\n`);
  else out.stderr.write(`${t.err('error[E_INTERNAL]:')} ${message}\n`);
  if (out.debug && err instanceof Error && err.stack !== undefined) out.stderr.write(`${err.stack}\n`);
  return exit(1);
}
