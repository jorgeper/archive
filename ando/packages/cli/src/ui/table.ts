import { stripVTControlCharacters } from 'node:util';
import type { Theme } from './theme.js';

export type Column = { key: string; header: string; align?: 'left' | 'right' };

export const MAX_CELL_WIDTH = 60;
const GAP = '   ';

const width = (s: string): number => stripVTControlCharacters(s).length;

function fit(cell: string): string {
  if (width(cell) <= MAX_CELL_WIDTH) return cell;
  return `${stripVTControlCharacters(cell).slice(0, MAX_CELL_WIDTH - 1)}…`;
}

function pad(cell: string, w: number, align: 'left' | 'right'): string {
  const fill = ' '.repeat(Math.max(0, w - width(cell)));
  return align === 'right' ? fill + cell : cell + fill;
}

/**
 * Fixed-width columns padded to the widest cell (at most 60 chars, longer cells end in `…`), a header row and a
 * rule line. Cells are printed as given: no ANSI is added inside them (the theme only styles header and rule).
 */
export function table(rows: Array<Record<string, string>>, columns: Column[], opts: { theme?: Theme } = {}): string {
  const header = opts.theme?.bold ?? ((s: string) => s);
  const dim = opts.theme?.dim ?? ((s: string) => s);
  const body = rows.map((r) => columns.map((c) => fit(r[c.key] ?? '')));
  const widths = columns.map((c, i) => Math.max(width(c.header), ...body.map((cells) => width(cells[i] ?? ''))));
  const render = (cells: string[], style: (s: string) => string = (s) => s): string =>
    cells
      .map((cell, i) => pad(style(cell), widths[i] ?? 0, columns[i]?.align ?? 'left'))
      .join(GAP)
      .trimEnd();
  const lines = [
    render(columns.map((c) => c.header), header),
    dim(widths.map((w) => '─'.repeat(w)).join(GAP)),
    ...body.map((cells) => render(cells)),
  ];
  return lines.join('\n');
}
