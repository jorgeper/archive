import { AndoError, type AndoEvent, type Change, type EventType, type SessionListItem } from '@ando/protocol';
import type { Command } from 'commander';
import type { Ctx, Runner } from '../context.js';
import { NOTABLE_TYPES, shortId } from '../ui/notable.js';
import { needsPhase2 } from '../util/protocol-guard.js';
import { renderEvent } from '../ui/render-event.js';
import { outputWidth } from './session.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

/** `--limit` as an integer in 1..MAX_LIMIT; anything else is E_VALIDATION. */
const parseLimit = (v: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    throw new AndoError('E_VALIDATION', `--limit must be an integer from 1 to ${MAX_LIMIT}, got ${v}`);
  }
  return n;
};

/** `session_id → agent name`, from `session.list`; refreshed when a session changes. */
class AgentNames {
  private names = new Map<string, string>();
  constructor(private readonly load: () => Promise<SessionListItem[]>) {}

  async refresh(): Promise<void> {
    this.names = new Map((await this.load()).map((s) => [s.id, s.agent_name]));
  }
  name(sessionId: string): string {
    return this.names.get(sessionId) ?? '?';
  }
  /** Width of the longest known agent name (at least that of `?`). */
  get width(): number {
    return Math.max(1, ...[...this.names.values()].map((n) => n.length));
  }
}

function eventLine(ctx: Ctx, names: AgentNames, ev: AndoEvent): string | null {
  const agent = names.name(ev.session_id).padEnd(names.width);
  const prefix = `${ev.ts.slice(11, 19)} ${agent} ${shortId(ev.session_id)}  `;
  const body = renderEvent(ev, { color: ctx.color, width: Math.max(20, outputWidth(ctx) - prefix.length), deltas: 'skip' });
  if (body === null) return null;
  // A multi-line event (turn text, a full message) keeps its continuation lines under the first.
  const [first = '', ...rest] = body.split('\n');
  return [`${ctx.theme.dim(prefix)}${first}`, ...rest.map((l) => `${' '.repeat(prefix.length)}${l}`)].join('\n');
}

const changeLine = (ctx: Ctx, c: Change): string => ctx.theme.dim(`· ${c.kind} ${c.name} ${c.op}`);

export function registerEvents(program: Command, run: Runner): void {
  program
    .command('events')
    .description('print recent events of all sessions (NDJSON under --json); --follow keeps streaming until Ctrl-C')
    .option('--follow', 'keep streaming live events and changes after the history (Ctrl-C detaches)')
    .option('--limit <n>', `history lines to print (1-${MAX_LIMIT})`, String(DEFAULT_LIMIT))
    .option('--all', 'include message, tool, progress and lease events, hidden by default')
    .action((opts: { follow?: boolean; limit: string; all?: boolean }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const limit = parseLimit(opts.limit);
        const client = await ctx.client();
        const types: EventType[] | undefined = opts.all === true ? undefined : NOTABLE_TYPES;
        const names = new AgentNames(() => client.call<SessionListItem[]>('session.list', {}));
        await names.refresh();

        const print = (ev: AndoEvent): void => {
          if (ctx.json) ctx.out.line(ev, () => '');
          else {
            const line = eventLine(ctx, names, ev);
            if (line !== null) ctx.streams.stdout.write(`${line}\n`);
          }
        };
        const history = await needsPhase2('events.recent', client.call<AndoEvent[]>('events.recent', { limit, ...(types === undefined ? {} : { types }) }));
        for (const ev of history) print(ev);
        if (opts.follow !== true) return;

        let finish: (r: 'detached' | 'disconnected') => void = () => {};
        const done = new Promise<'detached' | 'disconnected'>((resolve) => {
          finish = resolve;
        });
        // Events can arrive before the name map knows a new session: refresh first, then print what queued.
        let queue: Promise<void> = Promise.resolve();
        const enqueue = (fn: () => Promise<void> | void): void => {
          queue = queue.then(fn).catch(() => {});
        };
        const subscription = await needsPhase2('observe.subscribe_all', client.subscribeAll(
          types === undefined ? {} : { types },
          {
            onEvent: (ev) => enqueue(() => print(ev)),
            onChange: (c) =>
              enqueue(async () => {
                if (c.kind === 'session') await names.refresh();
                if (ctx.json) ctx.out.line({ change: c }, () => '');
                else ctx.streams.stdout.write(`${changeLine(ctx, c)}\n`);
              }),
            onEnd: () => finish('disconnected'),
          },
        ));
        const onSigint = (): void => finish('detached');
        const stdin = ctx.streams.stdin;
        process.once('SIGINT', onSigint);
        stdin?.once('end', onSigint);
        stdin?.resume();
        try {
          const reason = await done;
          await queue;
          if (reason === 'disconnected') {
            throw new AndoError('E_SERVER_UNAVAILABLE', 'lost the connection to the supervisor while following', { hint: 'ando events --follow' });
          }
        } finally {
          process.removeListener('SIGINT', onSigint);
          stdin?.removeListener('end', onSigint);
          stdin?.pause();
          await client.unsubscribe(subscription).catch(() => {});
        }
      }),
    );
}
