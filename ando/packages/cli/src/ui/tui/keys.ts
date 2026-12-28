import type { Key } from 'ink';
import { type Action, type ActionContext, acceleratorFor, enabledOf } from './actions/registry.js';
import { type Tab, TABS, type TuiModel } from './model.js';
import type { MenuAnchor, Overlay } from './useOverlay.js';

/** What has the keyboard when no overlay is open (§4.1, §11.2): the header tab strip, the list pane, the detail pane. */
export type FocusTarget = 'header' | 'sidebar' | 'detail';

const PAGE = 10;

/**
 * Tab's cycle (§11.2): header → list → detail → header. The Server tab has no list pane; while disconnected the
 * `sidebar` slot is the card behind the Disconnected screen.
 */
export function focusTargets(tab: Tab, connected: boolean): FocusTarget[] {
  if (!connected) return ['header', 'sidebar'];
  return tab === 'server' ? ['header', 'detail'] : ['header', 'sidebar', 'detail'];
}

export function cycleFocus(at: FocusTarget, targets: FocusTarget[], back: boolean): FocusTarget {
  const i = Math.max(0, targets.indexOf(at));
  return targets[(i + (back ? -1 : 1) + targets.length) % targets.length] ?? at;
}

/**
 * Whether letters are accelerators (Review Focus 1), and so whether `q` quits: only at the top level, where no text
 * input can have the keyboard: the header, the list pane, or the Server tab's detail (which has none). The menu
 * handles its own letters.
 */
export const lettersFree = (at: FocusTarget, tab: Tab, connected: boolean): boolean =>
  at === 'header' || at === 'sidebar' || (at === 'detail' && tab === 'server' && connected);

/** `q` quits exactly where letters are accelerators. */
export const quitAllowed = lettersFree;

export type KeyDeps = {
  model: TuiModel;
  ctx: ActionContext;
  overlay: Overlay;
  /** The open menu's rows and highlighted index. */
  menu: { actions: Action[]; index: number; setIndex: (i: number) => void };
  /** The effective focus (the Server tab's sidebar slot is its detail). */
  focus: FocusTarget;
  setFocus: (f: FocusTarget) => void;
  focusSidebar: () => void;
  /** The focused pane handles its own keys (session view, memory list, inbox card). */
  paneOwnsKeys: boolean;
  openMenu: (anchor: MenuAnchor) => void;
  /** Ctrl-K and `/`: the palette, every live action (mode 'all'). */
  openPalette: () => void;
  closeOverlay: () => void;
  runAction: (a: Action) => void;
  confirmRun: () => void;
  quit: () => void;
  errors: { any: boolean; dismiss: () => void };
  drawer: { open: boolean; close: () => void; page: (dir: -1 | 1) => void };
};

const isLetter = (input: string, key: Key): boolean => input.length === 1 && !key.ctrl && !key.meta;

function menuKey(input: string, key: Key, d: KeyDeps): void {
  const { actions, index, setIndex } = d.menu;
  // Review Focus 2: the row the menu was opened for is gone (or no longer selected) and the close effect has not run
  // yet. The session actions act on the model's current selection, so running now would hit the row that took its
  // place: close instead.
  if (d.overlay?.kind === 'menu' && d.overlay.rowId !== null && d.overlay.rowId !== d.ctx.selected) return d.closeOverlay();
  if (key.escape) {
    d.closeOverlay();
    if (d.overlay?.kind === 'menu' && d.overlay.anchor === 'sidebar') d.focusSidebar();
    return;
  }
  if (key.upArrow) return setIndex(Math.max(0, index - 1));
  if (key.downArrow) return setIndex(Math.min(actions.length - 1, index + 1));
  if (key.return) {
    const a = actions[index];
    // A disabled row shows its reason and does nothing.
    if (a !== undefined && enabledOf(a, d.ctx) === true) d.runAction(a);
    return;
  }
  if (input === 'q' || !isLetter(input, key)) return;
  const a = acceleratorFor(d.ctx, input);
  if (a !== null) d.runAction(a);
}

/** Routes one key press of the shell (everything but Ctrl-C and the too-small screen, which `TuiApp` handles first). */
export function handleKey(input: string, key: Key, d: KeyDeps): void {
  const { overlay, ctx, model } = d;
  const tab = ctx.tab;
  const connected = ctx.connection.status === 'connected';
  // These own every key through their own input handlers.
  if (overlay?.kind === 'command' || overlay?.kind === 'form' || overlay?.kind === 'palette') return;
  // Ctrl-K reaches the palette from anywhere else: a menu or confirm (replaced), or a pane that owns its keys.
  if (key.ctrl && input === 'k') return d.openPalette();
  if (overlay?.kind === 'confirm') {
    if (key.return) d.confirmRun();
    else if (key.escape) d.closeOverlay();
    return;
  }
  if (overlay?.kind === 'menu') return menuKey(input, key, d);
  // The pane owns the keys while it has focus; it hands Tab and Esc back through its `onLeave`.
  if (d.focus === 'detail' && d.paneOwnsKeys && connected) return;
  if (key.escape && d.errors.any) return d.errors.dismiss();
  if (key.tab) return d.setFocus(cycleFocus(d.focus, focusTargets(tab, connected), key.shift));
  if (d.drawer.open && (key.pageUp || key.pageDown)) return d.drawer.page(key.pageUp ? -1 : 1);
  if (key.escape) return d.drawer.open ? d.drawer.close() : d.focusSidebar();
  // `/` too, wherever no text input has the keyboard (the composer, a form and the `:` line returned above).
  if (input === '/' && isLetter(input, key)) return d.openPalette();
  const free = lettersFree(d.focus, tab, connected);
  if (input === 'q' && isLetter(input, key)) return quitAllowed(d.focus, tab, connected) ? d.quit() : undefined;
  if (free && isLetter(input, key)) {
    const a = acceleratorFor(ctx, input);
    if (a !== null) return d.runAction(a);
  }
  const at = TABS.indexOf(tab);
  if (input === ']') return model.setTab(TABS[(at + 1) % TABS.length] ?? tab);
  if (input === '[') return model.setTab(TABS[(at - 1 + TABS.length) % TABS.length] ?? tab);
  // §11.2: the header is a focus stop; ←/→ switch tabs there, Enter or ↓ hands the keyboard to the list pane.
  if (d.focus === 'header') {
    if (key.rightArrow) return model.setTab(TABS[(at + 1) % TABS.length] ?? tab);
    if (key.leftArrow) return model.setTab(TABS[(at - 1 + TABS.length) % TABS.length] ?? tab);
    if (key.return || key.downArrow) return d.setFocus(cycleFocus('header', focusTargets(tab, connected), false));
    return;
  }
  if (key.return) return d.openMenu(d.focus === 'sidebar' && connected ? 'sidebar' : 'detail');
  if (key.upArrow || input === 'k') return model.move(tab, -1);
  if (key.downArrow || input === 'j') return model.move(tab, 1);
  if (key.pageUp) return model.move(tab, -PAGE);
  if (key.pageDown) return model.move(tab, PAGE);
  if (key.home) return model.move(tab, -Infinity);
  if (key.end) return model.move(tab, Infinity);
}
