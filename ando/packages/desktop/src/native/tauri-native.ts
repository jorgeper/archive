import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { openPath } from '@tauri-apps/plugin-opener';
import type { Transport } from '@ando/client';
import { connectTauri } from '../transport/tauri-transport.js';
import type { AppMenuItem, Native, Probe, ReadyInfo } from './native.js';

type Platform = ReturnType<Native['platform']>;
const asPlatform = (os: string): Platform => (os === 'macos' || os === 'windows' ? os : 'linux');

/** A Rust command whose `Err(String)` becomes an `Error` with that message. */
async function call<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw err instanceof Error ? err : new Error(String(err));
  }
}

type StartResult = { ok: boolean; output: string; error: string };
type EditedEvent = { watch_id: number; text: string };
/** `edit_in_editor`'s answer: the watch, and the terminal editor skipped for the default app (null when none was). */
type EditStarted = { watch_id: number; fallback: string | null };

/**
 * `Native` in the Tauri window: the Rust commands (`default_home`, `read_ready`, `probe`, `connect`,
 * `start_supervisor`, `read_text_file`, `edit_in_editor`/`stop_edit`, `set_badge`, `platform`), the dialog,
 * notification and opener plugins, and the window's focus. The clipboard is the web API, which the webview allows.
 * `closeAll` closes every open connection synchronously, for a page unload.
 */
export class TauriNative implements Native {
  private readonly open = new Set<Transport>();

  private constructor(private readonly os: Platform) {}

  /** Reads the platform once, so `platform()` can answer synchronously. */
  static async create(): Promise<TauriNative> {
    return new TauriNative(asPlatform(await invoke<string>('platform')));
  }

  closeAll(): void {
    for (const t of [...this.open]) t.close();
  }

  defaultHome(): Promise<string> {
    return invoke<string>('default_home');
  }

  ready(home: string): Promise<ReadyInfo | null> {
    return invoke<ReadyInfo | null>('read_ready', { home });
  }

  probe(socketPath: string): Promise<Probe> {
    return invoke<Probe>('probe', { path: socketPath });
  }

  async connect(socketPath: string): Promise<Transport> {
    const t = await connectTauri(socketPath);
    this.open.add(t);
    t.onClose(() => this.open.delete(t));
    return t;
  }

  async startSupervisor(home: string): Promise<{ ok: true; output: string } | { ok: false; error: string }> {
    const res = await invoke<StartResult>('start_supervisor', { home });
    return res.ok ? { ok: true, output: res.output } : { ok: false, error: res.error };
  }

  pickFolder(opts: { title?: string; defaultPath?: string } = {}): Promise<string | null> {
    return open({ directory: true, multiple: false, ...opts });
  }

  pickFile(opts: { title?: string; filters?: Array<{ name: string; extensions: string[] }> } = {}): Promise<string | null> {
    return open({ directory: false, multiple: false, ...opts });
  }

  readTextFile(path: string): Promise<string> {
    return call<string>('read_text_file', { path });
  }

  /**
   * Rust writes `name` (the file name, e.g. `writer.yaml`) to a temp directory, opens it in the editor and emits
   * `ando://edited` for every watch; this one takes its own `watch_id`'s. Saves that arrive before the id is known wait.
   * A terminal `$VISUAL`/`$EDITOR` is opened with the default app instead, and `onFallback` gets that command.
   */
  async editInEditor(name: string, text: string, onChange: (text: string) => void, onFallback?: (command: string) => void): Promise<() => void> {
    let watchId: number | undefined;
    let fallback: string | null = null;
    const early: EditedEvent[] = [];
    const unlisten = await listen<EditedEvent>('ando://edited', ({ payload }) => {
      if (watchId === undefined) early.push(payload);
      else if (payload.watch_id === watchId) onChange(payload.text);
    });
    try {
      const started = await call<EditStarted>('edit_in_editor', { name, text });
      watchId = started.watch_id;
      fallback = started.fallback;
    } catch (err) {
      unlisten();
      throw err;
    }
    if (fallback !== null) onFallback?.(fallback);
    for (const e of early.splice(0)) if (e.watch_id === watchId) onChange(e.text);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      unlisten();
      invoke('stop_edit', { watchId }).catch(() => {});
    };
  }

  /** Asks for permission the first time; a refusal sends nothing. */
  async notify(title: string, body: string): Promise<void> {
    const granted = (await isPermissionGranted()) || (await requestPermission()) === 'granted';
    if (granted) sendNotification({ title, body });
  }

  isFocused(): Promise<boolean> {
    return getCurrentWindow().isFocused();
  }

  async setBadge(count: number): Promise<void> {
    await invoke('set_badge', { count });
  }

  openPath(path: string): Promise<void> {
    return openPath(path);
  }

  copyText(text: string): Promise<void> {
    return navigator.clipboard.writeText(text);
  }

  platform(): Platform {
    return this.os;
  }

  /** Rust emits `ando://menu` with the item id; an unsubscribe before `listen` resolves still unlistens. */
  onAppMenu(cb: (item: AppMenuItem) => void): () => void {
    let off: UnlistenFn | null = null;
    let done = false;
    void listen<string>('ando://menu', ({ payload }) => {
      if (payload === 'preferences' || payload === 'palette') cb(payload);
    }).then((unlisten) => {
      if (done) unlisten();
      else off = unlisten;
    });
    return () => {
      done = true;
      off?.();
    };
  }
}
