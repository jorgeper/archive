import type { MenuItem } from '../components/ContextMenu.js';
import type { StripItem } from '../components/BottomStrip.js';
import { abbreviateHome } from '../model/format.js';
import type { DesktopSnapshot } from '../model/snapshot.js';
import { enabledOf, formOf, labelOf, menuFor, runAction, runSafely, stripFor, type Action, type ActionContext, type Group } from './registry.js';
import { displayKey, type Platform } from './shortcuts.js';

/**
 * `group`'s context menu as the `<ContextMenu>` shows it. With `runAction`'s precedence: an action with a form opens
 * it (no inline question); else one with `confirm` asks inline and then runs (`runSafely`: a failure is an err
 * toast); any other runs straight away.
 */
export function menuItems(ctx: ActionContext, group: Group, platform: Platform): MenuItem[][] {
  const item = (a: Action): MenuItem => {
    const enabled = enabledOf(a, ctx);
    const asks = formOf(a, ctx) === undefined ? a.confirm?.(ctx) : undefined;
    return {
      id: a.id,
      label: labelOf(a, ctx),
      ...(a.key === undefined ? {} : { key: displayKey(a.key, platform) }),
      ...(enabled === true ? {} : { disabled: enabled }),
      ...(a.danger === true ? { danger: true } : {}),
      ...(asks === undefined ? {} : { confirm: asks }),
      run: asks === undefined ? () => runAction(a, ctx) : () => runSafely(a, ctx),
    };
  };
  return menuFor(ctx, group).map((section) => section.map(item));
}

/** The strip's context keys: `stripFor`, each with its key and, when greyed out, the reason. */
export function stripItems(ctx: ActionContext): StripItem[] {
  return stripFor(ctx).map((a) => {
    const enabled = enabledOf(a, ctx);
    return { id: a.id, label: labelOf(a, ctx), ...(a.key === undefined ? {} : { key: a.key }), ...(enabled === true ? {} : { disabled: enabled }) };
  });
}

/** `supervisor v<version> · <home with ~> · <n> clients`, each part only once known. */
export function supervisorLine(s: Pick<DesktopSnapshot, 'serverVersion' | 'home' | 'server'>): string {
  const clients = s.server.status?.clients;
  return [
    s.serverVersion === '' ? null : `supervisor v${s.serverVersion}`,
    s.home === '' ? null : abbreviateHome(s.home),
    clients === undefined ? null : `${clients} ${clients === 1 ? 'client' : 'clients'}`,
  ]
    .filter((p): p is string => p !== null)
    .join(' · ');
}
