import gradient from 'gradient-string';
import { BRAND_COLORS, makeTheme } from './theme.js';

/** Ando's own block wordmark, lowercase "ando", three rows. */
const WORDMARK = [
  '▄▀▀▄ █▀▀▄ █▀▀▄ ▄▀▀▄',
  '█▄▄█ █  █ █  █ █  █',
  '▀  ▀ ▀  ▀ ▀▀▀   ▀▀ ',
].map((l) => l.trimEnd());

export const TAGLINE = 'local-first agent sessions';

/** The wordmark (gradient when `color`), then the tagline and version. Never printed under `--json`. */
export function banner(version: string, color = true): string {
  const t = makeTheme(color);
  const art = WORDMARK.join('\n');
  const mark = color ? gradient([...BRAND_COLORS]).multiline(art) : art;
  return `\n${mark}\n${t.dim(`${TAGLINE} · v${version}`)}\n`;
}
