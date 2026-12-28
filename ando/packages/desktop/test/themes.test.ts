// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { BRAND_COLORS as CLI_BRAND_COLORS } from '../../cli/src/ui/theme.js';
import {
  BRAND_COLORS,
  BRAND_GRADIENT,
  CSS_VARS,
  DEFAULT_CHOICE,
  THEMES,
  applyTheme,
  contrastRatio,
  hue,
  mix,
  resolveVariant,
  type ThemeTokens,
  type Variant,
} from '../src/theme/index.js';

const cases = THEMES.flatMap((t) =>
  (['dark', 'light'] as const).map((v) => [`${t.id} ${v}`, t[v]] as const),
);

describe('themes', () => {
  it('ships ten themes, Gruvbox first, each with dark and light tokens', () => {
    expect(THEMES).toHaveLength(10);
    expect(THEMES[0]!.id).toBe('gruvbox');
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(10);
    for (const t of THEMES) {
      expect(Object.keys(t.dark).sort()).toEqual(Object.keys(CSS_VARS).sort());
      expect(Object.keys(t.light).sort()).toEqual(Object.keys(CSS_VARS).sort());
    }
    expect(DEFAULT_CHOICE).toEqual({ theme: 'gruvbox', variant: 'dark' });
  });

  it('Gruvbox dark matches the TUI palette', () => {
    expect(THEMES[0]!.dark).toEqual({
      bg0: '#1d2021',
      bg1: '#282828',
      bg2: '#3c3836',
      bg3: '#504945',
      fg0: '#ebdbb2',
      fg1: '#a89984',
      fg2: '#928374',
      accent: '#83a598',
      onAccent: '#1d2021',
      running: '#b8bb26',
      waiting: '#fabd2f',
      idle: '#928374',
      done: '#665c54',
      failed: '#fb4934',
      danger: '#fb4934',
    });
  });

  it.each(cases)('contrast: %s', (_name, k) => {
    const row = mix(k.waiting, k.bg0, 0.05);
    expect(contrastRatio(k.fg0, k.bg0)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(k.fg1, k.bg0)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(k.accent, k.bg0)).toBeGreaterThanOrEqual(3);
    for (const c of [k.running, k.waiting, k.failed, k.danger]) {
      expect(contrastRatio(c, k.bg0)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(c, row)).toBeGreaterThanOrEqual(3);
    }
    expect(contrastRatio(k.done, k.bg0)).toBeGreaterThanOrEqual(2);
    expect(contrastRatio(k.onAccent, k.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(k.idle, k.done)).toBeGreaterThanOrEqual(1.3);
  });

  it.each(cases)('hue: %s', (_name, k) => {
    const inRed = (h: number) => h >= 330 || h <= 20;
    expect(hue(k.running)).toBeGreaterThanOrEqual(60);
    expect(hue(k.running)).toBeLessThanOrEqual(180);
    expect(hue(k.waiting)).toBeGreaterThanOrEqual(25);
    expect(hue(k.waiting)).toBeLessThanOrEqual(65);
    expect(inRed(hue(k.failed))).toBe(true);
    expect(inRed(hue(k.danger))).toBe(true);
  });
});

describe('colour maths', () => {
  it('contrastRatio is WCAG (black on white is 21)', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
  });
  it('hue maps primaries', () => {
    expect(hue('#ff0000')).toBe(0);
    expect(hue('#00ff00')).toBe(120);
    expect(hue('#0000ff')).toBe(240);
  });
  it('mix blends toward the background', () => {
    expect(mix('#ffffff', '#000000', 0.5)).toBe('#808080');
    expect(mix('#ff0000', '#000000', 0)).toBe('#000000');
    expect(mix('#ff0000', '#000000', 1)).toBe('#ff0000');
  });
});

describe('brand', () => {
  it('BRAND_COLORS equals the CLI theme constant', () => {
    expect(BRAND_COLORS).toEqual(CLI_BRAND_COLORS);
  });
  it('BRAND_GRADIENT repeats the colours once for the moving ribbon', () => {
    expect(BRAND_GRADIENT.startsWith('linear-gradient(90deg, ')).toBe(true);
    for (const c of BRAND_COLORS) expect(BRAND_GRADIENT.split(c).length - 1).toBeGreaterThanOrEqual(2);
  });
});

describe('resolveVariant', () => {
  it('follows the system only for "system"', () => {
    const r = (variant: Variant | 'system', dark: boolean) => resolveVariant({ theme: 'nord', variant }, dark);
    expect(r('dark', false)).toBe('dark');
    expect(r('light', true)).toBe('light');
    expect(r('system', true)).toBe('dark');
    expect(r('system', false)).toBe('light');
  });
});

describe('applyTheme', () => {
  it('sets every CSS variable on the root', () => {
    for (const t of THEMES) {
      for (const v of ['dark', 'light'] as const) {
        const root = document.createElement('div');
        applyTheme(t[v], root);
        for (const key of Object.keys(CSS_VARS) as (keyof ThemeTokens)[]) {
          expect(root.style.getPropertyValue(CSS_VARS[key])).toBe(t[v][key]);
        }
        expect(root.style.getPropertyValue('--brand-gradient')).toBe(BRAND_GRADIENT);
        expect(root.dataset.variant).toBe(v);
      }
    }
    expect(CSS_VARS.onAccent).toBe('--on-accent');
  });
});
