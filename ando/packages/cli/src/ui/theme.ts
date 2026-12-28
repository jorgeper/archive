import type { ExecutionState } from '@ando/protocol';
import { Chalk } from 'chalk';
import figures from 'figures';

type Paint = (s: string) => string;

export type Theme = {
  color: boolean;
  brand: Paint;
  ok: Paint;
  warn: Paint;
  err: Paint;
  dim: Paint;
  bold: Paint;
  key: Paint;
  value: Paint;
  state: (s: ExecutionState) => string;
  symbol: typeof figures;
};

/** Ando's palette: teal → indigo → orchid. Used by the banner gradient and `brand`. */
export const BRAND_COLORS = ['#2dd4bf', '#818cf8', '#e879f9'] as const;

/**
 * The one palette (spec §11.1): Gruvbox dark, in hex, so the CLI, the attach cards and `ando ui` never mix the
 * terminal's own scheme with Ando's fills. Only the wordmark and the progress ribbon use `BRAND_COLORS`.
 */
export const GRUVBOX = {
  bg0: '#282828',
  bg1: '#3c3836',
  bg2: '#504945',
  bg3: '#665c54',
  fg: '#ebdbb2',
  fg4: '#a89984',
  gray: '#928374',
  red: '#fb4934',
  green: '#b8bb26',
  yellow: '#fabd2f',
  blue: '#83a598',
  purple: '#d3869b',
  aqua: '#8ec07c',
  orange: '#fe8019',
} as const;

/** A theme whose painters are identity functions when `color` is false (zero ANSI codes). */
export function makeTheme(color: boolean): Theme {
  const c = new Chalk({ level: color ? 3 : 0 });
  const g = GRUVBOX;
  const states: Record<ExecutionState, Paint> = {
    created: c.hex(g.gray),
    idle: c.hex(g.gray),
    running: c.hex(g.green),
    waiting_for_input: c.hex(g.yellow),
    interrupted: c.hex(g.gray),
    stopped: c.hex(g.gray),
    failed: c.hex(g.red),
    recovery_required: c.hex(g.red),
  };
  return {
    color,
    brand: c.hex(g.blue).bold,
    ok: c.hex(g.green),
    warn: c.hex(g.yellow),
    err: c.hex(g.red),
    dim: c.hex(g.gray),
    bold: c.bold,
    key: c.hex(g.aqua),
    value: c.hex(g.fg),
    state: (s) => states[s](s),
    symbol: figures,
  };
}
