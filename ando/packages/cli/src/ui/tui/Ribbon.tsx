import gradient from 'gradient-string';
import { Text, useAnimation } from 'ink';
import { useMemo } from 'react';
import { BRAND_COLORS } from '../theme.js';
import { tone } from './theme.js';

export type RibbonProps = { width: number; active: boolean; color: boolean };

/** One painted cell of a gradient-string line (it colours each character on its own). */
const CELL = /\u001b\[[\d;]*m━\u001b\[39m/g;

/**
 * The cells of a brand gradient that runs teal → indigo → orchid → teal across `width`: a loop, so rotating it by
 * any number of cells has no seam. Empty when the terminal has no colour (gradient-string then paints nothing).
 */
function brandCells(width: number): string[] {
  const painted = gradient([...BRAND_COLORS, BRAND_COLORS[0]])('━'.repeat(width));
  const cells = painted.match(CELL) ?? [];
  return cells.length === width ? cells : [];
}

/**
 * The progress ribbon under a running session's header (§5b): one row of `━` in the brand gradient, rotating one cell
 * every 80 ms while `active`; a static `dim` line otherwise; a plain `─` line without colour (no ANSI, no motion).
 * The only gradient besides the wordmark.
 */
export function Ribbon({ width, active, color }: RibbonProps) {
  const cols = Math.max(0, width);
  const moving = active && color && cols > 0;
  const { frame } = useAnimation({ interval: 80, isActive: moving });
  const cells = useMemo(() => (moving ? brandCells(cols) : []), [moving, cols]);
  if (!color) return <Text wrap="truncate">{'─'.repeat(cols)}</Text>;
  if (!moving || cells.length === 0) return <Text {...tone(color, 'dim')} wrap="truncate">{'━'.repeat(cols)}</Text>;
  // The gradient flows left to right: the cell at column i shows the colour that was at i - shift.
  const shift = frame % cols;
  const rotated = [...cells.slice(cols - shift), ...cells.slice(0, cols - shift)];
  return <Text wrap="truncate">{rotated.join('')}</Text>;
}
