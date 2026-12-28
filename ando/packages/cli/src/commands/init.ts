import type { Command } from 'commander';
import type { Runner } from '../context.js';
import { ANDO_VERSION } from '../version.js';
import { banner } from '../ui/banner.js';
import { success } from '../ui/format.js';

export function registerInit(program: Command, run: Runner): void {
  program
    .command('init')
    .description('create the Ando home (agents, skills, memory, sessions, config)')
    .action((_opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const { created } = ctx.home.init();
        const t = ctx.theme;
        ctx.out.result({ home: ctx.home.root, created }, () => {
          const lines = [banner(ANDO_VERSION, ctx.color)];
          if (created.length === 0) lines.push(`${t.dim(t.symbol.info)} already initialized at ${ctx.home.root}`);
          else {
            lines.push(success(t, `initialized ${ctx.home.root}`));
            for (const p of created) lines.push(`  ${t.dim('+')} ${p}`);
          }
          lines.push('', `${t.dim('next:')} ando auth status   ${t.dim('·')}   ando agent create NAME --from FILE`);
          return lines.join('\n');
        });
      }),
    );
}
