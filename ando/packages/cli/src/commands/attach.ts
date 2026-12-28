import { AndoError, type InputRequest, type SessionRecord } from '@ando/protocol';
import type { Command } from 'commander';
import type { Client } from '../client/connection.js';
import type { Ctx, Runner } from '../context.js';
import type { AttachExit } from '../ui/attach/AttachApp.js';
import { onSession, type SessionShow } from './session.js';

/** How much history the log starts with. */
const REPLAY_EVENTS = 50;

export type Attached = { lease_id: string; session: SessionRecord; pending: InputRequest[] };

/**
 * Looks the session up and takes its controller lease. E_NOT_FOUND passes through; E_CONTROLLER_HELD names the
 * holder and since when (exit 4).
 */
export async function acquireAttach(client: Client, sessionId: string): Promise<Attached> {
  const show = await client.call<SessionShow>('session.show', { id: sessionId });
  let lease_id: string;
  try {
    // The server replaces `client` with this connection's identity.
    ({ lease_id } = await client.call<{ lease_id: string }>('control.acquire', { session: sessionId, client: 'cli' }));
  } catch (err) {
    if (!(err instanceof AndoError) || err.code !== 'E_CONTROLLER_HELD') throw err;
    const holder = typeof err.details?.['client'] === 'string' ? err.details['client'] : 'another client';
    const since = typeof err.details?.['acquired_at'] === 'string' ? ` since ${err.details['acquired_at']}` : '';
    throw new AndoError('E_CONTROLLER_HELD', `session ${sessionId} is controlled by ${holder}${since}`, {
      ...err.details,
      hint: `detach that client first, or watch read-only: ando session observe ${sessionId} --follow`,
    });
  }
  return { lease_id, session: show.session, pending: show.pending_inputs };
}

/** Renders the Ink attach view until it exits; EOF on stdin detaches. */
async function attachInk(ctx: Ctx, client: Client, sessionId: string, attached: Attached): Promise<AttachExit> {
  const [{ render }, { createElement }, { AttachApp }] = await Promise.all([import('ink'), import('react'), import('../ui/attach/AttachApp.js')]);
  const stdin = ctx.streams.stdin ?? process.stdin;
  const eof = new AbortController();
  const onEnd = (): void => eof.abort();
  stdin.once('end', onEnd);
  let reason: AttachExit = 'disconnected';
  try {
    const app = render(
      createElement(AttachApp, {
        client,
        sessionId,
        leaseId: attached.lease_id,
        clientName: 'cli',
        initialPending: attached.pending,
        initialSession: attached.session,
        after: Math.max(0, attached.session.last_event_seq - REPLAY_EVENTS),
        color: ctx.color,
        signal: eof.signal,
        onExit: (r: AttachExit) => (reason = r),
      }),
      { stdout: ctx.streams.stdout, stderr: ctx.streams.stderr, stdin, exitOnCtrlC: false, patchConsole: false },
    );
    await app.waitUntilExit();
  } finally {
    stdin.removeListener('end', onEnd);
  }
  return reason;
}

async function attach(ctx: Ctx, id: string): Promise<void> {
  if (!ctx.interactive) {
    throw new AndoError('E_VALIDATION', `attach needs an interactive terminal; use \`ando session observe ${id} --follow\` or \`ando session send\``, {
      hint: `ando session observe ${id} --follow`,
    });
  }
  const client = await ctx.client();
  const attached = await acquireAttach(client, id);
  let reason: AttachExit;
  try {
    reason = await attachInk(ctx, client, id, attached);
  } finally {
    // Best effort: the app releases it on a clean exit, and the server releases it when the connection drops.
    await client.call('control.release', { lease_id: attached.lease_id }).catch(() => {});
  }
  const t = ctx.theme;
  if (reason === 'disconnected') {
    throw new AndoError('E_SERVER_UNAVAILABLE', 'lost the connection to the supervisor while attached', { hint: `ando session attach ${id}` });
  }
  ctx.streams.stdout.write(`${reason === 'stopped' ? t.warn('session stopped') : t.dim('detached; session keeps running')}\n`);
}

/** `attach <id>` under `parent` (`ando session attach` and the top-level `ando attach`). */
export function registerAttach(parent: Command, run: Runner, description = 'attach to a session interactively: live log, input cards and a composer'): void {
  parent
    .command('attach')
    .description(description)
    .argument('<id>', 'session id')
    .action((id: string, _opts: unknown, cmd: Command) => run(cmd, (ctx) => onSession(id, () => attach(ctx, id))));
}
