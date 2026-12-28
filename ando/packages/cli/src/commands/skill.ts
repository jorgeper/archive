import path from 'node:path';
import type { SkillRecord } from '@ando/protocol';
import type { Command } from 'commander';
import type { Runner } from '../context.js';
import { keyValues, list, panel, success } from '../ui/format.js';
import { table } from '../ui/table.js';

export function registerSkill(program: Command, run: Runner): void {
  const skill = program.command('skill').description('manage skills (directories with a SKILL.md)');

  skill
    .command('add')
    .description('register a skill directory under NAME')
    .argument('<name>', 'the skill name')
    .requiredOption('--path <dir>', 'skill directory containing SKILL.md')
    .option('--replace', 'replace an existing skill of the same name')
    .action((name: string, opts: { path: string; replace?: boolean }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const abs = path.resolve(opts.path);
        const rec = await (await ctx.client()).call<SkillRecord>('skill.add', { name, path: abs, replace: opts.replace === true }, ctx.mutation());
        const t = ctx.theme;
        ctx.out.result(rec, () =>
          [success(t, `skill ${t.bold(rec.name)} added ${t.dim(`(sha256 ${rec.sha256.slice(0, 8)}…)`)}`), `  ${rec.files.length} file${rec.files.length === 1 ? '' : 's'}`].join('\n'),
        );
      }),
    );

  skill
    .command('list')
    .description('list skills')
    .action((_opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const skills = await (await ctx.client()).call<SkillRecord[]>('skill.list', {});
        ctx.out.result(skills, () => {
          if (skills.length === 0) return ctx.theme.dim('no skills yet — add one with: ando skill add NAME --path DIR');
          return table(
            skills.map((s) => ({ name: s.name, description: s.description, sha256: s.sha256.slice(0, 12) })),
            [
              { key: 'name', header: 'NAME' },
              { key: 'description', header: 'DESCRIPTION' },
              { key: 'sha256', header: 'SHA256' },
            ],
            { theme: ctx.theme },
          );
        });
      }),
    );

  skill
    .command('show')
    .description('show a skill')
    .argument('<name>', 'the skill name')
    .action((name: string, _opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const rec = await (await ctx.client()).call<SkillRecord>('skill.show', { name });
        const t = ctx.theme;
        ctx.out.result(rec, () =>
          panel(
            t,
            `${keyValues(t, [
              ['name', t.bold(rec.name)],
              ['description', rec.description],
              ['sha256', rec.sha256],
              ['path', rec.path],
            ])}\n\n${t.dim('files')}\n${list(rec.files, 'none').split(', ').join('\n')}`,
            `skill ${rec.name}`,
          ),
        );
      }),
    );

  skill
    .command('remove')
    .description('remove a skill (refused while an agent references it)')
    .argument('<name>', 'the skill name')
    .action((name: string, _opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const res = await (await ctx.client()).call<{ removed: string }>('skill.remove', { name }, ctx.mutation());
        ctx.out.result(res, () => success(ctx.theme, `skill ${ctx.theme.bold(name)} removed`));
      }),
    );
}
