/**
 * How each CLI command is reached from the desktop app: a registry action, a tab or detail showing the same data,
 * or refused with a reason. `docs/commands.md` is generated from this table; a CLI command missing here fails the
 * build (`test/parity.test.ts`).
 */
export type Parity = { kind: 'action'; id: string } | { kind: 'view'; where: string } | { kind: 'refused'; reason: string };

/** The part of commander's `Command` the walker reads (structural, so the app does not depend on commander). */
export type Command = { name(): string; readonly commands: readonly Command[] };

const action = (id: string): Parity => ({ kind: 'action', id });
const view = (where: string): Parity => ({ kind: 'view', where });
const refused = (reason: string): Parity => ({ kind: 'refused', reason });

const NO_ATTACH = refused('the session detail is the live view; nothing to attach');

export const PARITY: Record<string, Parity> = {
  'agent create': action('agents.new'),
  'agent list': view('Agents tab'),
  'agent show': view('Agents detail (the form)'),
  'agent update': action('agents.save'),
  'agent clone': action('agents.clone'),
  'agent delete': action('agents.delete'),
  attach: NO_ATTACH,
  'session attach': NO_ATTACH,
  'auth status': view('Server tab, auth section'),
  'auth setup': view('Server tab, auth section (the instructions)'),
  events: view('Overview, Live activity (filters replace --limit/--all)'),
  init: refused('the app does not create Ando homes; run ando init'),
  'input list': view('Inbox tab'),
  'input show': view('Inbox detail'),
  'input respond': action('inbox.answer'),
  'approval list': view('Inbox tab'),
  'approval respond': action('inbox.allow'),
  'mcp add': action('mcp.add'),
  'mcp list': view('MCP tab'),
  'mcp show': view('MCP detail'),
  'mcp remove': action('mcp.remove'),
  'memory list': view('Memory tab'),
  'memory read': action('memory.read'),
  'memory write': action('memory.write'),
  'memory search': action('memory.search'),
  'server start': action('server.start'),
  'server status': view('Server tab'),
  'server stop': action('server.stop'),
  'session create': action('sessions.new'),
  'session list': view('Sessions tab'),
  'session show': view('Sessions detail, inspector'),
  'session turns': view('Inspector, turns'),
  'session observe': view('Sessions detail, the log'),
  'session send': action('sessions.send'),
  'session delete': action('sessions.delete'),
  'session interrupt': action('sessions.interrupt'),
  'session stop': action('sessions.stop'),
  'session resume': action('sessions.resume'),
  'session complete': action('sessions.complete'),
  'session reopen': action('sessions.reopen'),
  'skill add': action('skills.add'),
  'skill list': view('Skills tab'),
  'skill show': view('Skills detail'),
  'skill remove': action('skills.remove'),
  ui: refused('the terminal UI is parked; this app replaces it'),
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
