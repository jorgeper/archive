import { expect, vi } from 'vitest';

/**
 * Pane title lines under `color: false` (§5b): the sidebar's `TAB  count` and the detail's `TAB`, with a `› `
 * before whichever pane has focus. The count is what tells the sidebar's title from the detail's.
 */
const upper = (tab: string): string => tab.toUpperCase();

/** The sidebar's title while the sidebar has focus: `› SESSIONS  3`. */
export const sidebarFocused = (tab: string): RegExp => new RegExp(`› ${upper(tab)} {2}\\d`);
/** The detail pane's title, focused or not (the body is showing). */
export const detailTitle = (tab: string): RegExp => new RegExp(`${upper(tab)}(?! {2}\\d)`);
/** The detail pane's title while the detail has focus: `› SESSIONS`. */
export const detailFocused = (tab: string): RegExp => new RegExp(`› ${upper(tab)}(?! {2}\\d)`);

/** The column where the detail pane's content starts below 120 columns: the 30-column sidebar, then a 1-column gutter. */
export const DETAIL_COLUMN = 31;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const DOWN = '\u001b[B';
const MENU_WAIT = { timeout: 5000, interval: 20 };
type Screen = { lastFrame: () => string | undefined; stdin: { write: (s: string) => void } };
const plainFrame = (app: Screen): string => (app.lastFrame() ?? '').replace(ANSI, '');

/** The action bar's hint while the menu is open. */
export const MENU_HINT = '↑↓ choose  Enter run  Esc close';
/** The action bar's hint while a form is open. */
export const FORM_HINT = 'Tab next  Enter next/submit  Esc cancel';

/** A row's label without the ` !` that marks a danger row under `color: false`. */
const unmarked = (label: string): string => label.replace(/ !$/, '');

/** The labels of the open action menu's rows, top to bottom (under `color: false`: `│› Label …  a │`). */
export function menuLabels(frame: string): string[] {
  return frame.split('\n').flatMap((l) => {
    const m = /│[› ] (\S(?:.*?\S)?) {2,}\S{0,2} ?│/.exec(l);
    return m === null ? [] : [unmarked(m[1] as string)];
  });
}

/** The highlighted menu row's label, or null when no menu is open. */
const highlighted = (frame: string): string | null => {
  const m = /│› (\S(?:.*?\S)?) {2,}/.exec(frame)?.[1];
  return m === undefined ? null : unmarked(m);
};

/** Opens the action menu with Enter (unless it is open) and moves ↓ until `label` is highlighted; does not run it. */
export async function highlight(app: Screen, label: string): Promise<void> {
  if (!plainFrame(app).includes(MENU_HINT)) app.stdin.write('\r');
  await vi.waitFor(() => expect(plainFrame(app)).toContain(MENU_HINT), MENU_WAIT);
  for (;;) {
    const at = highlighted(plainFrame(app));
    if (at === label) return;
    if (!menuLabels(plainFrame(app)).includes(label)) throw new Error(`the menu has no "${label}": ${menuLabels(plainFrame(app)).join(', ')}`);
    app.stdin.write(DOWN);
    await vi.waitFor(() => expect(highlighted(plainFrame(app))).not.toBe(at), MENU_WAIT);
  }
}

/** Opens the action menu, highlights `label` and runs it with Enter. */
export async function pick(app: Screen, label: string): Promise<void> {
  await highlight(app, label);
  app.stdin.write('\r');
}
