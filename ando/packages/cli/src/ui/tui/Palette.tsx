import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { useRef, useState } from 'react';
import type { ActionContext, PaletteMode } from './actions/registry.js';
import { clip, windowStart } from './layout.js';
import { Clickable } from './mouse/ClickRegistry.js';
import { entryLabel, type PaletteEntry, paletteEntries, paletteHistory } from './palette/entries.js';
import { BORDER, tone, SELECTION, SURFACE } from './theme.js';

/** The most rows the palette shows at once; the list scrolls to keep the highlighted one in view. */
export const PALETTE_ROWS = 12;
export const PALETTE_WIDTH = 72;
/** The action bar's hint while the palette is open. */
export const PALETTE_HINT = 'type to filter  ↑↓ choose  Enter run  Esc close';

/** The popup's width on a `cols`-wide screen. */
export const paletteWidth = (cols: number): number => Math.min(PALETTE_WIDTH, cols - 4);

/** The popup's height (borders included) with `rows` list rows visible. */
export const paletteHeight = (rows: number): number => Math.max(1, rows) + 4;

/** Why `e` cannot run, or null. */
const reasonOf = (e: PaletteEntry): string | null => (e.kind === 'action' ? e.disabled : e.kind === 'refused' ? e.reason : null);

/** The right-hand cell of an entry: its target (else the reason it cannot run) and its key. */
function rightOf(e: PaletteEntry): { text: string; key: string } {
  switch (e.kind) {
    case 'action':
      return { text: e.target !== '' ? e.target : (e.disabled ?? ''), key: e.action.accelerator ?? '' };
    case 'goto':
      return { text: e.target, key: '' };
    case 'cli':
      return { text: '', key: '' };
    case 'refused':
      return { text: e.reason, key: '' };
  }
}

/** Whether Enter does something on `e`. */
export const runnable = (e: PaletteEntry): boolean => reasonOf(e) === null;

/** The narrowest target column next to a label. */
const MIN_TARGET = 12;
/** Marker, space, the gap after the label, and ` kk ` (the key) around the label and target columns. */
const CHROME = 8;

export type PaletteProps = {
  ctx: ActionContext;
  mode: PaletteMode;
  initialQuery: string;
  width: number;
  /** List rows shown at once. */
  rows: number;
  color: boolean;
  /** Enter on a runnable entry. */
  onChoose: (entry: PaletteEntry) => void;
  onClose: () => void;
};

/**
 * The command palette (§4.4): `⌕` and the query on the first row, a rule, then the matching entries, each its label,
 * its target in `muted` and its key in `dim` at the right. Disabled rows are dim, with the reason in the target's
 * place when there is no target, else on a line under the highlighted row. The accent marks the highlighted row only. It owns every key while open (the shell's handler stands aside): typing
 * edits the query (`/` included), ↑/↓ and PgUp/PgDn move, Enter runs, Esc closes.
 */
export function Palette({ ctx, mode, initialQuery, width, rows, color, onChoose, onClose }: PaletteProps) {
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState(0);
  // The query before the last edit: a Ctrl-letter chord reaches ink-text-input as its letter, which is then undone.
  const latest = useRef(initialQuery);
  const before = useRef(initialQuery);
  const entries = paletteEntries(ctx, query, paletteHistory(), mode);
  const at = Math.max(0, Math.min(index, entries.length - 1));
  const size = Math.max(1, Math.min(rows, PALETTE_ROWS));

  /** A click on a row: runs it when it can run, else highlights it (which shows why not). */
  const clickRow = (i: number): void => {
    const e = entries[i];
    if (e === undefined) return;
    setIndex(i);
    if (runnable(e)) onChoose(e);
  };
  const edit = (v: string): void => {
    before.current = latest.current;
    latest.current = v;
    setQuery(v);
    setIndex(0);
  };
  useInput((input, key) => {
    if (key.escape) return onClose();
    if (key.upArrow) return setIndex(Math.max(0, at - 1));
    if (key.downArrow) return setIndex(Math.min(entries.length - 1, at + 1));
    if (key.pageUp) return setIndex(Math.max(0, at - size));
    if (key.pageDown) return setIndex(Math.min(entries.length - 1, at + size));
    if (key.return) {
      const e = entries[at];
      if (e !== undefined && runnable(e)) onChoose(e);
      return;
    }
    // Ctrl-C quits (ink-text-input ignores it); any other Ctrl-letter was typed as its letter.
    if (key.ctrl && /^[a-z]$/.test(input) && input !== 'c') {
      // After every listener of this key press has run (ink-text-input's insert among them, in either order).
      queueMicrotask(() => {
        latest.current = before.current;
        setQuery(before.current);
      });
    }
  });

  const inner = Math.max(10, width - 2);
  // A highlighted disabled row whose reason is not in its right cell gets a line under it (as in the menu), taken
  // from the list so the popup keeps its height.
  const current = entries[at];
  const why = current === undefined ? null : reasonOf(current);
  const whyLine = why !== null && current !== undefined && rightOf(current).text !== why ? why : null;
  const visible = whyLine === null ? size : Math.max(1, size - 1);
  const start = windowStart(at, visible, entries.length);
  const shown = entries.slice(start, start + visible);
  const withRight = shown.filter((e) => rightOf(e).text !== '');
  const labelWidth = Math.max(1, Math.min(Math.max(0, ...withRight.map((e) => [...entryLabel(e)].length)), inner - CHROME - MIN_TARGET));
  const box = { borderStyle: 'round' as const, width, flexDirection: 'column' as const, ...(color ? { borderColor: BORDER, backgroundColor: SURFACE } : {}) };
  const rule = mode === 'accelerators' ? `── keys ${'─'.repeat(Math.max(0, inner - 8))}` : '─'.repeat(inner);

  return (
    <Clickable id="palette" onWheel={(dy) => setIndex(Math.max(0, Math.min(entries.length - 1, at + Math.sign(dy))))} {...box}>
      <Box width={inner} height={1} overflow="hidden">
        <Text {...tone(color, 'muted')}>{' ⌕ '}</Text>
        <Text {...tone(color, 'text')}>
          <TextInput value={query} onChange={edit} onSubmit={() => undefined} focus showCursor />
        </Text>
        {/* Blanks over whatever the popup covers (the cursor takes one cell after the text). */}
        <Text>{' '.repeat(Math.max(0, inner - 4 - [...query].length))}</Text>
      </Box>
      <Text {...tone(color, 'dim')}>{rule}</Text>
      {shown.length === 0 ? <Text {...tone(color, 'dim')}>{clip('  no matches', inner).padEnd(inner)}</Text> : null}
      {shown.flatMap((e, i) => {
        const on = start + i === at;
        const right = rightOf(e);
        const disabled = reasonOf(e) !== null;
        const label = entryLabel(e);
        const cols = right.text === '' ? { label: inner - CHROME + 2, right: 0 } : { label: labelWidth, right: inner - CHROME - labelWidth };
        const labelToken = disabled ? 'dim' : on ? 'accent' : 'text';
        const row = (
          <Clickable key={`${start + i}:${label}`} id={`palette:${start + i}:${label}`} onClick={() => clickRow(start + i)}>
            <Text {...(color && on ? { backgroundColor: SELECTION } : {})}>
              <Text>{on && !color ? '›' : ' '}</Text>
              <Text {...tone(color, labelToken, on && !disabled ? { bold: true } : {})}>{` ${clip(label, cols.label).padEnd(cols.label)}`}</Text>
              {cols.right > 0 ? <Text {...tone(color, disabled ? 'dim' : 'muted')}>{`  ${clip(right.text, cols.right).padEnd(cols.right)}`}</Text> : null}
              <Text {...tone(color, 'dim')}>{` ${right.key.padStart(2)} `}</Text>
            </Text>
          </Clickable>
        );
        return on && whyLine !== null
          ? [
              row,
              <Text key={`${start + i}:why`} {...tone(color, 'dim')}>
                {clip(`    ${whyLine}`, inner).padEnd(inner)}
              </Text>,
            ]
          : [row];
      })}
    </Clickable>
  );
}
