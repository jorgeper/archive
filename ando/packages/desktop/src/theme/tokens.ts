import { dracula } from './themes/dracula.js';
import { ayu } from './themes/ayu.js';
import { catppuccin } from './themes/catppuccin.js';
import { github } from './themes/github.js';
import { gruvbox } from './themes/gruvbox.js';
import { monokai } from './themes/monokai.js';
import { nord } from './themes/nord.js';
import { oneDark } from './themes/one-dark.js';
import { solarized } from './themes/solarized.js';
import { tokyoNight } from './themes/tokyo-night.js';

/** bg0 window · bg1 bars and section headers · bg2 selection and fills · bg3 borders · fg0 text · fg1 muted · fg2 dim */
export type ThemeTokens = {
  bg0: string;
  bg1: string;
  bg2: string;
  bg3: string;
  fg0: string;
  fg1: string;
  fg2: string;
  accent: string;
  onAccent: string;
  running: string;
  waiting: string;
  idle: string;
  done: string;
  failed: string;
  danger: string;
};

export type ThemeId =
  | 'gruvbox'
  | 'monokai'
  | 'solarized'
  | 'dracula'
  | 'nord'
  | 'one-dark'
  | 'catppuccin'
  | 'tokyo-night'
  | 'ayu'
  | 'github';

export type Variant = 'dark' | 'light';

export type Theme = { id: ThemeId; name: string; dark: ThemeTokens; light: ThemeTokens };

export type ThemeChoice = { theme: ThemeId; variant: Variant | 'system' };

export const THEMES: readonly Theme[] = [
  gruvbox,
  monokai,
  solarized,
  dracula,
  nord,
  oneDark,
  catppuccin,
  tokyoNight,
  ayu,
  github,
];

export const DEFAULT_CHOICE: ThemeChoice = { theme: 'gruvbox', variant: 'dark' };

export const CSS_VARS: Record<keyof ThemeTokens, string> = {
  bg0: '--bg0',
  bg1: '--bg1',
  bg2: '--bg2',
  bg3: '--bg3',
  fg0: '--fg0',
  fg1: '--fg1',
  fg2: '--fg2',
  accent: '--accent',
  onAccent: '--on-accent',
  running: '--running',
  waiting: '--waiting',
  idle: '--idle',
  done: '--done',
  failed: '--failed',
  danger: '--danger',
};

export function resolveVariant(choice: ThemeChoice, systemDark: boolean): Variant {
  if (choice.variant === 'system') return systemDark ? 'dark' : 'light';
  return choice.variant;
}
