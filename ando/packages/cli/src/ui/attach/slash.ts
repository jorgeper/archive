export type SlashCommand = { kind: 'detach' } | { kind: 'interrupt' } | { kind: 'stop' } | { kind: 'help' } | { kind: 'message'; text: string };

const COMMANDS: Readonly<Record<string, SlashCommand>> = {
  '/detach': { kind: 'detach' },
  '/interrupt': { kind: 'interrupt' },
  '/stop': { kind: 'stop' },
  '/help': { kind: 'help' },
};

/**
 * What the composer's text means, surrounding whitespace ignored: one of the four slash commands, an unknown
 * `/command` (→ help), `//text` (→ the message `/text`), or a message (empty when there is no text).
 */
export function parseComposerInput(raw: string): SlashCommand {
  const s = raw.trim();
  if (s.startsWith('//')) return { kind: 'message', text: s.slice(1) };
  if (s.startsWith('/')) return COMMANDS[s.toLowerCase()] ?? { kind: 'help' };
  return { kind: 'message', text: s };
}
