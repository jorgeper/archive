import { BRAND_GRADIENT } from './brand.js';
import { luminance } from './contrast.js';
import { CSS_VARS, type ThemeTokens } from './tokens.js';

/** Sets every token as a CSS variable on `root`, plus `data-variant` (dark or light, from the window colour). */
export function applyTheme(tokens: ThemeTokens, root: HTMLElement): void {
  for (const key of Object.keys(CSS_VARS) as (keyof ThemeTokens)[]) {
    root.style.setProperty(CSS_VARS[key], tokens[key]);
  }
  root.style.setProperty('--brand-gradient', BRAND_GRADIENT);
  root.dataset.variant = luminance(tokens.bg0) > luminance(tokens.fg0) ? 'light' : 'dark';
}
