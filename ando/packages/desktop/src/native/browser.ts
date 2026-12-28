import type { Native } from './native.js';

/** Plain Vite in a browser has no Rust side: everything reports why, and the model ends `disconnected`. */
export function browserNative(): Native {
  const why = 'the desktop app runs in its Tauri window (pnpm desktop:dev); a plain browser cannot reach the supervisor';
  const unavailable = (): Promise<never> => Promise.reject(new Error(why));
  const platform = /Mac/i.test(navigator.platform) ? 'macos' : /Win/i.test(navigator.platform) ? 'windows' : 'linux';
  return {
    defaultHome: async () => '',
    ready: async () => null,
    probe: async () => 'missing',
    connect: unavailable,
    startSupervisor: async () => ({ ok: false, error: why }),
    pickFolder: unavailable,
    pickFile: unavailable,
    readTextFile: unavailable,
    editInEditor: unavailable,
    notify: async () => {},
    isFocused: async () => document.hasFocus(),
    setBadge: async () => {},
    openPath: unavailable,
    copyText: (text) => navigator.clipboard.writeText(text),
    platform: () => platform,
    onAppMenu: () => () => {},
  };
}
