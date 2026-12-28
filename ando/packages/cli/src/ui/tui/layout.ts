export const MIN_COLUMNS = 80;
export const MIN_ROWS = 24;

const SIDEBAR_COLUMNS = 30;
const WIDE_COLUMNS = 120;
/** The header and the footer, one row each. */
const CHROME_ROWS = 2;

export type Layout = { sidebar: number; detail: number; body: number; ticker: number };

/** Region sizes (§6.2): a 30-column sidebar, or 40% on wide terminals; the body is what the chrome and ticker leave. */
export function layout(columns: number, rows: number, tickerRows: number): Layout {
  const sidebar = columns >= WIDE_COLUMNS ? Math.floor(columns * 0.4) : SIDEBAR_COLUMNS;
  return { sidebar, detail: columns - sidebar, body: Math.max(0, rows - CHROME_ROWS - tickerRows), ticker: tickerRows };
}

/** `s` cut to `width` columns with a trailing ellipsis. */
export function clip(s: string, width: number): string {
  if (width <= 0) return '';
  const chars = [...s];
  return chars.length <= width ? s : `${chars.slice(0, Math.max(0, width - 1)).join('')}…`;
}

/** `text` word-wrapped into lines of at most `width` cells (a longer word is cut), at most `maxLines`, the last clipped. */
export function wrapWords(text: string, width: number, maxLines: number): string[] {
  const len = (s: string): number => [...s].length;
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter((w) => w !== '')) {
    while (len(word) > width) {
      if (line !== '') lines.push(line);
      line = '';
      lines.push([...word].slice(0, width).join(''));
      word = [...word].slice(width).join('');
    }
    if (line !== '' && len(line) + 1 + len(word) <= width) line = `${line} ${word}`;
    else {
      if (line !== '') lines.push(line);
      line = word;
    }
  }
  if (line !== '') lines.push(line);
  return lines.length <= maxLines ? lines : [...lines.slice(0, maxLines - 1), clip(lines.slice(maxLines - 1).join(' '), width)];
}

/** The first row shown so that `selected` is in a window of `size` rows over `n` (centred where it can be). */
export const windowStart = (selected: number, size: number, n: number): number => Math.max(0, Math.min(selected - Math.floor(size / 2), n - size));
