import { Chalk } from 'chalk';
import { Command, type CommanderError } from 'commander';
import type { Client } from './client/connection.js';
import { registerAgent } from './commands/agent.js';
import { registerAttach } from './commands/attach.js';
import { registerAuth } from './commands/auth.js';
import { registerEvents } from './commands/events.js';
import { registerInit } from './commands/init.js';
import { registerApproval, registerInput } from './commands/input.js';
import { registerMcp } from './commands/mcp.js';
import { registerMemory } from './commands/memory.js';
import { registerServer } from './commands/server.js';
import { registerSession } from './commands/session.js';
import { registerSkill } from './commands/skill.js';
import { registerUi } from './commands/ui.js';
import { createCtx, readGlobalOpts, type Runner, type Streams } from './context.js';
import { type ExitFn, exitWith, throwExit, USAGE_EXIT_CODE } from './errors.js';
import { banner } from './ui/banner.js';
import { GRUVBOX } from './ui/theme.js';
import { ANDO_VERSION } from './version.js';

export type ProgramOptions = {
  streams?: Streams;
  env?: NodeJS.ProcessEnv;
  /** Defaults to `stdin.isTTY && stdout.isTTY`. Interactive UI (spinners, prompts, color) needs it. */
  isTTY?: boolean;
  /** Forces color on or off (still off under `--json` and `NO_COLOR`); defaults to the TTY check. */
  color?: boolean;
  /** An already-connected client shared with the caller: commands use it and never close it. */
  client?: Client;
  /** Called with the exit code once a command has failed or commander has finished (help, usage error). */
  exit?: ExitFn;
};

/**
 * The `ando` command tree. Every action runs with a fresh `Ctx`; errors are reported through `exitWith` and the
 * injected `exit`. Commander never calls `process.exit` itself and writes only to the injected streams.
 */
export function buildProgram(opts: ProgramOptions = {}): Command {
  const streams = opts.streams ?? { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin };
  const env = opts.env ?? process.env;
  const isTTY = opts.isTTY ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  const exit = opts.exit ?? throwExit;

  const program = new Command('ando');
  const helpColor = (): boolean => {
    const g = readGlobalOpts(program.opts());
    return g.color && !g.json && env['NO_COLOR'] === undefined && isTTY;
  };
  const paint = new Chalk({ level: 3 });

  program
    .description('Local-first CLI and supervisor for named AI agents and their resumable sessions.')
    .usage('[options] [command]')
    .version(ANDO_VERSION, '-V, --version', 'print the version')
    .helpOption('-h, --help', 'show help')
    .option('--json', 'machine-readable output: one JSON value (or NDJSON lines) on stdout')
    .option('--no-color', 'disable colors')
    .option('--no-autostart', 'do not start the supervisor automatically')
    .option('--home <path>', 'Ando home directory (overrides ANDO_HOME; default ~/.ando)')
    .option('--request-id <id>', 'idempotency key for a mutating command')
    .configureOutput({
      writeOut: (s) => streams.stdout.write(s),
      writeErr: (s) => streams.stderr.write(s),
      getOutHasColors: helpColor,
      getErrHasColors: helpColor,
      outputError: (s, write) => write(helpColor() ? `${paint.hex(GRUVBOX.red)(s.trimEnd())}\n` : s),
    })
    .configureHelp({
      styleTitle: (s) => paint.bold(s),
      styleCommandText: (s) => paint.hex(GRUVBOX.blue).bold(s),
      styleSubcommandText: (s) => paint.hex(GRUVBOX.aqua)(s),
      styleOptionText: (s) => paint.hex(GRUVBOX.aqua)(s),
      styleArgumentText: (s) => paint.hex(GRUVBOX.yellow)(s),
      styleDescriptionText: (s) => s,
      showGlobalOptions: true,
    })
    .showHelpAfterError(true)
    .helpCommand(true)
    .exitOverride((err: CommanderError) => exit(err.exitCode === 0 ? 0 : USAGE_EXIT_CODE))
    // Bare `ando` shows the banner and help; anything else that is not a command is an unknown command.
    .argument('[command]')
    .action((name: string | undefined) => {
      if (name !== undefined) {
        program.error(`error: unknown command '${name}'`, { code: 'commander.unknownCommand', exitCode: USAGE_EXIT_CODE });
        return;
      }
      if (readGlobalOpts(program.opts()).json) {
        // Help is not a JSON value: keep stdout machine-clean and treat it as a usage error.
        program.outputHelp({ error: true });
        exit(USAGE_EXIT_CODE);
      }
      streams.stdout.write(`${banner(ANDO_VERSION, helpColor())}\n`);
      program.outputHelp();
    });

  const run: Runner = async (cmd, fn) => {
    const ctx = createCtx(readGlobalOpts(cmd.optsWithGlobals()), {
      streams,
      env,
      isTTY,
      ...(opts.color === undefined ? {} : { color: opts.color }),
      ...(opts.client === undefined ? {} : { client: opts.client }),
    });
    try {
      await fn(ctx);
    } catch (err) {
      ctx.close();
      exitWith(err, ctx.out, exit);
    } finally {
      ctx.close();
    }
  };

  registerInit(program, run);
  registerServer(program, run);
  registerAgent(program, run);
  registerSkill(program, run);
  registerMcp(program, run);
  registerMemory(program, run);
  registerSession(program, run);
  registerEvents(program, run);
  registerAttach(program, run, 'alias of session attach');
  registerInput(program, run);
  registerApproval(program, run);
  registerAuth(program, run);
  registerUi(program, run);
  return program;
}
