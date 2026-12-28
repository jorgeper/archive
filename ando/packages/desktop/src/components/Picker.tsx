import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cls } from './cls.js';
import { fuzzyScore } from './Palette.js';

export type PickerOption = { value: string; label: string; hint?: string };

export type PickerProps = { title: string; options: PickerOption[]; onPick(value: string): void; onClose(): void };

/** The options matching `query` (fuzzy on the label, best first, declared order breaking ties). */
function filter(options: PickerOption[], query: string): PickerOption[] {
  if (query.trim() === '') return options;
  return options
    .map((o, i) => ({ o, i, s: fuzzyScore(o.label, query) }))
    .filter((x): x is { o: PickerOption; i: number; s: number } => x.s !== null)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.o);
}

/**
 * The skills / MCP picker: a filter box over a list. Typing filters, ↑/↓ move, Enter (or a click) picks the
 * highlighted option, Esc closes. It owns those keys, so a form around it does not also act on them.
 */
export function Picker({ title, options, onPick, onClose }: PickerProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const shown = useMemo(() => filter(options, query), [options, query]);
  const index = Math.min(active, Math.max(0, shown.length - 1));

  useEffect(() => input.current?.focus(), []);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    (list.current?.children[index] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    const own = e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === 'Escape';
    if (!own || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'ArrowDown') setActive(Math.min(index + 1, shown.length - 1));
    else if (e.key === 'ArrowUp') setActive(Math.max(index - 1, 0));
    else if (e.key === 'Escape') onClose();
    else {
      const o = shown[index];
      if (o !== undefined) onPick(o.value);
    }
  };

  return (
    <div className="picker" role="dialog" aria-label={title}>
      <div className="picker__title">{title}</div>
      <input
        ref={input}
        className="picker__input field-input"
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={shown[index] === undefined ? undefined : `${listId}-${index}`}
        placeholder="filter"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <ul ref={list} id={listId} className="picker__list" role="listbox" aria-label={title}>
        {shown.map((o, i) => (
          <li
            key={o.value}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === index}
            className={cls('picker__option', i === index && 'is-active')}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(o.value)}
          >
            <span className="picker__label">{o.label}</span>
            {o.hint !== undefined && <span className="picker__hint dim">{o.hint}</span>}
          </li>
        ))}
      </ul>
      {shown.length === 0 && <div className="empty">no matches</div>}
    </div>
  );
}
