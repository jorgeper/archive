import type { Command } from 'commander';

/**
 * How each CLI command is reached from `ando ui` (§4.10): a registry action, a tab or detail pane showing the same
 * data, the `:` line / palette runner, or refused by `refusalFor`. A CLI command missing here fails the build.
 */
export type Parity = { kind: 'action'; id: string } | { kind: 'view'; where: string } | { kind: 'runner' } | { kind: 'refused' };

const action = (id: string): Parity => ({ kind: 'action', id });
const view = (where: string): Parity => ({ kind: 'view', where });
const RUNNER: Parity = { kind: 'runner' };
const REFUSED: Parity = { kind: 'refused' };

export const PARITY: Record<string, Parity> = {
  'agent create': action('agents.new'),
  'agent list': view('Agents tab'),
  'agent show': view('Agents detail'),
  'agent update': action('agents.edit'),
  'agent clone': action('agents.clone'),
  'agent delete': action('agents.delete'),
  // The session view is the attach.
  attach: REFUSED,
  'session attach': REFUSED,
  'auth status': view('Server detail, auth section'),
  'auth setup': RUNNER,
  // `events --follow` is refused by `refusalFor`; other flag combinations go through the runner.
  events: view('the ticker'),
  init: REFUSED,
  'input list': view('Inbox tab'),
  'input show': view('Inbox detail'),
  'input respond': action('inbox.answer'),
  'approval list': view('Inbox tab'),
  'approval respond': action('inbox.answer'),
  'mcp add': action('mcp.add'),
  'mcp list': view('MCP tab'),
  'mcp show': view('MCP detail'),
  'mcp remove': action('mcp.remove'),
  'memory list': view('Agent detail, memory section'),
  'memory read': action('agents.memoryRead'),
  'memory write': action('agents.memoryWrite'),
  'memory search': action('agents.memorySearch'),
  // The Disconnected card's [ Start supervisor ].
  'server start': action('server.start'),
  'server status': view('Server tab'),
  'server stop': action('server.stop'),
  'session create': action('sessions.new'),
  'session list': view('Sessions tab'),
  'session turns': view('the log viewport'),
  'session show': view('Show info'),
  'session send': action('sessions.send'),
  'session observe': view('the live session view'),
  'session delete': action('sessions.delete'),
  // Not in the §4.10 table, which omits the lifecycle commands; each is its registry action.
  'session interrupt': action('sessions.interrupt'),
  'session stop': action('sessions.stop'),
  'session resume': action('sessions.resume'),
  'session complete': action('sessions.complete'),
  'session reopen': action('sessions.reopen'),
  'skill add': action('skills.add'),
  'skill list': view('Skills tab'),
  'skill show': view('Skills detail'),
  'skill remove': action('skills.remove'),
  ui: REFUSED,
};

/** Every leaf command of `program` as `'group sub'` (or `'name'` at the top), recursively, sorted; aliases excluded. */
export function cliCommandNames(program: Command): string[] {
  const walk = (cmd: Command, prefix: string[]): string[] =>
    cmd.commands.flatMap((sub) => {
      const path = [...prefix, sub.name()];
      return sub.commands.length > 0 ? walk(sub, path) : [path.join(' ')];
    });
  return walk(program, []).sort();
}
