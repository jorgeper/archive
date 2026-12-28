import { vi } from 'vitest';
import type { ActionContext, UiControls } from '../../src/actions/registry.js';
import type { DesktopModel } from '../../src/model/model.js';
import type { DesktopSnapshot, Tab } from '../../src/model/snapshot.js';
import { snapshot } from './fixtures.js';

/** Every `DesktopModel` action the registry calls, as a resolved spy. */
export function stubModel() {
  const done = () => vi.fn(async () => {});
  return {
    send: vi.fn(async (): Promise<boolean> => true),
    respond: vi.fn(async (): Promise<boolean> => true),
    interrupt: done(),
    stopSession: done(),
    resume: done(),
    complete: done(),
    reopen: done(),
    deleteSession: done(),
    createSession: vi.fn(async () => ({})),
    request: vi.fn(async (): Promise<unknown> => ({})),
    loadAuth: done(),
    loadConfig: done(),
    loadLog: done(),
    readMemory: vi.fn(async () => null),
    updateAgent: done(),
    deleteAgent: done(),
    removeSkill: done(),
    removeMcp: done(),
    stopServer: done(),
    restartServer: done(),
    startSupervisor: done(),
    reconnect: done(),
    setTab: vi.fn(),
    select: vi.fn(),
    toggleFeedPaused: vi.fn(),
    toast: vi.fn(),
  };
}

/** A `UiControls` of spies over a recording `Native` (clipboard, open, pick, read, editor). */
export function stubUi(opts: { file?: string | null; fileText?: string } = {}) {
  const native = {
    copyText: vi.fn(async () => {}),
    openPath: vi.fn(async () => {}),
    pickFile: vi.fn(async () => opts.file ?? null),
    pickFolder: vi.fn(async () => null),
    readTextFile: vi.fn(async () => opts.fileText ?? ''),
    editInEditor: vi.fn(async () => () => {}),
    platform: () => 'macos' as const,
  };
  return {
    native,
    toast: vi.fn(),
    openForm: vi.fn(),
    openConfirm: vi.fn(),
    closeOverlay: vi.fn(),
    overlayOpen: vi.fn(() => false),
    openPalette: vi.fn(),
    openTheme: vi.fn(),
    focusComposer: vi.fn(),
    focusCard: vi.fn(),
    focusFilter: vi.fn(),
    focusList: vi.fn(),
    toggleInspector: vi.fn(),
    goTo: vi.fn(),
    saveAgentForm: vi.fn(async () => {}),
    revertAgentForm: vi.fn(),
    agentFormDirty: vi.fn(() => false),
    saveConfigForm: vi.fn(async () => {}),
    configFormDirty: vi.fn(() => false),
    memoryKey: vi.fn((): string | null => null),
    showMemoryEntry: vi.fn(),
    showMemoryHits: vi.fn(),
  };
}

/** An `ActionContext` over `snapshot(tab, opts)` (or `snap`) with a stub model and ui, both returned for assertions. */
export function context(tab: Tab, opts: Parameters<typeof snapshot>[1] = {}, snap: DesktopSnapshot = snapshot(tab, opts)) {
  const model = stubModel();
  const ui = stubUi();
  const ctx: ActionContext = {
    tab,
    snapshot: snap,
    selected: snap.selected[tab],
    model: model as unknown as DesktopModel,
    ui: ui as unknown as UiControls,
  };
  return { ctx, model, ui };
}
