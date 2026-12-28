import type { Theme } from '../tokens.js';

// Nord (nordtheme.com): Polar Night with Snow Storm text; light inverts them.
// Adjusted to pass: dark failed #d4737d (aurora red is 2.7:1 on the tinted row); light accent #41618a for onAccent 4.5:1.
export const nord: Theme = {
  id: 'nord',
  name: 'Nord',
  dark: {
    bg0: '#2e3440',
    bg1: '#3b4252',
    bg2: '#434c5e',
    bg3: '#4c566a',
    fg0: '#eceff4',
    fg1: '#a3acbf',
    fg2: '#7b88a1',
    accent: '#88c0d0',
    onAccent: '#2e3440',
    running: '#a3be8c',
    waiting: '#ebcb8b',
    idle: '#7b88a1',
    done: '#5e6a82',
    failed: '#d4737d',
    danger: '#d4737d',
  },
  light: {
    bg0: '#eceff4',
    bg1: '#e5e9f0',
    bg2: '#d8dee9',
    bg3: '#c2cad8',
    fg0: '#2e3440',
    fg1: '#4c566a',
    fg2: '#6b768c',
    accent: '#41618a',
    onAccent: '#eceff4',
    running: '#4f7a36',
    waiting: '#94700f',
    idle: '#6b768c',
    done: '#a0aabd',
    failed: '#bf616a',
    danger: '#bf616a',
  },
};
