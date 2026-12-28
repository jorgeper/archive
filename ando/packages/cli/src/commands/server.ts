import type { AndoHome } from '@ando/core';
import { AndoError, type ServerStatus } from '@ando/protocol';
import { isAlive, readPid } from '@ando/supervisor';
import type { Command } from 'commander';
import { ensureSupervisor } from '../client/autostart.js';
import { Client, DEFAULT_CONNECT_TIMEOUT_MS } from '../client/connection.js';
import type { Ctx, Runner } from '../context.js';
import { duration, keyValues, panel, success } from '../ui/format.js';
import { withSpinner } from '../ui/spinner.js';
import { requireField } from '../util/protocol-guard.js';

function renderStatus(ctx: Ctx, s: ServerStatus, headline: string): string {
  requireField(s, 'config', 'server config');
  const t = ctx.theme;
  const body = keyValues(t, [
    ['pid', String(s.pid)],
    ['version', s.version],
    ['protocol', String(s.protocol)],
    ['home', s.home],
    ['live sessions', String(s.live_sessions)],
    ['uptime', duration(s.uptime_s)],
    ['max concurrent', String(s.config.max_concurrent_sessions)],
    ['default harness', s.config.default_harness],
    ['harnesses', s.harnesses.join(', ')],
  ]);
  return `${success(t, headline)}\n${panel(t, body, 'supervisor')}`;
}

/** A client that never autostarts: status and stop must not bring a supervisor up. */
const connectNoAutostart = (home: AndoHome): Promise<Client> => Client.connect(home, { autostart: false, clientName: 'cli' });

async function withClient<T>(ctx: Ctx, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = await connectNoAutostart(ctx.home);
  try {
    return await fn(c);
  } finally {
    c.close();
  }
}

const running = (home: AndoHome): boolean => {
  const pid = readPid(home);
  return pid !== null && isAlive(pid);
};

export function registerServer(program: Command, run: Runner): void {
  const server = program.command('server').description('start, inspect or stop the local supervisor');

  server
    .command('start')
    .description('start the supervisor in the background (no-op when it is already running)')
    .action((_opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const already = running(ctx.home);
        const status = await withSpinner(ctx, already ? 'checking supervisor' : 'starting supervisor', async () => {
          if (!already) await ensureSupervisor(ctx.home, { autostart: true, timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS });
          return withClient(ctx, (c) => c.call<ServerStatus>('server.status', {}));
        });
        ctx.out.result({ ...status, started: !already }, () =>
          renderStatus(ctx, status, already ? 'supervisor already running' : 'supervisor started'),
        );
      }),
    );

  server
    .command('status')
    .description('show the running supervisor (never starts one)')
    .action((_opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const status = await withClient(ctx, (c) => c.call<ServerStatus>('server.status', {}));
        ctx.out.result(status, () => renderStatus(ctx, status, 'supervisor running'));
      }),
    );

  server
    .command('stop')
    .description('stop the supervisor; refuses while sessions are live unless --force')
    .option('--force', 'stop even with live session workers (they are marked stopped)')
    .action((opts: { force?: boolean }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const force = opts.force === true;
        const res = await withClient(ctx, (c) => c.call<{ stopping: true }>('server.stop', { force }, ctx.mutation())).catch(
          (err: unknown) => {
            if (err instanceof AndoError && err.code === 'E_BUSY') {
              const live = typeof err.details?.['live_sessions'] === 'number' ? err.details['live_sessions'] : '?';
              throw new AndoError('E_BUSY', `${live} live session(s); stop them first or force the shutdown`, {
                ...err.details,
                hint: 'ando server stop --force',
              });
            }
            throw err;
          },
        );
        ctx.out.result(res, () => success(ctx.theme, 'supervisor stopping'));
      }),
    );
}
