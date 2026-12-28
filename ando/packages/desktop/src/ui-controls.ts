import type { Group, UiControls } from './actions/registry.js';
import { describeError } from './actions/common.js';
import type { FormSpec, FormValues } from './forms/spec.js';
import type { DesktopModel } from './model/model.js';
import type { Native } from './native/native.js';

/** The one overlay the shell shows at a time (menus, the palette, a form sheet, a confirm line, the theme popover). */
export type Overlay =
  | { kind: 'menu'; group: Group; at: { x: number; y: number }; targetId: string | null }
  | { kind: 'palette'; query: string }
  | { kind: 'form'; spec: FormSpec; submit: (values: FormValues) => Promise<void>; error: string | null; busy: boolean; initial?: FormValues }
  | { kind: 'confirm'; text: string; danger: boolean; onYes: () => Promise<void> }
  | { kind: 'theme' }
  | null;

export type OverlayStore = { get(): Overlay; set(o: Overlay): void };

/**
 * The `UiControls` members a tab provides once it exists (the Sessions inspector, the agent and config forms, the
 * memory views). A tab registers them with `useUiSlots`; until then the shell answers for them (see `makeUiControls`).
 */
export type UiSlots = Partial<
  Pick<
    UiControls,
    | 'toggleInspector'
    | 'saveAgentForm'
    | 'revertAgentForm'
    | 'agentFormDirty'
    | 'saveConfigForm'
    | 'configFormDirty'
    | 'memoryKey'
    | 'showMemoryEntry'
    | 'showMemoryHits'
  >
>;

/**
 * What `focusComposer`, `focusCard`, `focusFilter`, `focusList` and `goTo` move the keyboard to: `[data-focus="<target>"]`.
 * `form` is an open form's first field (it takes the focus itself when the form opens).
 */
export type FocusTarget = 'list' | 'detail' | 'filter' | 'composer' | 'card' | 'form';

export const NOT_AVAILABLE = 'not available yet';

/**
 * Focuses the first `[data-focus=target]` after React has rendered the change that asked for it (a `goTo` switches
 * the tab first). Nothing there: nothing happens.
 */
export function focusLater(target: FocusTarget): void {
  setTimeout(() => {
    const el = document.querySelector<HTMLElement>(`[data-focus="${target}"]`);
    el?.focus();
  }, 0);
}

export type UiDeps = {
  model: DesktopModel;
  native: Native;
  overlay: OverlayStore;
  slots: () => UiSlots;
};

/**
 * The shell's `UiControls`. Overlays go through `overlay`; toasts and navigation through `model`; focus moves to the
 * `data-focus` element the tab renders. The members in `UiSlots` call the tab's registered slot; with none (before
 * the tab is built) the actions toast `not available yet` and the predicates answer "no" (`agentFormDirty`,
 * `configFormDirty` false, `memoryKey` null).
 */
export function makeUiControls(deps: UiDeps): UiControls {
  const { model, native, overlay, slots } = deps;
  const notYet = (): void => {
    model.toast('info', NOT_AVAILABLE);
  };
  return {
    native,
    toast: (kind, text) => {
      model.toast(kind, text);
    },
    openForm: (spec, submit, opts = {}) =>
      overlay.set({ kind: 'form', spec, submit, error: opts.error ?? null, busy: false, ...(opts.initial === undefined ? {} : { initial: opts.initial }) }),
    openConfirm: (text, onYes, danger) => overlay.set({ kind: 'confirm', text, onYes, danger }),
    closeOverlay: () => overlay.set(null),
    overlayOpen: () => overlay.get() !== null,
    openPalette: (query = '') => overlay.set({ kind: 'palette', query }),
    openTheme: () => overlay.set({ kind: 'theme' }),
    focusComposer: () => focusLater('composer'),
    focusCard: () => focusLater('card'),
    focusFilter: () => focusLater('filter'),
    focusList: () => focusLater('list'),
    goTo: (tab, id) => {
      model.setTab(tab);
      if (id !== undefined) model.select(tab, id);
      focusLater('detail');
    },
    toggleInspector: () => (slots().toggleInspector ?? notYet)(),
    saveAgentForm: async () => {
      const save = slots().saveAgentForm;
      if (save === undefined) return notYet();
      await save();
    },
    revertAgentForm: () => (slots().revertAgentForm ?? notYet)(),
    agentFormDirty: () => slots().agentFormDirty?.() ?? false,
    saveConfigForm: async () => {
      const save = slots().saveConfigForm;
      if (save === undefined) return notYet();
      await save();
    },
    configFormDirty: () => slots().configFormDirty?.() ?? false,
    memoryKey: () => slots().memoryKey?.() ?? null,
    showMemoryEntry: (agentId, entry, content) => {
      const show = slots().showMemoryEntry;
      if (show === undefined) return notYet();
      show(agentId, entry, content);
    },
    showMemoryHits: (agentId, query, hits) => {
      const show = slots().showMemoryHits;
      if (show === undefined) return notYet();
      show(agentId, query, hits);
    },
  };
}

/**
 * Submits the open form: busy while `submit` runs; success closes it (unless something else replaced it); a throw
 * shows `CODE: message` under the buttons with the inputs kept. The shell's `<Form>` calls this as its `onSubmit`
 * (the secondary button's label rides along as `values.__button`).
 */
export async function submitForm(overlay: OverlayStore, values: FormValues): Promise<void> {
  const open = overlay.get();
  if (open?.kind !== 'form') return;
  const same = (o: Overlay): o is Extract<Overlay, { kind: 'form' }> => o?.kind === 'form' && o.spec === open.spec;
  overlay.set({ ...open, busy: true, error: null });
  try {
    await open.submit(values);
    if (same(overlay.get())) overlay.set(null);
  } catch (err) {
    const now = overlay.get();
    if (same(now)) overlay.set({ ...now, busy: false, error: describeError(err) });
  }
}
