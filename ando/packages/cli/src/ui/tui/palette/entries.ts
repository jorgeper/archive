import { promptSummary } from '../../../commands/input.js';
import { shortId } from '../../notable.js';
import { type Action, type ActionContext, enabledOf, liveActions, type PaletteMode } from '../actions/registry.js';
import { cliCommandWords, refusalFor, tokenize } from '../commands.js';
import type { Tab } from '../model.js';
import { scoreMatch } from './match.js';

/** One palette row: an action on the selection, a jump to a list item, or a hand-off to the `:` runner. */
export type PaletteEntry =
  | { kind: 'action'; action: Action; label: string; target: string; disabled: string | null }
  | { kind: 'goto'; label: string; target: string; tab: Tab; id: string }
  | { kind: 'cli'; line: string }
  | { kind: 'refused'; line: string; reason: string };

export type GotoEntry = Extract<PaletteEntry, { kind: 'goto' }>;

const HISTORY_CAP = 20;
/** The ids of the actions last chosen from the palette, newest first, unique (process lifetime). */
let history: string[] = [];

/** Records that the action `id` was chosen from the palette. */
export function rememberAction(id: string): void {
  history = [id, ...history.filter((x) => x !== id)].slice(0, HISTORY_CAP);
}

export function paletteHistory(): string[] {
  return history;
}

/** Tests: forget every chosen action. */
export function resetPaletteHistory(): void {
  history = [];
}

/** The palette's own action and the tab switches (`1`–`6`) are not listed. */
const listed = (a: Action): boolean => a.id !== 'ui.palette' && !a.id.startsWith('ui.tab.');

/** The agent of the session `id`, or the id when the session is not listed. */
const agentOf = (ctx: ActionContext, sessionId: string): string => ctx.snapshot.sessions.find((x) => x.id === sessionId)?.agent_name ?? sessionId;

/** What the selected row is called, for the target column: `agent · task`, the agent, `agent · summary`, a name. */
function selectionName(ctx: ActionContext): string {
  const s = ctx.snapshot;
  switch (ctx.tab) {
    case 'sessions': {
      const x = s.sessions.find((r) => r.id === ctx.selected);
      return x === undefined ? '' : `${x.agent_name} · ${x.task_objective}`;
    }
    case 'agents':
      return s.agents.find((a) => a.id === ctx.selected)?.definition.name ?? '';
    case 'inbox': {
      const r = s.inbox.find((x) => x.id === ctx.selected);
      return r === undefined ? '' : `${agentOf(ctx, r.session_id)} · ${promptSummary(r)}`;
    }
    case 'skills':
    case 'mcp':
      return ctx.selected ?? '';
    case 'server':
      return '';
  }
}

/** The CLI entry for `line` (a `:` query, or text nothing matched): refused with the reason, or runnable. */
function cliEntry(line: string): PaletteEntry[] {
  if (line === '') return [];
  let refused: string | null = null;
  try {
    refused = refusalFor(tokenize(line));
  } catch {
    // An unterminated quote: the runner reports it.
  }
  return [refused === null ? { kind: 'cli', line } : { kind: 'refused', line, reason: refused }];
}

/** The first word of `line` as the runner reads it (`ando` dropped), or undefined. */
function firstWord(line: string): string | undefined {
  try {
    return tokenize(line)[0];
  } catch {
    return line.split(/\s+/)[0];
  }
}

const NOUN: Record<Tab, string> = { sessions: 'session', agents: 'agent', inbox: 'input', skills: 'skill', mcp: 'MCP server', server: 'item' };

/**
 * Runs a Go to entry: switches to its tab and selects its item, or, when the item has left the list since the palette
 * listed it (deleted, answered), toasts that it is gone and selects nothing. Whether it went.
 */
export function goTo(e: GotoEntry, ctx: ActionContext): boolean {
  const s = ctx.snapshot;
  const exists =
    e.tab === 'sessions'
      ? s.sessions.some((x) => x.id === e.id)
      : e.tab === 'agents'
        ? s.agents.some((a) => a.id === e.id)
        : e.tab === 'inbox' && s.inbox.some((r) => r.id === e.id);
  if (!exists) {
    ctx.ui.toast('err', `that ${NOUN[e.tab]} is gone`);
    return false;
  }
  ctx.model.setTab(e.tab);
  ctx.model.select(e.tab, e.id);
  return true;
}

/** The text an entry is matched (and drawn) by. */
export const entryLabel = (e: PaletteEntry): string => (e.kind === 'action' || e.kind === 'goto' ? e.label : `Run CLI command: ${e.line}`);

/**
 * The palette's rows for `query`. `all`: the live actions (the tab's group, `ui`, and those also on this tab; minus
 * the palette itself and the tab switches), each targeting the selection when it acts on it, then a Go to entry per
 * session, agent and pending input. The `:` runner (connected only) is the only row for a query starting with `:` or
 * one nothing matches, and the last row for one whose first word is a CLI command (`session list`). `accelerators` (the help): only actions with a key. An empty query puts the `history` ids first;
 * otherwise rows are ranked by `scoreMatch` on their label, declared order breaking ties.
 */
export function paletteEntries(ctx: ActionContext, query: string, history: string[], mode: PaletteMode = 'all'): PaletteEntry[] {
  const connected = ctx.connection.status === 'connected';
  const q = query.trim();
  const runner = mode === 'all' && connected;
  if (q.startsWith(':')) return runner ? cliEntry(q.slice(1).trim()) : [];

  const name = selectionName(ctx);
  const actions: PaletteEntry[] = liveActions(ctx)
    .filter((a) => listed(a) && (mode === 'all' || a.accelerator !== undefined))
    .map((a) => {
      const enabled = enabledOf(a, ctx);
      // An action that also applies with nothing selected does not act on the selection.
      const target = a.applies({ ...ctx, selected: null }) ? '' : name;
      return { kind: 'action', action: a, label: a.label, target, disabled: enabled === true ? null : enabled };
    });
  const s = ctx.snapshot;
  const gotos: PaletteEntry[] = runner
    ? [
        ...s.sessions.map((x): PaletteEntry => ({ kind: 'goto', label: `Go to session · ${x.agent_name} · ${x.task_objective}`, target: shortId(x.id), tab: 'sessions', id: x.id })),
        ...s.agents.map((a): PaletteEntry => ({ kind: 'goto', label: `Go to agent · ${a.definition.name}`, target: a.definition.model.default, tab: 'agents', id: a.id })),
        ...s.inbox.map((r): PaletteEntry => ({ kind: 'goto', label: `Go to input · ${agentOf(ctx, r.session_id)} · ${promptSummary(r)}`, target: r.kind, tab: 'inbox', id: r.id })),
      ]
    : [];
  const all = [...actions, ...gotos];

  if (q === '') {
    const idOf = (e: PaletteEntry): string | null => (e.kind === 'action' ? e.action.id : null);
    const recent = history.flatMap((id) => all.filter((e) => idOf(e) === id));
    return [...recent, ...all.filter((e) => !recent.includes(e))];
  }
  const ranked = all
    .flatMap((e, i) => {
      const score = scoreMatch(q, entryLabel(e));
      return score === null ? [] : [{ e, score, i }];
    })
    .sort((x, y) => y.score - x.score || x.i - y.i)
    .map((x) => x.e);
  if (!runner) return ranked;
  if (ranked.length === 0) return cliEntry(q);
  const word = firstWord(q);
  return word !== undefined && cliCommandWords().has(word) ? [...ranked, ...cliEntry(q)] : ranked;
}
