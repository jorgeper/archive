import boxen from 'boxen';
import { GRUVBOX, type Theme } from './theme.js';

/** Aligned `key  value` lines (keys padded to the longest). */
export function keyValues(theme: Theme, pairs: Array<[string, string]>): string {
  const w = Math.max(0, ...pairs.map(([k]) => k.length));
  return pairs.map(([k, v]) => `${theme.key(k.padEnd(w))}  ${v}`).join('\n');
}

/** A rounded box with an optional title; colored border only when the theme has color. `width` fixes the box width (the body wraps). */
export function panel(theme: Theme, body: string, title?: string, width?: number): string {
  return boxen(body, {
    ...(width === undefined ? {} : { width }),
    padding: { top: 0, bottom: 0, left: 1, right: 1 },
    borderStyle: 'round',
    ...(theme.color ? { borderColor: GRUVBOX.bg3 } : {}),
    ...(title === undefined ? {} : { title: theme.brand(title), titleAlignment: 'left' as const }),
  });
}

export const list = (items: readonly string[], none = 'none'): string => (items.length === 0 ? none : items.join(', '));

/** 3725 → "1h 2m 5s". */
export function duration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [h > 0 ? `${h}h` : '', h > 0 || m > 0 ? `${m}m` : '', `${s % 60}s`].filter((p) => p !== '');
  return parts.join(' ');
}

export const success = (theme: Theme, msg: string): string => `${theme.ok(theme.symbol.tick)} ${msg}`;

/** Greedy word wrap of plain text to `width` columns, each line prefixed by `indent`. */
export function wrap(text: string, width: number, indent = ''): string {
  const lines: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    if (cur !== '' && cur.length + 1 + word.length > width) {
      lines.push(cur);
      cur = word;
    } else cur = cur === '' ? word : `${cur} ${word}`;
  }
  if (cur !== '') lines.push(cur);
  return lines.map((l) => indent + l).join('\n');
}
