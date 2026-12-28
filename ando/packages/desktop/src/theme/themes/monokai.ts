import type { Theme } from '../tokens.js';

// Monokai Classic (monokai.pro / Sublime Monokai); light is Monokai Pro Light.
// Light accent darkened to #157086 so onAccent reaches 4.5:1.
export const monokai: Theme = {
  id: 'monokai',
  name: 'Monokai',
  dark: {
    bg0: '#272822',
    bg1: '#2d2e27',
    bg2: '#3e3d32',
    bg3: '#49483e',
    fg0: '#f8f8f2',
    fg1: '#a59f85',
    fg2: '#75715e',
    accent: '#66d9ef',
    onAccent: '#272822',
    running: '#a6e22e',
    waiting: '#e6db74',
    idle: '#75715e',
    done: '#5c5a4b',
    failed: '#f92672',
    danger: '#f92672',
  },
  light: {
    bg0: '#faf4f2',
    bg1: '#ede6e3',
    bg2: '#e1d9d6',
    bg3: '#cfc6c3',
    fg0: '#29242a',
    fg1: '#706b6e',
    fg2: '#918c8e',
    accent: '#157086',
    onAccent: '#faf4f2',
    running: '#218871',
    waiting: '#b16803',
    idle: '#918c8e',
    done: '#aaa4a6',
    failed: '#e14775',
    danger: '#e14775',
  },
};
