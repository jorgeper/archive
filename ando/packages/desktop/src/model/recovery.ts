import type { Probe } from '../native/native.js';

/** Cancellable sleeps: `cancelAll` ends every pending one early (its awaiter then re-checks whether to go on). */
export class Sleeper {
  private readonly pending = new Set<() => void>();

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.pending.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.pending.add(done);
    });
  }

  cancelAll(): void {
    for (const done of [...this.pending]) done();
  }
}

export type RecoveryOutcome = { kind: 'connected' } | { kind: 'disconnected'; reason: string } | { kind: 'superseded' };

export type RecoverySteps = {
  /** Probes the supervisor socket (`Native.probe` on the current socket path). */
  probe: () => Promise<Probe>;
  delays: number[];
  sleeper: Sleeper;
  /** False once this recovery was superseded (a newer one, a manual reconnect, or stop). */
  current: () => boolean;
  onAttempt: (attempt: number) => void;
  /** Connects (never starting a supervisor) and restores everything; throws on failure. */
  connect: () => Promise<void>;
  /** An error that no retry can fix (e.g. E_PROTOCOL_VERSION). */
  fatal: (err: unknown) => boolean;
  describe: (err: unknown) => string;
};

/**
 * For each delay, wait, then probe the socket; only a supervisor that is already running is reconnected to (never
 * started). No supervisor, a fatal error, or used-up delays end in `disconnected`.
 */
export async function reconnectWithBackoff(steps: RecoverySteps, reason: string): Promise<RecoveryOutcome> {
  let last = reason;
  for (const [i, delay] of steps.delays.entries()) {
    steps.onAttempt(i + 1);
    await steps.sleeper.sleep(delay);
    if (!steps.current()) return { kind: 'superseded' };
    const probe = await steps.probe().catch(() => 'missing' as const);
    if (!steps.current()) return { kind: 'superseded' };
    if (probe !== 'ok') return { kind: 'disconnected', reason: 'supervisor not running' };
    try {
      await steps.connect();
      return { kind: 'connected' };
    } catch (err) {
      if (!steps.current()) return { kind: 'superseded' };
      if (steps.fatal(err)) return { kind: 'disconnected', reason: steps.describe(err) };
      last = steps.describe(err);
    }
  }
  return { kind: 'disconnected', reason: `could not reconnect: ${last}` };
}
