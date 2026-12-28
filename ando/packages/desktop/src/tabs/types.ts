import type { ActionContext, Group, UiControls } from '../actions/registry.js';
import type { Platform } from '../actions/shortcuts.js';
import type { Point } from '../components/Table.js';
import type { DesktopModel } from '../model/model.js';
import type { DesktopSnapshot } from '../model/snapshot.js';

/** What the shell hands every tab body. */
export type TabProps = {
  model: DesktopModel;
  snapshot: DesktopSnapshot;
  ui: UiControls;
  platform: Platform;
  /** An `ActionContext` for now; `selected` defaults to the tab's selection (a row's id for a row's actions). */
  ctx(selected?: string | null): ActionContext;
  /** Opens `group`'s context menu for `targetId` at `at` (a table's `onMenu`). */
  onMenu(group: Group, targetId: string | null, at: Point): void;
};
