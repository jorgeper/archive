import { connected } from './common.js';
import type { Action, ActionContext } from './registry.js';

const onServerTab = (ctx: ActionContext): boolean => ctx.tab === 'server' && connected(ctx);
/** While not connected the Disconnected view replaces every tab, so these apply on any tab. */
const disconnected = (ctx: ActionContext): boolean => !connected(ctx);
/** The Server tab, or the Disconnected view (anywhere). */
const serverView = (ctx: ActionContext): boolean => ctx.tab === 'server' || disconnected(ctx);

/** Greyed out while an attempt is already under way. */
const idle = (ctx: ActionContext): true | string => {
  const c = ctx.snapshot.connection.status;
  return c === 'connecting' ? 'connecting…' : c === 'starting' ? 'starting the supervisor…' : true;
};

export const SERVER_ACTIONS: readonly Action[] = [
  {
    id: 'server.refresh',
    label: 'Refresh',
    group: 'server',
    key: 'Mod+R',
    strip: 0,
    applies: onServerTab,
    run: async (ctx) => {
      await Promise.all([ctx.model.loadAuth(), ctx.model.loadConfig(), ctx.model.loadLog()]);
    },
  },
  { id: 'server.saveConfig', label: 'Save config', group: 'server', key: 'Mod+S', applies: (ctx) => onServerTab(ctx) && ctx.ui.configFormDirty(), run: (ctx) => ctx.ui.saveConfigForm() },
  {
    id: 'server.restart',
    label: 'Restart supervisor',
    group: 'server',
    strip: 1,
    applies: onServerTab,
    confirm: () => 'Restart the supervisor? Running sessions block this.',
    run: (ctx) => ctx.model.restartServer(),
  },
  {
    id: 'server.stop',
    label: 'Stop supervisor…',
    group: 'server',
    danger: true,
    strip: 2,
    applies: onServerTab,
    confirm: () => 'Stop the supervisor? The app disconnects until you start it again.',
    run: (ctx) => ctx.model.stopServer(),
  },
  { id: 'server.start', label: 'Start supervisor', group: 'server', key: 's', strip: 0, applies: disconnected, enabled: idle, run: (ctx) => ctx.model.startSupervisor() },
  { id: 'server.reconnect', label: 'Reconnect', group: 'server', key: 'r', strip: 1, applies: disconnected, enabled: idle, run: (ctx) => ctx.model.reconnect() },
  {
    id: 'server.openLog',
    label: 'Open log file',
    group: 'server',
    applies: (ctx) => serverView(ctx) && ctx.snapshot.server.log !== null,
    run: async (ctx) => {
      const log = ctx.snapshot.server.log;
      if (log !== null) await ctx.ui.native.openPath(log.path);
    },
  },
  {
    id: 'server.openHome',
    label: 'Open Ando home',
    group: 'server',
    applies: (ctx) => serverView(ctx) && ctx.snapshot.home !== '',
    run: (ctx) => ctx.ui.native.openPath(ctx.snapshot.home),
  },
];
