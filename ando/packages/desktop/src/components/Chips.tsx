import { useState, type HTMLAttributes, type KeyboardEvent } from 'react';
import { cls } from './cls.js';

export type ChipOption = { value: string; label: string; hint?: string };

export type ChipsProps = {
  options: ChipOption[];
  value: string[];
  onChange(value: string[]): void;
  /** Shows a filter box: typing narrows the unchosen chips, Enter chooses the first match. */
  filterable?: boolean;
  /** The group's name (the filter box is `Filter <label>`). */
  label?: string;
  /** Extra attributes for the first control (a form puts `data-focus` and `id` here). */
  firstProps?: HTMLAttributes<HTMLElement> & { id?: string; 'data-focus'?: string };
};

/**
 * Toggle chips: each option is a button (`aria-pressed`); a click toggles it and a chosen chip's × removes it. With
 * `filterable`, a filter box narrows the chips by label (chosen chips stay in view); Enter there chooses the first
 * unchosen match and clears the filter (an empty filter leaves Enter to the form).
 */
export function Chips({ options, value, onChange, filterable = false, label = 'chips', firstProps }: ChipsProps) {
  const [query, setQuery] = useState('');
  const chosen = new Set(value);
  const q = query.trim().toLowerCase();
  const matches = (o: ChipOption): boolean => q === '' || o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q);
  const shown = options.filter((o) => chosen.has(o.value) || matches(o));
  const toggle = (v: string): void => onChange(chosen.has(v) ? value.filter((x) => x !== v) : [...value, v]);

  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== 'Enter' || q === '') return;
    e.preventDefault();
    const first = options.find((o) => !chosen.has(o.value) && matches(o));
    if (first !== undefined) onChange([...value, first.value]);
    setQuery('');
  };

  return (
    <div className="chips">
      {filterable && (
        <input
          {...firstProps}
          className="chips__filter field-input"
          type="text"
          aria-label={`Filter ${label}`}
          placeholder="filter"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onFilterKey}
        />
      )}
      <div className="chips__list" role="group" aria-label={label}>
        {shown.map((o, i) => {
          const on = chosen.has(o.value);
          return (
            <button
              key={o.value}
              {...(!filterable && i === 0 ? firstProps : {})}
              type="button"
              className={cls('chip', on && 'is-on')}
              aria-pressed={on}
              title={o.hint}
              onClick={() => toggle(o.value)}
            >
              {o.label}
              {on && (
                <span className="chip__x" aria-hidden="true">
                  ×
                </span>
              )}
            </button>
          );
        })}
        {shown.length === 0 && <span className="dim">no matches</span>}
      </div>
    </div>
  );
}
