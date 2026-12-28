import { type AuthStatus, loadConfig } from '@ando/core';
import type { Harness } from '@ando/protocol';
import { type Command, Option } from 'commander';
import type { Ctx, Runner } from '../context.js';
import { keyValues, panel, wrap } from '../ui/format.js';

const HARNESSES = ['claude-code', 'fake'] as const;

/** One sentence from the decisions addendum (§1): who holds credentials and the SDK's API-key policy. */
export const POLICY_NOTE =
  'Ando never stores credentials: the Claude Agent SDK uses ANTHROPIC_API_KEY or your existing Claude Code login, and Anthropic policy says third-party products built on the Agent SDK must use API keys unless approved, so Ando is offered only as a personal, single-user local tool.';

export const SETUP_OPTIONS = [
  {
    id: 'claude-login',
    title: 'Use your Claude Code login (e.g. a Claude subscription)',
    command: 'claude login',
    detail: 'Run it once in a terminal; the Agent SDK picks the login up from ~/.claude.',
  },
  {
    id: 'api-key',
    title: 'Use an Anthropic API key',
    command: 'export ANTHROPIC_API_KEY=...',
    detail:
      'Set it where the supervisor runs; it takes precedence over the login. Restart the supervisor afterwards: ando server stop && ando server start.',
  },
] as const;

function defaultHarness(ctx: Ctx): Harness {
  try {
    return loadConfig(ctx.home).default_harness;
  } catch {
    return 'claude-code';
  }
}

function renderStatus(ctx: Ctx, s: AuthStatus): string {
  const t = ctx.theme;
  const loggedIn = s.logged_in ? t.ok(`${t.symbol.tick} yes`) : t.err(`${t.symbol.cross} no`);
  const body = keyValues(t, [
    ['runtime', s.runtime],
    ['logged in', loggedIn],
    ['source', s.source],
    ['account', s.account ?? t.dim('—')],
    ['plan', s.plan ?? t.dim('—')],
    ['expires', s.expires_at ?? t.dim('—')],
  ]);
  const parts = [body];
  if (!s.logged_in && s.instructions !== '') parts.push('', s.instructions);
  parts.push('', t.dim(POLICY_NOTE));
  return panel(t, parts.join('\n'), 'auth');
}

function renderSetup(ctx: Ctx): string {
  const t = ctx.theme;
  const blocks = SETUP_OPTIONS.map(
    (o, i) => `${t.bold(`${i + 1}. ${o.title}`)}\n     ${t.key(o.command)}\n${t.dim(wrap(o.detail, 64, '   '))}`,
  );
  const body = [
    'Ando implements no login flow. Pick one option, then run ando auth status.',
    '',
    blocks.join('\n\n'),
    '',
    t.dim(POLICY_NOTE),
  ].join('\n');
  return panel(t, body, 'auth setup');
}

export function registerAuth(program: Command, run: Runner): void {
  const auth = program.command('auth').description('check how the agent runtime authenticates');

  auth
    .command('status')
    .description('report the credential source, account, plan and expiry the runtime will use')
    .addOption(new Option('--harness <harness>', 'runtime to ask (default: config default_harness)').choices(HARNESSES))
    .action((opts: { harness?: Harness }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const harness = opts.harness ?? defaultHarness(ctx);
        const status = await (await ctx.client()).call<AuthStatus>('auth.status', { harness });
        ctx.out.result(status, () => renderStatus(ctx, status));
      }),
    );

  auth
    .command('setup')
    .description('explain the two ways to authenticate (no login flow; no network)')
    .action((_opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        ctx.out.result({ options: SETUP_OPTIONS, policy: POLICY_NOTE }, () => renderSetup(ctx));
      }),
    );
}
