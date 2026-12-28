import type { Transport } from '@ando/client';

/** What a socket probe found: a listening supervisor, a socket nobody answers on, or no socket file. */
export type Probe = 'ok' | 'refused' | 'missing';

/** The native menu items the webview acts on: `Ando › Preferences…` and `View › Command palette`. */
export type AppMenuItem = 'preferences' | 'palette';

/** `<home>/run/ready`, written by the supervisor once it listens. */
export type ReadyInfo = { socket: string; pid: number; version: string; started_at: string };

/**
 * Everything the app needs from the OS. The Tauri build implements it over Rust commands and plugins
 * (`tauri-native.ts`); tests use a Node stub. The model and the components only ever see this interface.
 */
export type Native = {
  /** `ANDO_HOME` from the app's environment, else `~/.ando`. */
  defaultHome(): Promise<string>;
  /** The parsed `run/ready`, or null when missing or malformed. */
  ready(home: string): Promise<ReadyInfo | null>;
  probe(socketPath: string): Promise<Probe>;
  connect(socketPath: string): Promise<Transport>;
  /** Runs `ando server start` through the login shell with `ANDO_HOME=<home>`. */
  startSupervisor(home: string): Promise<{ ok: true; output: string } | { ok: false; error: string }>;
  /** An absolute path, or null when cancelled. */
  pickFolder(opts?: { title?: string; defaultPath?: string }): Promise<string | null>;
  pickFile(opts?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  readTextFile(path: string): Promise<string>;
  /**
   * Opens `text` in the user's editor; `onChange` gets each saved version; the returned function stops watching.
   * A terminal editor (`vim`, `nano`, …) has no terminal here: the default app opens the copy instead and
   * `onFallback` gets the skipped command.
   */
  editInEditor(name: string, text: string, onChange: (text: string) => void, onFallback?: (command: string) => void): Promise<() => void>;
  notify(title: string, body: string): Promise<void>;
  isFocused(): Promise<boolean>;
  setBadge(count: number): Promise<void>;
  openPath(path: string): Promise<void>;
  copyText(text: string): Promise<void>;
  platform(): 'macos' | 'windows' | 'linux';
  /** Calls `cb` for each native menu item chosen; the returned function stops it. */
  onAppMenu(cb: (item: AppMenuItem) => void): () => void;
};
