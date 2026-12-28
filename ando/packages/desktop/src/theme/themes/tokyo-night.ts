import type { Theme } from '../tokens.js';

// Tokyo Night / Tokyo Night Day (github.com/folke/tokyonight.nvim).
// Day is the published Tokyo Night Day (bg #e1e2e7, bg_dark #d0d5e3, fg #3760bf, fg_dark #6172b0, comment #848cb5).
// Substitutions: day accent #2463b8 (published #2e7de9 darkened 21% for onAccent 4.5:1), failed/danger #e0204f (published #f52a65 fails 3:1 on the tinted row),
// running #587539, waiting #8c6c3e and done #9699a3 are Day's green/yellow/dim nearest passing; night done #4c5479 and idle #737aa2 are steps between comment and bg.
export const tokyoNight: Theme = {
  id: 'tokyo-night',
  name: 'Tokyo Night',
  dark: {
    bg0: '#1a1b26',
    bg1: '#16161e',
    bg2: '#292e42',
    bg3: '#3b4261',
    fg0: '#c0caf5',
    fg1: '#a9b1d6',
    fg2: '#565f89',
    accent: '#7aa2f7',
    onAccent: '#1a1b26',
    running: '#9ece6a',
    waiting: '#e0af68',
    idle: '#737aa2',
    done: '#4c5479',
    failed: '#f7768e',
    danger: '#f7768e',
  },
  light: {
    bg0: '#e1e2e7',
    bg1: '#d0d5e3',
    bg2: '#c4c8da',
    bg3: '#a8aecb',
    fg0: '#3760bf',
    fg1: '#6172b0',
    fg2: '#848cb5',
    accent: '#2463b8',
    onAccent: '#e1e2e7',
    running: '#587539',
    waiting: '#8c6c3e',
    idle: '#6172b0',
    done: '#9699a3',
    failed: '#e0204f',
    danger: '#e0204f',
  },
};
