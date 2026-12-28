import type { Theme } from '../tokens.js';

// Dracula and Alucard (draculatheme.com/contribute). waiting uses the orange #ffb86c (Dracula yellow is too green).
// Dark done #565c80 is a lifted step of the comment colour (published #6272a4 is fg2).
export const dracula: Theme = {
  id: 'dracula',
  name: 'Dracula',
  dark: {
    bg0: '#282a36',
    bg1: '#21222c',
    bg2: '#343746',
    bg3: '#44475a',
    fg0: '#f8f8f2',
    fg1: '#a9aecb',
    fg2: '#6272a4',
    accent: '#bd93f9',
    onAccent: '#282a36',
    running: '#50fa7b',
    waiting: '#ffb86c',
    idle: '#6272a4',
    done: '#565c80',
    failed: '#ff5555',
    danger: '#ff5555',
  },
  light: {
    bg0: '#fffbeb',
    bg1: '#f1ecd5',
    bg2: '#e4dfc8',
    bg3: '#cfcfde',
    fg0: '#1f1f1f',
    fg1: '#6c664b',
    fg2: '#8d8767',
    accent: '#644ac9',
    onAccent: '#fffbeb',
    running: '#14710a',
    waiting: '#846e15',
    idle: '#8d8767',
    done: '#b0aa8c',
    failed: '#cb3a2a',
    danger: '#cb3a2a',
  },
};
