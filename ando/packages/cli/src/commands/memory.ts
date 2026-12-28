import { AndoError } from '@ando/protocol';
import type { Command } from 'commander';
import type { Runner } from '../context.js';
import { success } from '../ui/format.js';
import { table } from '../ui/table.js';
import { readContent } from '../util/read-content.js';

type MemoryEntry = {
  key: string;
  revision: number;
  sha256: string;
  bytes: number;
  created_at: string;
  updated_at: string;
  source_session_id: string | null;
};
type SearchHit = { key: string; line: number; text: string };

export function registerMemory(program: Command, run: Runner): void {
  const memory = program.command('memory').description("inspect and edit an agent's memory");

  memory
    .command('list')
    .description("list an agent's memory entries")
    .requiredOption('--agent <ref>', 'agent name or id')
    .action((opts: { agent: string }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const entries = await (await ctx.client()).call<MemoryEntry[]>('memory.list', { agent: opts.agent });
        ctx.out.result(entries, () => {
          if (entries.length === 0) return ctx.theme.dim('no memory entries');
          return table(
            entries.map((e) => ({ key: e.key, rev: String(e.revision), bytes: String(e.bytes), updated: e.updated_at })),
            [
              { key: 'key', header: 'KEY' },
              { key: 'rev', header: 'REV', align: 'right' },
              { key: 'bytes', header: 'BYTES', align: 'right' },
              { key: 'updated', header: 'UPDATED' },
            ],
            { theme: ctx.theme },
          );
        });
      }),
    );

  memory
    .command('read')
    .description('print a memory entry exactly as stored')
    .argument('<key>', 'memory key')
    .requiredOption('--agent <ref>', 'agent name or id')
    .action((key: string, opts: { agent: string }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const res = await (await ctx.client()).call<{ entry: MemoryEntry; content: string }>('memory.read', { agent: opts.agent, key });
        if (ctx.json) ctx.out.result(res, () => '');
        else ctx.streams.stdout.write(res.content);
      }),
    );

  memory
    .command('write')
    .description('write a memory entry from --file or stdin')
    .argument('<key>', 'memory key')
    .requiredOption('--agent <ref>', 'agent name or id')
    .option('--file <file>', 'read content from FILE instead of stdin')
    .option('--expected-revision <n>', 'fail with E_CONFLICT unless the entry is at this revision', (v) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) throw new AndoError('E_VALIDATION', `--expected-revision must be a non-negative integer, got ${v}`);
      return n;
    })
    .action((key: string, opts: { agent: string; file?: string; expectedRevision?: number }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const content = await readContent(ctx, opts.file, 'content is required (pass --file or pipe stdin)');
        const params: Record<string, unknown> = { agent: opts.agent, key, content };
        if (opts.expectedRevision !== undefined) params['expected_revision'] = opts.expectedRevision;
        const entry = await (await ctx.client()).call<MemoryEntry>('memory.write', params, ctx.mutation());
        ctx.out.result(entry, () => success(ctx.theme, `memory ${ctx.theme.bold(entry.key)} written (revision ${entry.revision})`));
      }),
    );

  memory
    .command('search')
    .description("search an agent's memory")
    .argument('<query>', 'text to search for')
    .requiredOption('--agent <ref>', 'agent name or id')
    .option('--limit <n>', 'maximum number of hits', (v) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) throw new AndoError('E_VALIDATION', `--limit must be a positive integer, got ${v}`);
      return n;
    })
    .action((query: string, opts: { agent: string; limit?: number }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const params: Record<string, unknown> = { agent: opts.agent, query };
        if (opts.limit !== undefined) params['limit'] = opts.limit;
        const hits = await (await ctx.client()).call<SearchHit[]>('memory.search', params);
        ctx.out.result(hits, () => (hits.length === 0 ? ctx.theme.dim('no matches') : hits.map((h) => `${ctx.theme.dim(`${h.key}:${h.line}`)}  ${h.text}`).join('\n')));
      }),
    );
}
