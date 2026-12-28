import type { AuthStatus } from '@ando/core';
import type { ServerStatus } from '@ando/protocol';
import { duration, keyValues, list } from '../format.js';
import { makeTheme } from '../theme.js';
import { DetailLines } from './DetailLines.js';
import type { Connection } from './model.js';

export type ServerDetailProps = { status: ServerStatus | null; auth: AuthStatus | null; connection: Connection; color: boolean };

function authLine(a: AuthStatus | null, dim: (s: string) => string): string {
  if (a === null) return dim('not loaded');
  if (!a.logged_in) return `not logged in${a.instructions === '' ? '' : ` · ${a.instructions}`}`;
  return [a.source, a.account, a.plan, a.expires_at === null ? null : `expires ${a.expires_at}`].filter((x): x is string => x !== null && x !== '').join(' · ');
}

/** The Server tab: `server.status`, `auth.status` for the default harness, the connection and the config in effect. */
export function ServerDetail({ status, auth, connection, color }: ServerDetailProps) {
  const t = makeTheme(color);
  const pairs: Array<[string, string]> = [
    ['connection', connection.status],
    ...(status === null
      ? []
      : ([
          ['pid', String(status.pid)],
          ['version', status.version],
          ['protocol', String(status.protocol)],
          ['home', status.home],
          ['live sessions', String(status.live_sessions)],
          ['uptime', duration(status.uptime_s)],
          ['max_concurrent_sessions', String(status.config.max_concurrent_sessions)],
          ['default_harness', status.config.default_harness],
          ['harnesses', list(status.harnesses)],
        ] as Array<[string, string]>)),
    ['auth', authLine(auth, t.dim)],
  ];
  return <DetailLines lines={keyValues(t, pairs).split('\n')} />;
}
