import type { Theme } from '../tokens.js';

// Ayu Dark / Light (github.com/ayu-theme/ayu-colors).
// Dark idle #6c7380 keeps idle distinct from done.
// Done steps #4a4f5b (dark) and #aeb1b4 (light) are darker/lighter than fg2 to reach 2:1; light accent #1a77b8, running #4c8f1f, waiting #c47a00, failed #d2333a are the nearest passing shades.
export const ayu: Theme = {
  id: 'ayu',
  name: 'Ayu',
  dark: {
    bg0: '#0b0e14',
    bg1: '#0d1017',
    bg2: '#131721',
    bg3: '#1f2430',
    fg0: '#bfbdb6',
    fg1: '#8a919a',
    fg2: '#565b66',
    accent: '#59c2ff',
    onAccent: '#0b0e14',
    running: '#aad94c',
    waiting: '#ffb454',
    idle: '#6c7380',
    done: '#4a4f5b',
    failed: '#f07178',
    danger: '#f07178',
  },
  light: {
    bg0: '#fcfcfc',
    bg1: '#f3f4f5',
    bg2: '#e7e8e9',
    bg3: '#d1d3d5',
    fg0: '#5c6166',
    fg1: '#6c7680',
    fg2: '#8a9199',
    accent: '#1a77b8',
    onAccent: '#fcfcfc',
    running: '#4c8f1f',
    waiting: '#c47a00',
    idle: '#8a9199',
    done: '#aeb1b4',
    failed: '#d2333a',
    danger: '#d2333a',
  },
};
