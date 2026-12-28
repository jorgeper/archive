import type { TurnAttachment } from '@ando/protocol';
import { enabledOf, findAction, runAction, type ActionContext } from '../../actions/registry.js';

/** What the composer's text asks for: a message, or one of the composer's own slash commands (as in `ando session attach`). */
export type Composed = { kind: 'send'; text: string; attachments?: TurnAttachment[] } | { kind: 'interrupt' } | { kind: 'stop' } | { kind: 'help' };

/** The composer's own commands (`/help` lists them, the `/` menu offers them first), in order. */
export const SLASH_COMMANDS: ReadonlyArray<{ name: string; what: string }> = [
  { name: '/interrupt', what: 'cancel the running turn' },
  { name: '/stop', what: 'stop the session (asks first)' },
  { name: '/help', what: 'this list' },
];

/** The `/help` toast: the composer's commands with what they do, then where every other `/command` goes. */
export function helpText(): string {
  return `${SLASH_COMMANDS.map((c) => `${c.name} ${c.what}`).join(' · ')} · any other /command goes to the agent · //text sends /text`;
}

/** One entry of the `/` menu: the composer's own commands and pinned skills say what they are; the rest are bare. */
export type SlashEntry = { name: string; what?: string };

/** Ando pins a session's skills through a per-session plugin, so the runtime names them `/ando-ses-<id>:<skill>`. */
const PINNED = /^\/ando-ses-[^:\s]+:(\S+)$/;
/** The runtime's internal commands (`/__remote-workflow`) are not for a person. */
const INTERNAL = /^\/__/;

/**
 * The runtime's commands as the menu shows them: a pinned skill under its short name (`/note-taking`, `skill`),
 * ahead of the rest; internal commands left out; duplicates (and a short name the runtime also has bare) once.
 */
function runtimeEntries(runtime: readonly string[]): SlashEntry[] {
  const skills: SlashEntry[] = [];
  const rest: SlashEntry[] = [];
  for (const name of runtime) {
    if (INTERNAL.test(name)) continue;
    const pinned = PINNED.exec(name);
    if (pinned !== null) skills.push({ name: `/${pinned[1] ?? ''}`, what: 'skill' });
    else rest.push({ name });
  }
  return [...skills, ...rest];
}

/**
 * The `/` menu for `text`: while the text is one `/word` (no space, no second line, `//` excluded) the composer's
 * commands then the runtime's (`runtimeEntries`) whose name starts with it, else null. `/` alone lists them all; no
 * match is an empty list (no menu).
 */
export function slashMenu(text: string, runtime: readonly string[]): SlashEntry[] | null {
  const m = /^\/([^\s/]*)$/.exec(text);
  if (m === null) return null;
  const prefix = `/${m[1] ?? ''}`;
  const seen = new Set<string>();
  return [...SLASH_COMMANDS, ...runtimeEntries(runtime)].filter((e) => {
    if (seen.has(e.name) || !e.name.startsWith(prefix)) return false;
    seen.add(e.name);
    return true;
  });
}

/**
 * The text to send for what the box holds: a leading pinned skill's short name (`/note-taking …`) becomes the
 * runtime's full command (`/ando-ses-<id>:note-taking …`), unless the runtime has that short name itself; anything
 * else is sent as typed.
 */
export function expandAlias(text: string, runtime: readonly string[]): string {
  const m = /^\/(\S+)/.exec(text);
  if (m === null || runtime.includes(`/${m[1] ?? ''}`)) return text;
  const full = runtime.find((name) => PINNED.exec(name)?.[1] === m[1]);
  return full === undefined ? text : full + text.slice(m[0].length);
}

/**
 * Reads the composer's text: blank is nothing (null); `//text` sends `/text`; `/interrupt`, `/stop` and `/help` are
 * the composer's commands; any other text, `/command`s included, is a message sent as typed (the runtime runs its
 * own commands; leading whitespace only matters for spotting a command, so pasted indentation survives).
 */
export function parseComposer(raw: string): Composed | null {
  const head = raw.trimStart();
  if (head.trim() === '') return null;
  if (head.startsWith('//')) return { kind: 'send', text: raw.replace('//', '/') };
  if (!head.startsWith('/')) return { kind: 'send', text: raw };
  const name = head.slice(1).split(/\s+/)[0] ?? '';
  switch (name) {
    case 'interrupt':
      return { kind: 'interrupt' };
    case 'stop':
      return { kind: 'stop' };
    case 'help':
      return { kind: 'help' };
    default:
      return { kind: 'send', text: raw };
  }
}

/** Runs a session action from a command; when it cannot run now its reason is an info toast. */
async function sessionAction(id: string, ctx: ActionContext): Promise<void> {
  const action = findAction(id);
  const enabled = enabledOf(action, ctx);
  if (enabled !== true) return ctx.ui.toast('info', enabled);
  await runAction(action, ctx);
}

/**
 * Carries out `c` for the session `ctx` is about: a message through `model.send`, `/interrupt` and `/stop` through
 * the registry (Stop asks through `ui.openConfirm`), help as an info toast. True when the composer may clear: a
 * message that was sent, or any command (a command's failure is its own toast); false when the send failed.
 */
export async function runComposed(c: Composed, ctx: ActionContext): Promise<boolean> {
  switch (c.kind) {
    case 'send':
      return c.attachments === undefined ? ctx.model.send(c.text) : ctx.model.send(c.text, c.attachments);
    case 'interrupt':
      await sessionAction('sessions.interrupt', ctx);
      return true;
    case 'stop':
      await sessionAction('sessions.stop', ctx);
      return true;
    case 'help':
      ctx.ui.toast('info', helpText());
      return true;
  }
}
