import type { Key } from '../actions/registry.js';
import { displayKey, type Platform } from '../actions/shortcuts.js';
import { cls } from './cls.js';

export type StripItem = { id: string; label: string; key?: Key; disabled?: string };

/** `Open` → `open`, but `MCP …` stays. */
const lowerFirst = (s: string): string => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

/**
 * 24px: the context keys (`⏎ open · s send a message · …`, a disabled one dim with its reason), the fixed
 * `right-click menu · ⌘K everything`, and on the right the supervisor facts. Not a Tab stop.
 */
export function BottomStrip({ actions, platform, right }: { actions: StripItem[]; platform: Platform; right: string }) {
  return (
    <footer className="strip">
      <div className="strip__left">
        {actions.map((a) => (
          <span key={a.id} className={cls('strip-item', a.disabled !== undefined && 'strip-item--disabled')} title={a.disabled}>
            {a.key !== undefined && (
              <>
                <b>{displayKey(a.key, platform)}</b>{' '}
              </>
            )}
            {lowerFirst(a.label)}
          </span>
        ))}
        <span className="strip-item">
          <b>right-click</b> menu
        </span>
        <span className="strip-item">
          <b>{displayKey('Mod+K', platform)}</b> everything
        </span>
      </div>
      <div className="strip__right">{right}</div>
    </footer>
  );
}
