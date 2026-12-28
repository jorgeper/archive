import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import type { UiControls } from '../../src/actions/registry.js';
import type { Platform } from '../../src/actions/shortcuts.js';
import { App } from '../../src/App.js';
import { DesktopModel } from '../../src/model/model.js';
import type { DesktopSnapshot, Tab, Toast } from '../../src/model/snapshot.js';
import type { AppMenuItem, Native } from '../../src/native/native.js';
import { ThemeProvider } from '../../src/theme/index.js';
import { stubModel } from './action-context.js';

/** A `Native` of spies (nothing touches the OS); `platform` picks the key glyphs; `offAppMenu` is what `onAppMenu` returns. */
export function spyNative(platform: Platform = 'macos') {
  const offAppMenu = vi.fn();
  return {
    offAppMenu,
    defaultHome: vi.fn(async () => '/Users/me/.ando'),
    ready: vi.fn(async () => null),
    probe: vi.fn(async () => 'missing' as const),
    connect: vi.fn(async () => {
      throw new Error('no transport in component tests');
    }),
    startSupervisor: vi.fn(async () => ({ ok: false as const, error: 'ando: command not found' })),
    pickFolder: vi.fn(async () => null),
    pickFile: vi.fn(async () => null),
    readTextFile: vi.fn(async () => ''),
    editInEditor: vi.fn(async () => () => {}),
    notify: vi.fn(async () => {}),
    isFocused: vi.fn(async () => true),
    setBadge: vi.fn(async () => {}),
    openPath: vi.fn(async () => {}),
    copyText: vi.fn(async () => {}),
    platform: () => platform,
    onAppMenu: vi.fn((_cb: (item: AppMenuItem) => void) => offAppMenu),
  } satisfies Native & { offAppMenu: () => void };
}

/**
 * A model over a fixed snapshot: navigation (`setTab`, `select`) and toasts really change it (and notify), every
 * other action is a resolved spy. `set` replaces the snapshot as a push would.
 */
export function snapshotModel(initial: DesktopSnapshot) {
  let snap = initial;
  const listeners = new Set<() => void>();
  let nextToast = 1000;
  const set = (next: DesktopSnapshot): void => {
    snap = next;
    for (const l of [...listeners]) l();
  };
  const patch = (p: Partial<DesktopSnapshot>): void => set({ ...snap, ...p });
  return {
    ...stubModel(),
    now: () => Date.now(),
    clientName: 'desktop',
    getSnapshot: () => snap,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    set,
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    setHome: vi.fn(async () => {}),
    setSessionFilter: vi.fn(),
    setFeedFilter: vi.fn(),
    loadTurns: vi.fn(async () => {}),
    loadMemory: vi.fn(async () => {}),
    loadDetail: vi.fn(async () => {}),
    loadCosts: vi.fn(async () => {}),
    loadAgentCosts: vi.fn(async () => {}),
    setTab: vi.fn((tab: Tab) => patch({ tab })),
    select: vi.fn((tab: Tab, id: string | null) => patch({ selected: { ...snap.selected, [tab]: id } })),
    toast: vi.fn((kind: Toast['kind'], text: string) => {
      const id = nextToast++;
      patch({ toasts: [...snap.toasts, { id, kind, text }] });
      return id;
    }),
    dismissToast: vi.fn((id: number) => patch({ toasts: snap.toasts.filter((t) => t.id !== id) })),
  };
}

export type SnapshotModel = ReturnType<typeof snapshotModel>;
type Spied = { [K in keyof UiControls]: UiControls[K] };
/** `native` replaces the spy native the App is given (an end-to-end test passes its Node stub). */
export type RenderOpts = { platform?: Platform; native?: Native };

/** Spies every function member of the shell's `UiControls` in place (the actions call through the same object). */
function spyUi(ui: UiControls): void {
  for (const key of Object.keys(ui) as Array<keyof UiControls>) {
    if (typeof ui[key] === 'function') vi.spyOn(ui as Spied, key as never);
  }
}

/**
 * Renders `<App>` inside the theme provider. A snapshot is served by `snapshotModel` (its actions are spies);
 * a real `DesktopModel` is used as is. Returns the RTL result, a `user-event` instance, the model, the spy
 * native (not the App's when `opts.native` is given) and the shell's `UiControls` (every method spied,
 * implementation kept).
 */
export function renderApp(source: DesktopSnapshot, opts?: RenderOpts): ReturnType<typeof mount> & { model: SnapshotModel };
export function renderApp(source: DesktopModel, opts?: RenderOpts): ReturnType<typeof mount> & { model: DesktopModel };
export function renderApp(source: DesktopSnapshot | DesktopModel, opts: RenderOpts = {}) {
  const model = source instanceof DesktopModel ? source : snapshotModel(source);
  return { ...mount(model as unknown as DesktopModel, opts), model };
}

function mount(model: DesktopModel, opts: RenderOpts) {
  const native = spyNative(opts.platform);
  let captured: UiControls | null = null;
  const result = render(
    <ThemeProvider>
      <App
        model={model}
        native={opts.native ?? native}
        instrument={(ui) => {
          spyUi(ui);
          captured = ui;
        }}
      />
    </ThemeProvider>,
  );
  if (captured === null) throw new Error('App did not build its UiControls');
  const ui = captured as UiControls;
  return { ...result, native, ui, user: userEvent.setup() };
}
