import { connected } from './common.js';
import type { Action, ActionContext } from './registry.js';

const onServerTab = (ctx: ActionContext): boolean => ctx.tab === 'server' && connected(ctx);
/** While disconnected the Disconnected card replaces every tab, so these apply on any tab. */
const disconnected = (ctx: ActionContext): boolean => !connected(ctx);

export const SERVER_ACTIONS: readonly Action[] = [
  { id: 'server.refresh', label: 'Refresh', group: 'server', accelerator: 'R', bar: 1, applies: onServerTab, run: (ctx) => ctx.model.loadAuth() },
  {
    id: 'server.stop',
    label: 'Stop supervisor',
    group: 'server',
    accelerator: 'S',
    danger: true,
    bar: 2,
    applies: onServerTab,
    confirm: () => 'Stop the supervisor? The ui will disconnect.',
    run: (ctx) => ctx.model.stopServer(),
  },
  // A key press is the one place the TUI may start a supervisor (§6.9): reconnect honours --no-autostart, start does not.
  {
    id: 'server.reconnect',
    label: 'Reconnect',
    group: 'server',
    accelerator: 'r',
    bar: 1,
    applies: disconnected,
    run: (ctx) => ctx.model.reconnect({ autostart: ctx.model.autostart }),
  },
  {
    id: 'server.start',
    label: 'Start supervisor',
    group: 'server',
    accelerator: 's',
    bar: 2,
    applies: disconnected,
    run: (ctx) => ctx.model.reconnect({ autostart: true }),
  },
];
