import type { McpRecord, McpShowResult } from '@ando/protocol';
import type { Command } from 'commander';
import type { Runner } from '../context.js';
import { readDefinitionFile } from '../util/definition-file.js';
import { requireField } from '../util/protocol-guard.js';
import { keyValues, panel, success } from '../ui/format.js';
import { table } from '../ui/table.js';

/** The `from_env` variable names a definition reads (env for stdio, headers for http). */
function envVars(rec: McpRecord): string[] {
  const d = rec.definition;
  const map = d.type === 'stdio' ? d.env : d.headers;
  return Object.values(map).map((v) => v.from_env);
}

const target = (rec: McpRecord): string =>
  rec.definition.type === 'stdio' ? [rec.definition.command, ...rec.definition.args].join(' ') : rec.definition.url;

export function registerMcp(program: Command, run: Runner): void {
  const mcp = program.command('mcp').description('manage MCP server definitions (env var names only, never values)');

  mcp
    .command('add')
    .description('register an MCP server definition from YAML/JSON')
    .argument('<name>', 'the MCP server name')
    .requiredOption('--from <file>', 'MCP definition file')
    .option('--replace', 'replace an existing server of the same name')
    .action((name: string, opts: { from: string; replace?: boolean }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const definition = readDefinitionFile(opts.from);
        const rec = await (await ctx.client()).call<McpRecord>('mcp.add', { name, definition, replace: opts.replace === true }, ctx.mutation());
        ctx.out.result(rec, () => success(ctx.theme, `mcp server ${ctx.theme.bold(rec.name)} added ${ctx.theme.dim(`(${rec.definition.type})`)}`));
      }),
    );

  mcp
    .command('list')
    .description('list MCP servers')
    .action((_opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const recs = await (await ctx.client()).call<McpRecord[]>('mcp.list', {});
        ctx.out.result(recs, () => {
          if (recs.length === 0) return ctx.theme.dim('no MCP servers yet — add one with: ando mcp add NAME --from FILE');
          return table(
            recs.map((r) => ({ name: r.name, type: r.definition.type, target: target(r), env: String(envVars(r).length) })),
            [
              { key: 'name', header: 'NAME' },
              { key: 'type', header: 'TYPE' },
              { key: 'target', header: 'TARGET' },
              { key: 'env', header: 'ENV VARS', align: 'right' },
            ],
            { theme: ctx.theme },
          );
        });
      }),
    );

  mcp
    .command('show')
    .description("show an MCP server and whether its env vars are set in the supervisor's environment (never their values)")
    .argument('<name>', 'the MCP server name')
    .action((name: string, _opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const rec = await (await ctx.client()).call<McpShowResult>('mcp.show', { name });
        requireField(rec, 'env_present', 'MCP env status');
        const env_status = Object.entries(rec.env_present).map(([v, set]) => ({ var: v, set }));
        const t = ctx.theme;
        ctx.out.result({ ...rec, env_status }, () => {
          const d = rec.definition;
          const pairs: Array<[string, string]> = [
            ['name', t.bold(rec.name)],
            ['type', d.type],
            d.type === 'stdio' ? ['command', [d.command, ...d.args].join(' ')] : ['url', d.url],
            ['path', rec.path],
          ];
          const envLines = env_status.length === 0 ? t.dim('none') : keyValues(t, env_status.map((e): [string, string] => [e.var, e.set ? t.ok('set') : t.warn('unset')]));
          return panel(t, `${keyValues(t, pairs)}\n\n${t.dim(d.type === 'stdio' ? 'env' : 'env (headers)')}\n${envLines}`, `mcp ${rec.name}`);
        });
      }),
    );

  mcp
    .command('remove')
    .description('remove an MCP server (refused while an agent references it)')
    .argument('<name>', 'the MCP server name')
    .action((name: string, _opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const res = await (await ctx.client()).call<{ removed: string }>('mcp.remove', { name }, ctx.mutation());
        ctx.out.result(res, () => success(ctx.theme, `mcp server ${ctx.theme.bold(name)} removed`));
      }),
    );
}
