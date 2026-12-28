import type { Theme } from '../tokens.js';

// Atom One Dark / One Light (github.com/atom/one-dark-syntax, one-light-syntax).
// idle is fg1 so it differs from done. Adjusted to pass: light accent #2f5fd0, waiting #a8730a, done step #a3a4a9; dark done #5a6272.
export const oneDark: Theme = {
  id: 'one-dark',
  name: 'One Dark',
  dark: {
    bg0: '#282c34',
    bg1: '#21252b',
    bg2: '#2c313c',
    bg3: '#3e4451',
    fg0: '#abb2bf',
    fg1: '#828997',
    fg2: '#5c6370',
    accent: '#61afef',
    onAccent: '#282c34',
    running: '#98c379',
    waiting: '#e5c07b',
    idle: '#828997',
    done: '#5a6272',
    failed: '#e06c75',
    danger: '#e06c75',
  },
  light: {
    bg0: '#fafafa',
    bg1: '#f0f0f1',
    bg2: '#e5e5e6',
    bg3: '#d3d3d4',
    fg0: '#383a42',
    fg1: '#696c77',
    fg2: '#a0a1a7',
    accent: '#2f5fd0',
    onAccent: '#fafafa',
    running: '#3f8a3c',
    waiting: '#a8730a',
    idle: '#696c77',
    done: '#a3a4a9',
    failed: '#e45649',
    danger: '#e45649',
  },
};
