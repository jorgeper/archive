import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { cls } from './cls.js';

export type Column<R> = {
  key: string;
  /** Header text (the header row shows only when some column has one). */
  title?: string;
  className?: string;
  width?: number | string;
  render(row: R): ReactNode;
};

export type Point = { x: number; y: number };

export type TableProps<R> = {
  columns: Array<Column<R>>;
  rows: readonly R[];
  /** Default: `row.id`. */
  rowId?: (row: R) => string;
  selectedId: string | null;
  onSelect(id: string): void;
  /** Double-click or Enter. */
  onOpen?(id: string): void;
  /** Right-click, the hovered row's ⋯, or the ContextMenu key / Shift+F10: the menu at the pointer (or the row). */
  onMenu?(id: string, at: Point): void;
  rowClass?(row: R): string | undefined;
  /** The table's accessible name. */
  label?: string;
  /** The one dim line an empty list shows. */
  empty?: string;
  /** The `data-focus` target `ui.focusList` moves to (default `list`); null for the other tables of a screen. */
  focus?: 'list' | null;
};

const defaultId = (row: unknown): string => (row as { id: string }).id;

/** Bottom-left of `el`, for a menu opened from the keyboard. */
const below = (el: Element): Point => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.bottom };
};

/**
 * One line per row, 26px. A click selects, a double-click or Enter opens, a right-click or the hovered row's ⋯
 * opens the menu; ↑/↓, Home/End move the selection. One Tab stop (`data-focus="list"` unless `focus` is null); keys
 * it handles are `preventDefault`ed so the shell's shortcuts skip them, single letters pass through to the registry.
 */
export function Table<R>({ columns, rows, rowId = defaultId, selectedId, onSelect, onOpen, onMenu, rowClass, label, empty, focus = 'list' }: TableProps<R>) {
  const body = useRef<HTMLTableSectionElement>(null);
  const ids = rows.map(rowId);
  const selectedIndex = selectedId === null ? -1 : ids.indexOf(selectedId);

  useEffect(() => {
    if (selectedIndex < 0) return;
    const row = body.current?.children[selectedIndex] as HTMLElement | undefined;
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedIndex]);

  if (rows.length === 0 && empty !== undefined) return <div className="empty">{empty}</div>;

  const menu = (id: string, at: Point): void => {
    if (onMenu === undefined) return;
    onSelect(id);
    onMenu(id, at);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTableElement>): void => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    const last = ids.length - 1;
    const move = (i: number): void => {
      e.preventDefault();
      const id = ids[Math.max(0, Math.min(last, i))];
      if (id !== undefined) onSelect(id);
    };
    switch (e.key) {
      case 'ArrowDown':
        return move(selectedIndex + 1);
      case 'ArrowUp':
        return move(selectedIndex < 0 ? 0 : selectedIndex - 1);
      case 'Home':
        return move(0);
      case 'End':
        return move(last);
      case 'Enter':
        if (selectedId === null || selectedIndex < 0 || onOpen === undefined || e.shiftKey) return;
        e.preventDefault();
        return onOpen(selectedId);
      case 'ContextMenu':
      case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return;
        const row = body.current?.children[selectedIndex];
        if (selectedId === null || row === undefined) return;
        e.preventDefault();
        return menu(selectedId, below(row));
      }
    }
  };

  const titled = columns.some((c) => c.title !== undefined);
  return (
    <table className="table" role="grid" tabIndex={0} data-focus={focus ?? undefined} aria-label={label} onKeyDown={onKeyDown}>
      {titled && (
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.className} style={c.width === undefined ? undefined : { width: c.width }}>
                {c.title}
              </th>
            ))}
            {onMenu !== undefined && <th className="table__more" />}
          </tr>
        </thead>
      )}
      <tbody ref={body}>
        {rows.map((r, i) => {
          const id = ids[i]!;
          const selected = id === selectedId;
          return (
            <tr
              key={id}
              aria-selected={selected}
              className={cls('table__row', selected && 'is-selected', rowClass?.(r))}
              onClick={() => onSelect(id)}
              onDoubleClick={() => onOpen?.(id)}
              onContextMenu={(e: MouseEvent) => {
                if (onMenu === undefined) return;
                e.preventDefault();
                menu(id, { x: e.clientX, y: e.clientY });
              }}
            >
              {columns.map((c) => (
                <td key={c.key} className={c.className} style={!titled && c.width !== undefined ? { width: c.width } : undefined}>
                  {c.render(r)}
                </td>
              ))}
              {onMenu !== undefined && (
                <td className="table__more">
                  <button
                    type="button"
                    className="row-more"
                    aria-label="More actions"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      const fromKeyboard = e.clientX === 0 && e.clientY === 0;
                      menu(id, fromKeyboard ? below(e.currentTarget) : { x: e.clientX, y: e.clientY });
                    }}
                  >
                    ⋯
                  </button>
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
