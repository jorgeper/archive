import { cancel, confirm, isCancel } from '@clack/prompts';
import { AndoError, type AgentRecord } from '@ando/protocol';
import type { Command } from 'commander';
import type { Ctx, Runner } from '../context.js';
import { readDefinitionFile } from '../util/definition-file.js';
import { keyValues, list, panel, success } from '../ui/format.js';
import { table } from '../ui/table.js';

export { readDefinitionFile };

type DeleteResult = { id: string; archived_to: string; retained: string[] };

function renderAgent(ctx: Ctx, a: AgentRecord): string {
  const t = ctx.theme;
  const d = a.definition;
  const pairs: Array<[string, string]> = [
    ['name', t.bold(d.name)],
    ['id', a.id],
    ['version', String(a.version)],
    ['model', d.model.effort === undefined ? d.model.default : `${d.model.default} (effort ${d.model.effort})`],
    ['permission mode', d.permissions.mode],
    ['skills', list(d.skills)],
    ['mcp servers', list(d.mcp_servers)],
    ['memory access', d.memory.access],
  ];
  if (d.description !== '') pairs.splice(1, 0, ['description', d.description]);
  const prompt = d.system_prompt.trimEnd();
  return panel(t, `${keyValues(t, pairs)}\n\n${t.dim('system prompt')}\n${prompt}`, `agent ${d.name}`);
}

async function confirmDelete(ctx: Ctx, ref: string): Promise<boolean> {
  const answer = await confirm({
    message: `Delete agent ${ref}? Its definition is archived; sessions and memory are kept.`,
    initialValue: false,
    output: ctx.streams.stdout,
  });
  if (isCancel(answer)) {
    cancel('cancelled', { output: ctx.streams.stdout });
    return false;
  }
  return answer;
}

export function registerAgent(program: Command, run: Runner): void {
  const agent = program.command('agent').description('create and manage named agents');

  agent
    .command('create')
    .description('create an agent from a YAML definition (its name must match NAME or be absent)')
    .argument('<name>', 'the agent name')
    .requiredOption('--from <file>', 'agent definition YAML')
    .action((name: string, opts: { from: string }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const def = readDefinitionFile(opts.from);
        if (def['name'] !== undefined && def['name'] !== name) {
          throw new AndoError('E_VALIDATION', `name in ${opts.from} (${String(def['name'])}) does not match ${name}`, {
            name,
            file_name: def['name'],
          });
        }
        const rec = await (await ctx.client()).call<AgentRecord>('agent.create', { definition: { ...def, name } }, ctx.mutation());
        ctx.out.result(rec, () => success(ctx.theme, `created agent ${ctx.theme.bold(rec.definition.name)} ${ctx.theme.dim(`${rec.id} · v${rec.version}`)}`));
      }),
    );

  agent
    .command('list')
    .description('list agents')
    .action((_opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const agents = await (await ctx.client()).call<AgentRecord[]>('agent.list', {});
        ctx.out.result(agents, () => {
          if (agents.length === 0) return ctx.theme.dim('no agents yet — create one with: ando agent create NAME --from FILE');
          const rows = agents.map((a) => ({
            name: a.definition.name,
            id: a.id,
            version: String(a.version),
            model: a.definition.model.default,
            mode: a.definition.permissions.mode,
          }));
          return table(
            rows,
            [
              { key: 'name', header: 'NAME' },
              { key: 'id', header: 'ID' },
              { key: 'version', header: 'VERSION', align: 'right' },
              { key: 'model', header: 'MODEL' },
              { key: 'mode', header: 'MODE' },
            ],
            { theme: ctx.theme },
          );
        });
      }),
    );

  agent
    .command('show')
    .description('show an agent definition')
    .argument('<ref>', 'agent name or id')
    .action((ref: string, _opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const rec = await (await ctx.client()).call<AgentRecord>('agent.show', { ref });
        ctx.out.result(rec, () => renderAgent(ctx, rec));
      }),
    );

  agent
    .command('update')
    .description('replace an agent definition from YAML (bumps its version)')
    .argument('<ref>', 'agent name or id')
    .requiredOption('--from <file>', 'agent definition YAML')
    .action((ref: string, opts: { from: string }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const definition = readDefinitionFile(opts.from);
        const rec = await (await ctx.client()).call<AgentRecord>('agent.update', { ref, definition }, ctx.mutation());
        ctx.out.result(rec, () => success(ctx.theme, `updated agent ${ctx.theme.bold(rec.definition.name)} ${ctx.theme.dim(`→ v${rec.version}`)}`));
      }),
    );

  agent
    .command('clone')
    .description('copy an agent under a new name (memory starts empty)')
    .argument('<src>', 'agent name or id')
    .argument('<new>', 'the new agent name')
    .action((src: string, newName: string, _opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const rec = await (await ctx.client()).call<AgentRecord>('agent.clone', { ref: src, new_name: newName }, ctx.mutation());
        ctx.out.result(rec, () => success(ctx.theme, `cloned ${src} → ${ctx.theme.bold(rec.definition.name)} ${ctx.theme.dim(rec.id)}`));
      }),
    );

  agent
    .command('delete')
    .description('archive an agent (sessions and memory are retained)')
    .argument('<ref>', 'agent name or id')
    .option('-y, --yes', 'do not ask for confirmation')
    .action((ref: string, opts: { yes?: boolean }, cmd: Command) =>
      run(cmd, async (ctx) => {
        if (opts.yes !== true) {
          if (!ctx.interactive) {
            throw new AndoError('E_CONFIRMATION_REQUIRED', `deleting agent ${ref} requires confirmation`, { ref, hint: 're-run with --yes' });
          }
          if (!(await confirmDelete(ctx, ref))) {
            throw new AndoError('E_CONFIRMATION_REQUIRED', `not deleting agent ${ref}`, { ref, hint: 're-run with --yes' });
          }
        }
        const res = await (await ctx.client()).call<DeleteResult>('agent.delete', { ref, confirmed: true }, ctx.mutation());
        const t = ctx.theme;
        ctx.out.result(res, () =>
          [success(t, `deleted agent ${t.bold(ref)} ${t.dim(res.id)}`), `  archived to ${res.archived_to}`, `  retained: ${list(res.retained)}`].join('\n'),
        );
      }),
    );
}
