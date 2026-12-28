import { useRef, type KeyboardEvent } from 'react';
import { TAB_TITLES } from '../actions/ui.js';
import { TABS, type Tab } from '../model/snapshot.js';
import { cls } from './cls.js';

/**
 * The eight tabs, one Tab stop (roving tabindex): ←/→ (and Home/End) move between them. Inbox carries the pending
 * count in the waiting colour while it is non-zero.
 */
export function Tabs({ tab, inboxCount, onTab }: { tab: Tab; inboxCount: number; onTab(tab: Tab): void }) {
  const buttons = useRef(new Map<Tab, HTMLButtonElement>());
  const go = (next: Tab): void => {
    onTab(next);
    buttons.current.get(next)?.focus();
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const i = TABS.indexOf(tab);
    const n = TABS.length;
    const next =
      e.key === 'ArrowRight' ? TABS[(i + 1) % n] : e.key === 'ArrowLeft' ? TABS[(i - 1 + n) % n] : e.key === 'Home' ? TABS[0] : e.key === 'End' ? TABS[n - 1] : undefined;
    if (next === undefined) return;
    e.preventDefault();
    go(next);
  };
  return (
    <div className="tabs" role="tablist" aria-label="Tabs" onKeyDown={onKeyDown}>
      {TABS.map((t) => (
        <button
          key={t}
          ref={(el) => {
            if (el === null) buttons.current.delete(t);
            else buttons.current.set(t, el);
          }}
          type="button"
          role="tab"
          aria-selected={t === tab}
          tabIndex={t === tab ? 0 : -1}
          className={cls('tab', t === tab && 'tab--on')}
          onClick={() => onTab(t)}
        >
          {TAB_TITLES[t]}
          {t === 'inbox' && inboxCount > 0 && <span className="tab__count state-waiting">{inboxCount}</span>}
        </button>
      ))}
    </div>
  );
}
