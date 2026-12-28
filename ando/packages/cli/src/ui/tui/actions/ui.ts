import { type Tab, TABS } from '../model.js';
import { connected } from './common.js';
import type { Action } from './registry.js';

const TITLE: Record<Tab, string> = { sessions: 'Sessions', agents: 'Agents', inbox: 'Inbox', skills: 'Skills', mcp: 'MCP', server: 'Server' };

/** `1`–`6`: one per tab; the palette leaves them out. */
const TAB_ACTIONS: Action[] = TABS.map((tab, i) => ({
  id: `ui.tab.${tab}`,
  label: `${TITLE[tab]} tab`,
  group: 'ui',
  accelerator: String(i + 1),
  applies: () => true,
  run: async (ctx) => ctx.model.setTab(tab),
}));

export const UI_ACTIONS: readonly Action[] = [
  ...TAB_ACTIONS,
  {
    id: 'ui.toggleCompleted',
    label: 'Toggle completed sessions',
    group: 'ui',
    accelerator: 'h',
    applies: (ctx) => ctx.tab === 'sessions',
    run: async (ctx) => ctx.model.toggleHideCompleted(),
  },
  { id: 'ui.ticker', label: 'Toggle ticker size', group: 'ui', accelerator: 't', applies: () => true, run: async (ctx) => ctx.ui.toggleTicker() },
  { id: 'ui.command', label: 'Run CLI command', group: 'ui', accelerator: ':', applies: connected, run: async (ctx) => ctx.ui.openCommandLine() },
  // The help is the palette filtered to actions with accelerators, each row showing its key.
  { id: 'ui.help', label: 'Help', group: 'ui', accelerator: '?', applies: () => true, run: async (ctx) => ctx.ui.openPalette({ mode: 'accelerators' }) },
  // Ctrl-K: a chord, so no single-letter accelerator.
  { id: 'ui.palette', label: 'Command palette', group: 'ui', applies: () => true, run: async (ctx) => ctx.ui.openPalette() },
  // Quits only at the top level (sidebar focused, nothing open); the shell gates that, the registry cannot see focus.
  { id: 'ui.quit', label: 'Quit', group: 'ui', accelerator: 'q', applies: () => true, run: async (ctx) => ctx.ui.quit() },
];
