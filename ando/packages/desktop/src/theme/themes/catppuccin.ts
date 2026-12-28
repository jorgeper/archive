import type { Theme } from '../tokens.js';

// Catppuccin Mocha / Latte (catppuccin.com/palette).
// Latte adjusted to pass: idle is fg1 (to separate it from done), accent #195ae0, running #2f8a1f, waiting #b8700f (published yellow and green are under 3:1).
export const catppuccin: Theme = {
  id: 'catppuccin',
  name: 'Catppuccin',
  dark: {
    bg0: '#1e1e2e',
    bg1: '#181825',
    bg2: '#313244',
    bg3: '#45475a',
    fg0: '#cdd6f4',
    fg1: '#a6adc8',
    fg2: '#7f849c',
    accent: '#89b4fa',
    onAccent: '#1e1e2e',
    running: '#a6e3a1',
    waiting: '#f9e2af',
    idle: '#7f849c',
    done: '#585b70',
    failed: '#f38ba8',
    danger: '#f38ba8',
  },
  light: {
    bg0: '#eff1f5',
    bg1: '#e6e9ef',
    bg2: '#ccd0da',
    bg3: '#bcc0cc',
    fg0: '#4c4f69',
    fg1: '#6c6f85',
    fg2: '#8c8fa1',
    accent: '#195ae0',
    onAccent: '#eff1f5',
    running: '#2f8a1f',
    waiting: '#b8700f',
    idle: '#6c6f85',
    done: '#9ca0b0',
    failed: '#d20f39',
    danger: '#d20f39',
  },
};
