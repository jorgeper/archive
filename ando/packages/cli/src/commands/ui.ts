import { AndoError } from '@ando/protocol';
import type { Command } from 'commander';
import type { Ctx, Runner } from '../context.js';
import { TuiModel } from '../ui/tui/model.js';

async function ui(ctx: Ctx): Promise<void> {
  if (!ctx.interactive) {
    throw new AndoError('E_VALIDATION', 'ui needs an interactive terminal', { hint: 'use the CLI commands, e.g. ando session list' });
  }
  const [{ render }, { createElement }, { TuiApp }, { DISABLE_MOUSE, ENABLE_MOUSE }, { mouseWanted }] = await Promise.all([
    import('ink'),
    import('react'),
    import('../ui/tui/TuiApp.js'),
    import('../ui/tui/mouse/parse.js'),
    import('../ui/tui/mouse/useMouse.js'),
  ]);
  const model = new TuiModel({ home: ctx.home, autostart: ctx.autostart, env: ctx.env });
  // Mouse reporting (§5) on a TTY; `ANDO_NO_MOUSE=1` turns it off. Whatever ends the ui, a terminal that was told to
  // report the mouse is told to stop.
  let mouseOn = false;
  const out = (bytes: string): void => {
    if (bytes === ENABLE_MOUSE) mouseOn = true;
    ctx.streams.stdout.write(bytes);
  };
  try {
    // Connect and the first load fail loudly (old supervisor included); the normal error path reports it.
    await model.start();
    const stdin = ctx.streams.stdin ?? process.stdin;
    let quit = (): void => {};
    const mouse = { enabled: mouseWanted(process.stdout.isTTY === true, ctx.env), out };
    const app = render(createElement(TuiApp, { model, color: ctx.color, onExit: () => quit(), env: ctx.env, mouse }), {
      stdout: ctx.streams.stdout,
      stderr: ctx.streams.stderr,
      stdin,
      alternateScreen: true,
      exitOnCtrlC: false,
      patchConsole: false,
    });
    quit = () => app.unmount();
    await app.waitUntilExit();
  } finally {
    if (mouseOn) ctx.streams.stdout.write(DISABLE_MOUSE);
    await model.stop();
  }
  ctx.streams.stdout.write(`${ctx.theme.dim('ui closed; sessions keep running')}\n`);
}

export function registerUi(program: Command, run: Runner): void {
  program
    .command('ui')
    .description('open the terminal UI: sessions, agents, inbox, skills, MCP servers and the supervisor')
    .action((_opts: unknown, cmd: Command) => run(cmd, ui));
}
