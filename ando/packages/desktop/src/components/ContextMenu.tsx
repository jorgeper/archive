import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cls } from './cls.js';

export type MenuItem = {
  id: string;
  label: string;
  /** The shortcut as the platform prints it (`displayKey`). */
  key?: string;
  /** Why it is greyed out; absent: enabled. */
  disabled?: string;
  danger?: boolean;
  /** Asked inline before `run` (the menu body becomes `<confirm>  [Enter] yes  [Esc] no`). */
  confirm?: string;
  run(): void | Promise<void>;
};

const MARGIN = 4;

/**
 * The right-click / ⋯ menu at `at`: sections with separators, the shortcut right-aligned and dim, a disabled item
 * dim with its reason (title, and inline on hover), a danger item red. An item with `confirm` swaps the body for
 * the confirm line. ↑/↓ and Enter work from the keyboard; Esc, a click outside or a right-click close it.
 */
export function ContextMenu({ sections, at, onClose }: { sections: MenuItem[][]; at: { x: number; y: number }; onClose(): void }) {
  const root = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState<MenuItem | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [pos, setPos] = useState(at);
  const enabled = sections.flat().filter((i) => i.disabled === undefined);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const r = root.current?.getBoundingClientRect();
    const w = r?.width ?? 0;
    const h = r?.height ?? 0;
    setPos({
      x: Math.max(MARGIN, Math.min(at.x, window.innerWidth - w - MARGIN)),
      y: Math.max(MARGIN, Math.min(at.y, window.innerHeight - h - MARGIN)),
    });
  }, [at.x, at.y, confirming]);

  const latest = useRef({ confirming, active, enabled, onClose });
  latest.current = { confirming, active, enabled, onClose };

  useEffect(() => {
    const run = (item: MenuItem): void => {
      latest.current.onClose();
      void item.run();
    };
    const onKey = (e: KeyboardEvent): void => {
      const { confirming: asking, active: current, enabled: list, onClose: close } = latest.current;
      const take = (): void => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (e.key === 'Escape') {
        take();
        close();
      } else if (asking !== null) {
        if (e.key === 'Enter') {
          take();
          run(asking);
        }
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        take();
        const i = list.findIndex((it) => it.id === current);
        const next = e.key === 'ArrowDown' ? (i + 1) % list.length : (i <= 0 ? list.length : i) - 1;
        setActive(list[next]?.id ?? null);
      } else if (e.key === 'Enter') {
        const item = list.find((it) => it.id === current);
        if (item === undefined) return;
        take();
        if (item.confirm !== undefined) setConfirming(item);
        else run(item);
      }
    };
    const onDown = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) latest.current.onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const activate = (item: MenuItem): void => {
    if (item.disabled !== undefined) return;
    if (item.confirm !== undefined) return setConfirming(item);
    onClose();
    void item.run();
  };

  return (
    <div
      ref={root}
      className="menu"
      role="menu"
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {confirming !== null ? (
        <div className="menu-confirm">
          <span className={cls('menu-confirm__text', confirming.danger === true && 'danger')}>{confirming.confirm}</span>
          {'  '}
          <button
            type="button"
            className="link"
            onClick={() => {
              onClose();
              void confirming.run();
            }}
          >
            [Enter] yes
          </button>
          {'  '}
          <button type="button" className="link" onClick={onClose}>
            [Esc] no
          </button>
        </div>
      ) : (
        sections.map((items, i) => (
          <Fragment key={i}>
            {i > 0 && <div className="menu-sep" role="separator" />}
            {items.map((item) => (
              <div
                key={item.id}
                role="menuitem"
                aria-disabled={item.disabled !== undefined ? true : undefined}
                title={item.disabled}
                className={cls(
                  'menu-item',
                  item.danger === true && 'menu-item--danger',
                  item.disabled !== undefined && 'menu-item--disabled',
                  active === item.id && 'is-active',
                )}
                onMouseEnter={() => setActive(item.disabled === undefined ? item.id : null)}
                onClick={() => activate(item)}
              >
                <span className="menu-item__label">{item.label}</span>
                {item.disabled !== undefined && <span className="menu-item__reason">{item.disabled}</span>}
                {item.key !== undefined && <span className="menu-item__key">{item.key}</span>}
              </div>
            ))}
          </Fragment>
        ))
      )}
    </div>
  );
}
