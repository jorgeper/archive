import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { PaletteEntry } from '../actions/registry.js';
import { displayKey, type Platform } from '../actions/shortcuts.js';
import { cls } from './cls.js';

const RECENT_KEY = 'ando.palette.recent';
const RECENT_CAP = 20;

function readRecent(): string[] {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function remember(id: string): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, RECENT_CAP)));
  } catch {
    // storage blocked: the palette just has no history
  }
}

/**
 * How well `query` matches `label` as a case-insensitive subsequence (lower is better), or null for no match.
 * Each skipped character costs one; a match at the start of the label or of a word is free.
 */
export function fuzzyScore(label: string, query: string): number | null {
  const l = label.toLowerCase();
  const q = query.toLowerCase().trim().replace(/\s+/g, ' ');
  let from = 0;
  let score = 0;
  for (const ch of q) {
    const at = l.indexOf(ch, from);
    if (at < 0) return null;
    const wordStart = at === 0 || l[at - 1] === ' ';
    score += wordStart && at > from ? 1 : at - from;
    from = at + 1;
  }
  return score;
}

/** Matches by score (declared order breaks ties); with no query, the recently chosen first, then the rest. */
function rank(entries: PaletteEntry[], query: string, recent: string[]): PaletteEntry[] {
  if (query.trim() === '') {
    const byId = new Map(entries.map((e) => [e.id, e]));
    const first = recent.map((id) => byId.get(id)).filter((e): e is PaletteEntry => e !== undefined);
    const seen = new Set(first.map((e) => e.id));
    return [...first, ...entries.filter((e) => !seen.has(e.id))];
  }
  return entries
    .map((e, i) => ({ e, i, s: fuzzyScore(e.label, query) }))
    .filter((x): x is { e: PaletteEntry; i: number; s: number } => x.s !== null)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.e);
}

export type PaletteProps = { entries: PaletteEntry[]; query: string; onQuery(q: string): void; onClose(): void; platform: Platform };

/**
 * ⌘K: every action and destination, fuzzy-filtered on the label; ↑/↓ move, Enter (or a click) runs the
 * highlighted entry after closing; a disabled one shows its reason and does nothing. Esc or a click outside closes.
 */
export function Palette({ entries, query, onQuery, onClose, platform }: PaletteProps) {
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [recent] = useState(readRecent);
  const shown = useMemo(() => rank(entries, query, recent), [entries, query, recent]);
  const [active, setActive] = useState(0);
  const index = Math.min(active, Math.max(0, shown.length - 1));

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    (list.current?.children[index] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [onClose]);

  const choose = (entry: PaletteEntry | undefined): void => {
    if (entry === undefined || entry.disabled !== undefined) return;
    remember(entry.id);
    onClose();
    void entry.run();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = shown.length;
      if (n > 0) setActive(e.key === 'ArrowDown' ? (index + 1) % n : (index - 1 + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(shown[index]);
    }
  };

  const optionId = (i: number): string => `palette-option-${i}`;
  return (
    <div className="palette-backdrop">
      <div ref={root} className="palette" role="dialog" aria-label="Everything">
        <input
          className="palette__input"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={shown.length > 0 ? optionId(index) : undefined}
          autoFocus
          spellCheck={false}
          placeholder="Type a command, a session, an agent…"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <ul ref={list} id="palette-list" className="palette__list" role="listbox" aria-label="Results">
          {shown.length === 0 && <li className="empty">no matches</li>}
          {shown.map((entry, i) => (
            <li
              key={entry.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === index}
              aria-disabled={entry.disabled !== undefined ? true : undefined}
              title={entry.disabled}
              className={cls('palette__option', i === index && 'is-active', entry.disabled !== undefined && 'is-disabled')}
              onMouseMove={() => i !== index && setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(entry)}
            >
              <span className="palette__label">{entry.label}</span>
              {entry.detail !== undefined && <span className="palette__detail dim">{entry.detail}</span>}
              {entry.disabled !== undefined && <span className="palette__reason dim">{entry.disabled}</span>}
              {entry.key !== undefined && <span className="palette__key">{displayKey(entry.key, platform)}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
