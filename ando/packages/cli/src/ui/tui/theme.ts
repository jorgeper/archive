import gradient from 'gradient-string';
import type { TextProps } from 'ink';
import { BRAND_COLORS, GRUVBOX } from '../theme.js';

/**
 * The quiet palette (§5b): `accent` marks focus only; `ok` is running, `warn` needs you or is waiting,
 * `danger` failed or destructive; `text`, `muted` and `dim` are everything else.
 */
export type Token = 'accent' | 'ok' | 'warn' | 'danger' | 'text' | 'muted' | 'dim';

export const ACCENT = GRUVBOX.blue;
/** Text drawn on an `ACCENT` fill (the active tab, a primary button, an on chip). */
export const ON_ACCENT = GRUVBOX.bg0;
/** The sidebar's tinted surface. */
export const SURFACE = GRUVBOX.bg1;
/** The selected row's background while its pane has focus; also the popups' fill. */
export const SELECTION = GRUVBOX.bg2;
/** The border of popups on the surface (the action menu, confirms, the palette). */
export const BORDER = GRUVBOX.bg3;
/** The `text` token's foreground: explicit everywhere (one palette, spec §11.1), so light profiles read the same. */
export const TEXT = GRUVBOX.fg;

/** Hues for agent names: the Gruvbox accents that are not state colours (no green, yellow or red). */
export const AGENT_PALETTE: readonly string[] = [GRUVBOX.blue, GRUVBOX.aqua, GRUVBOX.purple, GRUVBOX.orange, GRUVBOX.fg4];

const TOKENS: Record<Token, TextProps> = {
  accent: { color: ACCENT },
  ok: { color: GRUVBOX.green },
  warn: { color: GRUVBOX.yellow },
  danger: { color: GRUVBOX.red },
  text: { color: TEXT },
  muted: { color: GRUVBOX.fg4 },
  dim: { color: GRUVBOX.gray },
};

/**
 * Ink text props for `token` (plus `extra`), or `{}` when colour is off so `--no-color` renders with zero ANSI codes.
 * `dimmed` fades the text: the body behind an open popup.
 */
export function tone(color: boolean, token: Token, extra: TextProps = {}, dimmed = false): TextProps {
  return color ? { ...TOKENS[token], ...extra, ...(dimmed ? { dimColor: true } : {}) } : {};
}


/** A stable colour for an agent name: an FNV-1a hash into `AGENT_PALETTE`. */
export function agentColor(name: string): string {
  let h = 0x811c9dc5;
  for (const ch of name) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 0x01000193);
  return AGENT_PALETTE[(h >>> 0) % AGENT_PALETTE.length] as string;
}

/** `s` painted with the brand gradient, or `s` unchanged without colour. Only the wordmark and progress use it. */
export function brandText(color: boolean, s: string): string {
  return color ? gradient([...BRAND_COLORS])(s) : s;
}
