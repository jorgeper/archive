import type { EditResult } from '../editor.js';
import type { FormSpec, FormValues } from '../form/spec.js';
import type { Connection, Focused, Tab, TuiModel, TuiSnapshot } from '../model.js';
import { AGENT_ACTIONS } from './agents.js';
import { INBOX_ACTIONS } from './inbox.js';
import { MCP_ACTIONS } from './mcp.js';
import { SERVER_ACTIONS } from './server.js';
import { SESSION_ACTIONS } from './sessions.js';
import { SKILL_ACTIONS } from './skills.js';
import { UI_ACTIONS } from './ui.js';

export type Group = 'session' | 'agent' | 'inbox' | 'skill' | 'mcp' | 'server' | 'ui';

/** What the palette lists: every live action, Go to and the CLI (`all`), or only actions with a key (`accelerators`, the help). */
export type PaletteMode = 'all' | 'accelerators';

/** What an action may do to the app shell (overlays, focus, toasts); `TuiApp` supplies them. */
export type UiControls = {
  cwd: string;
  toast(kind: 'ok' | 'err' | 'info', text: string): void;
  openForm(spec: FormSpec, submit: (values: FormValues) => Promise<void>): void;
  closeOverlay(): void;
  /** `card` / `composer`: where in the session view the keyboard lands, whichever had it before. */
  focusDetail(opts?: { card?: boolean; composer?: boolean; info?: boolean }): void;
  focusSidebar(): void;
  openCommandLine(prefill?: string): void;
  /** Shows `lines` in the results drawer (where `:` command output goes). */
  showResult(lines: string[]): void;
  /** `mode` 'accelerators' is the help: only actions with a key, each shown with it. */
  openPalette(opts?: { query?: string; mode?: PaletteMode }): void;
  toggleTicker(): void;
  quit(): void;
  /** Wraps `editYamlInEditor(suspend, env, initial)`. */
  editText(initial: string): Promise<EditResult>;
  /** Writes `bytes` straight to the terminal (the mouse's sink); false, and nothing written, without one. */
  writeRaw(bytes: string): boolean;
};

/**
 * The open form an action's `run` was submitted from (form-backed actions only): `state` lives as long as the form
 * (it survives failed submits), and `update` changes the form in place (title, locked fields) while it is still open.
 */
export type FormHandle = {
  state: Record<string, unknown>;
  update(change: (spec: FormSpec) => FormSpec): void;
};

export type ActionContext = {
  tab: Tab;
  snapshot: TuiSnapshot;
  /** The selected id on this tab. */
  selected: string | null;
  focused: Focused | null;
  connection: Connection;
  model: TuiModel;
  ui: UiControls;
  /** Set for a form submit. */
  form?: FormHandle;
};

/** One thing the user can do (§4.2): shown in menus, the palette and (with `bar`) the action bar. */
export type Action = {
  id: string;
  label: string;
  group: Group;
  /**
   * Other tabs whose menu lists this action and where its accelerator is live (while connected), besides its group's
   * own tab: one action, one id, reachable from two tabs (`agents.new` on Sessions).
   */
  alsoOn?: Tab[];
  /** Shown at all in this context. */
  applies(ctx: ActionContext): boolean;
  /** `true`, or why it is greyed out. */
  enabled?(ctx: ActionContext): string | true;
  accelerator?: string;
  /** Red in menus; runs through `confirm` first. */
  danger?: boolean;
  confirm?(ctx: ActionContext): string;
  form?: FormSpec | ((ctx: ActionContext) => FormSpec);
  run(ctx: ActionContext, values?: FormValues): Promise<void>;
  /** Rank in the action bar (lowest first); a function when the rank depends on the tab; undefined = menu only. */
  bar?: number | ((ctx: ActionContext) => number | undefined);
};

/** Declared order: sessions, agents, inbox, skills, mcp, server, ui. */
export const ACTIONS: readonly Action[] = [
  ...SESSION_ACTIONS,
  ...AGENT_ACTIONS,
  ...INBOX_ACTIONS,
  ...SKILL_ACTIONS,
  ...MCP_ACTIONS,
  ...SERVER_ACTIONS,
  ...UI_ACTIONS,
];

const TAB_GROUP: Record<Tab, Group> = { sessions: 'session', agents: 'agent', inbox: 'inbox', skills: 'skill', mcp: 'mcp', server: 'server' };

export function groupOf(tab: Tab): Group {
  return TAB_GROUP[tab];
}

/** The group whose accelerators are live: the tab's, or `server` while disconnected (the Disconnected card replaces every tab). */
function liveGroup(ctx: ActionContext): Group {
  return ctx.connection.status === 'connected' ? groupOf(ctx.tab) : 'server';
}

const rank = (a: Action, ctx: ActionContext): number | undefined => (typeof a.bar === 'function' ? a.bar(ctx) : a.bar);

/** Whether `a` is listed in `group`'s menu: its own group, or a tab in `alsoOn` whose group is `group`. */
const inGroup = (a: Action, group: Group): boolean => a.group === group || (a.alsoOn?.some((t) => TAB_GROUP[t] === group) ?? false);

/** The actions that apply now, in declared order; `group` restricts to one group (and the actions also on its tab). */
export function actionsFor(ctx: ActionContext, group?: Group): Action[] {
  return ACTIONS.filter((a) => (group === undefined || inGroup(a, group)) && a.applies(ctx));
}

/** Whether `a` is live now: in the live group, in `ui`, or also on this tab (while connected). */
const isLive = (a: Action, ctx: ActionContext): boolean =>
  a.group === liveGroup(ctx) || a.group === 'ui' || (ctx.connection.status === 'connected' && (a.alsoOn?.includes(ctx.tab) ?? false));

/**
 * The applicable actions whose accelerators are live now, in declared order: the tab's group, `ui`, and the actions
 * also on this tab; the `server` group (and `ui`) while disconnected. What the palette lists.
 */
export function liveActions(ctx: ActionContext): Action[] {
  return ACTIONS.filter((a) => isLive(a, ctx) && a.applies(ctx));
}

/** The enabled, applicable action bound to `key` in the live group, `ui`, or also on this tab (connected), or null. */
export function acceleratorFor(ctx: ActionContext, key: string): Action | null {
  return ACTIONS.find((a) => a.accelerator === key && isLive(a, ctx) && a.applies(ctx) && (a.enabled?.(ctx) ?? true) === true) ?? null;
}

/** The action bar: applicable actions with a rank, lowest first (declared order breaks ties), at most six. */
export function barFor(ctx: ActionContext): Action[] {
  return ACTIONS.flatMap((a) => {
    const r = a.applies(ctx) ? rank(a, ctx) : undefined;
    return r === undefined ? [] : [{ a, r }];
  })
    .sort((x, y) => x.r - y.r)
    .slice(0, 6)
    .map((x) => x.a);
}

/** `true`, or why `a` is greyed out now. */
export const enabledOf = (a: Action, ctx: ActionContext): string | true => a.enabled?.(ctx) ?? true;

export function findAction(id: string): Action {
  const action = ACTIONS.find((a) => a.id === id);
  if (action === undefined) throw new Error(`unknown action: ${id}`);
  return action;
}
