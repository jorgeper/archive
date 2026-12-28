import type { Theme } from '../tokens.js';

// Solarized Dark / Light (ethanschoonover.com/solarized).
// idle uses fg1 so it differs from done (dark idle #839496, light idle #657b83).
// Adjusted to pass the contrast gate: dark onAccent #00141a (base03 is 4.1:1 on the blue); light onAccent #00141a (published accent kept), running #738500, waiting #a67c00 (the published ones are under 3:1 on base3).
export const solarized: Theme = {
  id: 'solarized',
  name: 'Solarized',
  dark: {
    bg0: '#002b36',
    bg1: '#073642',
    bg2: '#0f4552',
    bg3: '#586e75',
    fg0: '#93a1a1',
    fg1: '#839496',
    fg2: '#657b83',
    accent: '#268bd2',
    onAccent: '#00141a',
    running: '#859900',
    waiting: '#b58900',
    idle: '#839496',
    done: '#586e75',
    failed: '#dc322f',
    danger: '#dc322f',
  },
  light: {
    bg0: '#fdf6e3',
    bg1: '#eee8d5',
    bg2: '#e3dcc6',
    bg3: '#93a1a1',
    fg0: '#586e75',
    fg1: '#657b83',
    fg2: '#839496',
    accent: '#268bd2',
    onAccent: '#00141a',
    running: '#738500',
    waiting: '#a67c00',
    idle: '#657b83',
    done: '#93a1a1',
    failed: '#dc322f',
    danger: '#dc322f',
  },
};
