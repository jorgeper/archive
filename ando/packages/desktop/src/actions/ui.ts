import { TABS, type Tab } from '../model/snapshot.js';
import { connected } from './common.js';
import type { Action } from './registry.js';

/** Each tab's title, as the top bar shows it. */
export const TAB_TITLES: Record<Tab, string> = {
  overview: 'Overview',
  sessions: 'Sessions',
  agents: 'Agents',
  inbox: 'Inbox',
  skills: 'Skills',
  mcp: 'MCP',
  memory: 'Memory',
  server: 'Server',
};

/** The tabs whose list has a text filter box. */
const FILTERED: ReadonlySet<Tab> = new Set(['sessions', 'agents']);

/** `Mod+1` … `Mod+8`, one per tab in order. */
const TAB_ACTIONS: Action[] = TABS.map((tab, i) => ({
  id: `ui.tab.${tab}`,
  label: `Go to ${TAB_TITLES[tab]}`,
  group: 'ui',
  key: `Mod+${i + 1}`,
  applies: () => true,
  run: async (ctx) => ctx.model.setTab(tab),
}));

export const UI_ACTIONS: readonly Action[] = [
  ...TAB_ACTIONS,
  { id: 'ui.palette', label: 'Everything…', group: 'ui', key: 'Mod+K', applies: () => true, run: async (ctx) => ctx.ui.openPalette() },
  { id: 'ui.theme', label: 'Theme…', group: 'ui', key: 'Mod+T', applies: () => true, run: async (ctx) => ctx.ui.openTheme() },
  { id: 'ui.filter', label: 'Filter', group: 'ui', key: '/', applies: (ctx) => connected(ctx) && FILTERED.has(ctx.tab), run: async (ctx) => ctx.ui.focusFilter() },
  {
    id: 'ui.back',
    label: 'Back',
    group: 'ui',
    key: 'Escape',
    applies: () => true,
    run: async (ctx) => (ctx.ui.overlayOpen() ? ctx.ui.closeOverlay() : ctx.ui.focusList()),
  },
  {
    id: 'ui.pauseFeed',
    label: (ctx) => (ctx.snapshot.feedPaused ? 'Resume live activity' : 'Pause live activity'),
    group: 'ui',
    key: 'Mod+.',
    applies: (ctx) => ctx.tab === 'overview' && connected(ctx),
    run: async (ctx) => ctx.model.toggleFeedPaused(),
  },
];
