import type { Theme } from '../tokens.js';

// Gruvbox: dark from the CLI constants (packages/cli/src/ui/theme.ts) with the mockups window/bar split; light from the Gruvbox Light scheme (github.com/morhetz/gruvbox).
// Light running is #657b0f, not the published #79740e: that green sits at hue 57, under the 60 bound.
export const gruvbox: Theme = {
  id: 'gruvbox',
  name: 'Gruvbox',
  dark: {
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
  },
  light: {
    bg0: '#fbf1c7',
    bg1: '#ebdbb2',
    bg2: '#d5c4a1',
    bg3: '#bdae93',
    fg0: '#3c3836',
    fg1: '#665c54',
    fg2: '#7c6f64',
    accent: '#076678',
    onAccent: '#fbf1c7',
    running: '#657b0f',
    waiting: '#b57614',
    idle: '#7c6f64',
    done: '#a89984',
    failed: '#9d0006',
    danger: '#9d0006',
  },
};
