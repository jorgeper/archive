import type { Connection } from '../model/snapshot.js';

/** Spec §11.2, shown when starting the supervisor failed because the CLI is not on the login shell's PATH. */
export const PREREQUISITE = 'Prerequisite: the ando CLI on your login shell\'s PATH; the app runs "ando server start" there.';

/**
 * The login shell's "no such command" for `ando` itself, as zsh (`zsh:1: command not found: ando`), bash
 * (`bash: ando: command not found`), sh (`sh: 1: ando: not found`) and fish (`fish: Unknown command: ando`) print
 * it. Only the failed `ando server start` produces it: the model's start failure is the shell's stderr verbatim
 * (`disconnected(res.error)` in `launch`), and no other path names a missing `ando` command.
 */
const ANDO_NOT_FOUND = /command not found: ando\b|\bando: (?:command )?not found|unknown command:? '?ando\b/i;

/** Whether the connection ended because starting the supervisor could not find the `ando` CLI. */
export const missingCli = (c: Connection): boolean => c.status === 'disconnected' && ANDO_NOT_FOUND.test(c.reason);

function reasonOf(c: Connection): string {
  switch (c.status) {
    case 'disconnected':
      return c.reason;
    case 'reconnecting':
      return `reconnecting… ${c.attempt}`;
    case 'starting':
      return 'starting supervisor…';
    case 'connecting':
      return 'connecting…';
    case 'connected':
      return 'connected';
  }
}

export type DisconnectedProps = { connection: Connection; onStart(): void; onReconnect(): void; prerequisite: boolean };

/** Replaces the body while not connected: why, the prerequisite when the CLI is missing, and the two ways back. */
export function Disconnected({ connection, onStart, onReconnect, prerequisite }: DisconnectedProps) {
  const busy = connection.status === 'connecting' || connection.status === 'starting';
  return (
    <section className="disconnected" role="region" aria-label="Not connected">
      <p className="disconnected__title">Not connected to the supervisor</p>
      <p className="disconnected__reason">{reasonOf(connection)}</p>
      {prerequisite && <p className="dim">{PREREQUISITE}</p>}
      <div className="disconnected__buttons">
        <button type="button" className="btn btn--primary" disabled={busy} onClick={onStart}>
          Start supervisor
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onReconnect}>
          Reconnect
        </button>
      </div>
    </section>
  );
}
