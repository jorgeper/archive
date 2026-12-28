import { displayKey, type Platform } from '../actions/shortcuts.js';
import type { DesktopModel } from '../model/model.js';
import type { DesktopSnapshot } from '../model/snapshot.js';
import { ConnectionBadge } from './ConnectionBadge.js';
import { Stats } from './Stats.js';
import { Tabs } from './Tabs.js';
import { ThemeSwitcher } from './ThemeSwitcher.js';

export type TopBarProps = {
  model: Pick<DesktopModel, 'setTab'>;
  snapshot: DesktopSnapshot;
  platform: Platform;
  /** The ⌘K button: opens the palette. */
  onMenu(): void;
  themeOpen: boolean;
  onTheme(open: boolean): void;
};

/** 32px: the wordmark, the tabs, then on the right the stats, the connection, the theme switcher and ⌘K. */
export function TopBar({ model, snapshot, platform, onMenu, themeOpen, onTheme }: TopBarProps) {
  const palette = displayKey('Mod+K', platform);
  return (
    <header className="topbar">
      <span className="wordmark">ando</span>
      <Tabs tab={snapshot.tab} inboxCount={snapshot.inbox.length} onTab={(t) => model.setTab(t)} />
      <div className="topbar__right">
        <Stats totals={snapshot.totals} />
        <ConnectionBadge connection={snapshot.connection} />
        <ThemeSwitcher open={themeOpen} onOpen={() => onTheme(true)} onClose={() => onTheme(false)} />
        <button type="button" className="topbar__button topbar__palette" aria-label="Everything" title={`Everything (${palette})`} tabIndex={-1} onClick={onMenu}>
          {palette}
        </button>
      </div>
    </header>
  );
}
