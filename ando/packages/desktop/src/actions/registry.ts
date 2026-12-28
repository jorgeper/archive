import type { MemoryEntry } from '@ando/protocol';
import type { FormSpec, FormValues } from '../forms/spec.js';
import type { DesktopModel } from '../model/model.js';
import type { DesktopSnapshot, Tab } from '../model/snapshot.js';
import type { Native } from '../native/native.js';
import { AGENT_ACTIONS } from './agents.js';
import { askedOf, connected, describeError } from './common.js';
import { INBOX_ACTIONS } from './inbox.js';
import { MCP_ACTIONS } from './mcp.js';
import { MEMORY_ACTIONS } from './memory.js';
import { SERVER_ACTIONS } from './server.js';
import { SESSION_ACTIONS } from './sessions.js';
import { SKILL_ACTIONS } from './skills.js';
import { UI_ACTIONS } from './ui.js';

export type Group = 'session' | 'agent' | 'inbox' | 'skill' | 'mcp' | 'memory' | 'server' | 'ui';

/**
 * A shortcut as `keyOf` produces it: a letter (case kept: `a`, `A`), a named key (`Enter`, `Escape`), a printable
 * character (`/`), or modifiers joined with `+` in the order Mod, Ctrl, Meta, Alt, Shift (`Mod+K`, `Mod+Shift+N`).
 * `Mod` is ⌘ on macOS and Ctrl elsewhere.
 */
export type Key = string;

/** One `memory.search` hit. */
export type MemoryHit = { key: string; line: number; text: string };

/** What an action may do to the app shell (overlays, focus, toasts); the shell supplies it (`makeUiControls`). */
export type UiControls = {
  native: Native;
  toast(kind: 'ok' | 'err' | 'info', text: string): void;
  /**
   * Opens `spec`; `submit` runs on submit, and a throw shows under the buttons with the inputs kept. `opts.initial`
   * fills fields over the spec's initials; `opts.error` opens it with a failure already under the buttons.
   */
  openForm(spec: FormSpec, submit: (values: FormValues) => Promise<void>, opts?: { initial?: FormValues; error?: string }): void;
  /** The confirm overlay (`text  [Enter] yes  [Esc] no`) for an action that asks first outside a menu. */
  openConfirm(text: string, onYes: () => Promise<void>, danger: boolean): void;
  closeOverlay(): void;
  /** Whether a menu, the palette, a form, a confirm or the theme switcher is open. */
  overlayOpen(): boolean;
  openPalette(query?: string): void;
  /** The theme switcher popover. */
  openTheme(): void;
  focusComposer(): void;
  /** The first pending input card of the session shown (session detail or Inbox detail). */
  focusCard(): void;
  focusFilter(): void;
  /** Moves the keyboard from the detail pane back to the tab's list. */
  focusList(): void;
  toggleInspector(): void;
  /** Switches to `tab`, selects `id` there when given, and moves the keyboard to the tab's detail pane. */
  goTo(tab: Tab, id?: string): void;
  saveAgentForm(): Promise<void>;
  revertAgentForm(): void;
  agentFormDirty(): boolean;
  saveConfigForm(): Promise<void>;
  configFormDirty(): boolean;
  /** The highlighted memory entry's key (the Memory tab's entry list, or the agent's Memory sub-tab), or null. */
  memoryKey(): string | null;
  /** Shows a read entry in place (the Memory tab's detail, or the agent's Memory sub-tab). */
  showMemoryEntry(agentId: string, entry: MemoryEntry, content: string): void;
  /** Replaces the memory list with `hits` until the search is cleared. */
  showMemoryHits(agentId: string, query: string, hits: MemoryHit[]): void;
};

export type ActionContext = {
  tab: Tab;
  snapshot: DesktopSnapshot;
  /**
   * The row the action is about: the tab's selection, or the row a context menu was opened on. On the Overview it
   * is a session id (session rows), an agent id (agents table) or a request id (needs-you rows).
   */
  selected: string | null;
  model: DesktopModel;
  ui: UiControls;
};

/** One thing the user can do: in context menus, the palette, the bottom strip and (with `key`) the keyboard. */
export type Action = {
  id: string;
  label: string | ((ctx: ActionContext) => string);
  group: Group;
  /** Shown at all in this context. */
  applies(ctx: ActionContext): boolean;
  /** `true`, or why it is greyed out (shown on hover). Absent: always enabled. */
  enabled?(ctx: ActionContext): true | string;
  key?: Key;
  /** Red in menus. */
  danger?: boolean;
  /** When set, the action asks this question first (inline in a menu, `openConfirm` elsewhere). */
  confirm?(ctx: ActionContext): string;
  /** When set, the action opens this form and `run` gets its values on submit. */
  form?: FormSpec | ((ctx: ActionContext) => FormSpec);
  run(ctx: ActionContext, values?: FormValues): Promise<void>;
  /** Rank in the bottom strip (lowest first, at most five shown); undefined = menu and palette only. */
  strip?: number;
  /** Context-menu section (ascending, a separator between sections); undefined = not in the row's menu (palette and key only). */
  section?: number;
};

/** Declared order: sessions, agents, inbox, skills, mcp, memory, server, ui. */
export const ACTIONS: readonly Action[] = [
  ...SESSION_ACTIONS,
  ...AGENT_ACTIONS,
  ...INBOX_ACTIONS,
  ...SKILL_ACTIONS,
  ...MCP_ACTIONS,
  ...MEMORY_ACTIONS,
  ...SERVER_ACTIONS,
  ...UI_ACTIONS,
];

const TAB_GROUP: Record<Tab, Group> = {
  overview: 'session',
  sessions: 'session',
  agents: 'agent',
  inbox: 'inbox',
  skills: 'skill',
  mcp: 'mcp',
  memory: 'memory',
  server: 'server',
};

/** The tab's group. The Overview's rows are sessions; its agents table asks for `'agent'` per row itself. */
export function tabGroup(tab: Tab): Group {
  return TAB_GROUP[tab];
}

const SERVER_ONLY: ReadonlySet<Group> = new Set<Group>(['server']);
/** The Overview shows session rows and agent rows (and `+ New agent`), so both groups' actions apply there. */
const OVERVIEW_GROUPS: ReadonlySet<Group> = new Set<Group>(['session', 'agent']);

/**
 * The groups whose keys and palette entries are live: the tab's (session and agent on the Overview), or `server`
 * while not connected (the Disconnected view). `ui` is always live as well (`inLiveScope`).
 */
function liveGroups(ctx: ActionContext): ReadonlySet<Group> {
  if (!connected(ctx)) return SERVER_ONLY;
  return ctx.tab === 'overview' ? OVERVIEW_GROUPS : new Set<Group>([tabGroup(ctx.tab)]);
}

/** The group whose strip hints show: the tab's single group, or `server` while not connected. */
function stripGroup(ctx: ActionContext): Group {
  return connected(ctx) ? tabGroup(ctx.tab) : 'server';
}

const inLiveScope = (a: Action, ctx: ActionContext): boolean => a.group === 'ui' || liveGroups(ctx).has(a.group);

export const enabledOf = (a: Action, ctx: ActionContext): true | string => a.enabled?.(ctx) ?? true;

export const labelOf = (a: Action, ctx: ActionContext): string => (typeof a.label === 'function' ? a.label(ctx) : a.label);

export const formOf = (a: Action, ctx: ActionContext): FormSpec | undefined => (typeof a.form === 'function' ? a.form(ctx) : a.form);

/** The actions that apply now, in declared order; `group` restricts to one group. */
export function actionsFor(ctx: ActionContext, group?: Group): Action[] {
  return ACTIONS.filter((a) => (group === undefined || a.group === group) && a.applies(ctx));
}

/** The context menu for `group`'s row: applicable actions with a section, by section ascending, declared order within. */
export function menuFor(ctx: ActionContext, group: Group): Action[][] {
  const sections = new Map<number, Action[]>();
  for (const a of actionsFor(ctx, group)) if (a.section !== undefined) sections.set(a.section, [...(sections.get(a.section) ?? []), a]);
  return [...sections.entries()].sort(([x], [y]) => x - y).map(([, list]) => list);
}

/** The bottom strip: the tab's own group's applicable actions with a rank, lowest first (declared order breaks ties), at most five. */
export function stripFor(ctx: ActionContext): Action[] {
  const group = stripGroup(ctx);
  return ACTIONS.filter((a) => a.group === group && a.strip !== undefined && a.applies(ctx))
    .map((a, i) => ({ a, i, r: a.strip ?? 0 }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .slice(0, 5)
    .map((x) => x.a);
}

/** The enabled, applicable action bound to `key` in the live groups or `ui`, or null. */
export function keyFor(ctx: ActionContext, key: Key): Action | null {
  return ACTIONS.find((a) => a.key === key && inLiveScope(a, ctx) && a.applies(ctx) && enabledOf(a, ctx) === true) ?? null;
}

/** Runs `a` without a form; a failure becomes an err toast (`CODE: message`), never a rejection. */
export async function runSafely(a: Action, ctx: ActionContext): Promise<void> {
  try {
    await a.run(ctx);
  } catch (err) {
    ctx.ui.toast('err', describeError(err));
  }
}

/**
 * Runs `a` the way a key press or the palette does: nothing when disabled; its form when it has one (the submit
 * runs it, and the form shows a failure under its buttons); its confirm through `openConfirm` when it asks; else
 * straight away. Outside a form a failure is an err toast; the returned promise never rejects.
 */
export async function runAction(a: Action, ctx: ActionContext): Promise<void> {
  if (enabledOf(a, ctx) !== true) return;
  const spec = formOf(a, ctx);
  if (spec !== undefined) return ctx.ui.openForm(spec, (values) => a.run(ctx, values));
  if (a.confirm !== undefined) return ctx.ui.openConfirm(a.confirm(ctx), () => runSafely(a, ctx), a.danger === true);
  await runSafely(a, ctx);
}

export type PaletteEntry = { id: string; label: string; detail?: string; key?: Key; disabled?: string; run(): Promise<void> };

/** Left out of the palette: opening it from itself, and Back (Esc closes the palette). */
const NOT_IN_PALETTE = new Set(['ui.palette', 'ui.back']);

/**
 * The ⌘K palette: every live, applicable action (disabled ones carry their reason), then, while connected, one
 * `Go to session · <agent> · <task>` per session, `Go to agent · <name>` per agent and `Go to request · <agent> · <asked>`
 * per pending input.
 */
export function paletteFor(ctx: ActionContext): PaletteEntry[] {
  const actions: PaletteEntry[] = ACTIONS.filter((a) => inLiveScope(a, ctx) && !NOT_IN_PALETTE.has(a.id) && a.applies(ctx)).map((a) => {
    const enabled = enabledOf(a, ctx);
    return {
      id: a.id,
      label: labelOf(a, ctx),
      ...(a.key === undefined ? {} : { key: a.key }),
      ...(enabled === true ? {} : { disabled: enabled }),
      run: () => runAction(a, ctx),
    };
  });
  if (!connected(ctx)) return actions;
  const snap = ctx.snapshot;
  const agentName = (sessionId: string): string => snap.sessions.find((s) => s.id === sessionId)?.agent_name ?? 'session';
  const goTo =
    (tab: Tab, id: string) =>
    async (): Promise<void> =>
      ctx.ui.goTo(tab, id);
  return [
    ...actions,
    ...snap.sessions.map((s) => ({ id: `goto.session.${s.id}`, label: `Go to session · ${s.agent_name} · ${s.task_objective}`, detail: s.id, run: goTo('sessions', s.id) })),
    ...snap.agents.map((a) => ({ id: `goto.agent.${a.id}`, label: `Go to agent · ${a.definition.name}`, detail: a.definition.runtime, run: goTo('agents', a.id) })),
    ...snap.inbox.map((r) => ({ id: `goto.request.${r.id}`, label: `Go to request · ${agentName(r.session_id)} · ${askedOf(r)}`, detail: r.kind, run: goTo('inbox', r.id) })),
  ];
}

export function findAction(id: string): Action {
  const action = ACTIONS.find((a) => a.id === id);
  if (action === undefined) throw new Error(`unknown action: ${id}`);
  return action;
}
