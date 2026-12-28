import { useCallback, useEffect, useRef, useState } from 'react';
import { describeError } from './actions/common.js';
import { menuItems, stripItems, supervisorLine } from './actions/present.js';
import { paletteFor, type ActionContext, type UiControls } from './actions/registry.js';
import { BottomStrip } from './components/BottomStrip.js';
import { Confirm } from './components/Confirm.js';
import { ContextMenu } from './components/ContextMenu.js';
import { Disconnected, missingCli } from './components/Disconnected.js';
import { Form } from './components/Form.js';
import { Palette } from './components/Palette.js';
import { Sheet } from './components/Sheet.js';
import { Toasts } from './components/Toasts.js';
import { TopBar } from './components/TopBar.js';
import type { FormSpec } from './forms/spec.js';
import { useShortcuts } from './hooks/useShortcuts.js';
import { useSnapshot } from './hooks/useSnapshot.js';
import { createSlotRegistry, UiSlotsContext } from './hooks/useUiSlots.js';
import type { DesktopModel } from './model/model.js';
import type { Native } from './native/native.js';
import { AgentsTab } from './tabs/agents/AgentsTab.js';
import { stopEditing } from './tabs/agents/editor.js';
import { InboxTab } from './tabs/inbox/InboxTab.js';
import { McpTab } from './tabs/mcp/McpTab.js';
import { MemoryTab } from './tabs/memory/MemoryTab.js';
import { Overview } from './tabs/overview/Overview.js';
import { ServerTab } from './tabs/server/ServerTab.js';
import { SkillsTab } from './tabs/skills/SkillsTab.js';
import { SessionsTab } from './tabs/sessions/SessionsTab.js';
import type { TabProps } from './tabs/types.js';
import { makeUiControls, submitForm, type Overlay, type OverlayStore } from './ui-controls.js';

export type { Overlay } from './ui-controls.js';
export type { TabProps } from './tabs/types.js';

export type AppProps = {
  model: DesktopModel;
  native: Native;
  /** Called once with the shell's `UiControls` (tests spy on it). */
  instrument?: (ui: UiControls) => void;
};

/** A React key per form spec: a form that replaces another starts from its own values. */
const formKeys = new WeakMap<FormSpec, number>();
let nextFormKey = 0;
function formKey(spec: FormSpec): number {
  let k = formKeys.get(spec);
  if (k === undefined) {
    k = ++nextFormKey;
    formKeys.set(spec, k);
  }
  return k;
}

/** The tab body for the current tab. */
function TabBody(props: TabProps) {
  switch (props.snapshot.tab) {
    case 'overview':
      return <Overview {...props} />;
    case 'sessions':
      return <SessionsTab {...props} />;
    case 'agents':
      return <AgentsTab {...props} />;
    case 'inbox':
      return <InboxTab {...props} />;
    case 'skills':
      return <SkillsTab {...props} />;
    case 'mcp':
      return <McpTab {...props} />;
    case 'memory':
      return <MemoryTab {...props} />;
    case 'server':
      return <ServerTab {...props} />;
  }
}

/** The shell: top bar, the tab (or the Disconnected view), the strip, then the one open overlay and the toasts. */
export function App({ model, native, instrument }: AppProps) {
  const snapshot = useSnapshot(model);
  const [platform] = useState(() => native.platform());

  // Overlay state, mirrored in a ref so `ui.overlayOpen()` and form submits read it synchronously.
  const [overlay, setOverlayState] = useState<Overlay>(null);
  const overlayRef = useRef<Overlay>(null);
  const [store] = useState<OverlayStore>(() => ({
    get: () => overlayRef.current,
    set: (o) => {
      overlayRef.current = o;
      setOverlayState(o);
    },
  }));
  const [slots] = useState(createSlotRegistry);
  const [ui] = useState(() => {
    const u = makeUiControls({ model, native, overlay: store, slots: () => slots.current });
    instrument?.(u);
    return u;
  });

  const ctx = useCallback(
    (selected?: string | null): ActionContext => {
      const s = model.getSnapshot();
      return { tab: s.tab, snapshot: s, selected: selected === undefined ? s.selected[s.tab] : selected, model, ui };
    },
    [model, ui],
  );
  useShortcuts(ctx, platform);

  // The editor hand-off belongs to the home it was opened in: a later save of its copy must not reach another one.
  useEffect(() => stopEditing(), [snapshot.home]);

  // The native menu: Preferences… is the Server tab's App section, Command palette the palette.
  useEffect(
    () =>
      native.onAppMenu((item) => {
        if (item === 'palette') return ui.openPalette();
        ui.goTo('server');
        setTimeout(() => document.querySelector('section[aria-label="App"]')?.scrollIntoView?.({ block: 'start' }), 0);
      }),
    [native, ui],
  );

  // A menu is about a row of the tab it opened on.
  useEffect(() => {
    if (overlayRef.current?.kind === 'menu') store.set(null);
  }, [snapshot.tab, store]);

  const close = useCallback(() => store.set(null), [store]);
  const onMenu = useCallback<TabProps['onMenu']>((group, targetId, at) => store.set({ kind: 'menu', group, at, targetId }), [store]);
  const connected = snapshot.connection.status === 'connected';
  const now = ctx();

  return (
    <UiSlotsContext.Provider value={slots}>
      <div className="app">
        <TopBar
          model={model}
          snapshot={snapshot}
          platform={platform}
          onMenu={() => ui.openPalette()}
          themeOpen={overlay?.kind === 'theme'}
          onTheme={(open) => (open ? ui.openTheme() : ui.closeOverlay())}
        />
        <main className="app-body" data-sheet-fallback="">
          {/* The Server tab stays while not connected: its Status section is the Disconnected view, and its App
              section is where another Ando home is chosen. */}
          {connected || snapshot.tab === 'server' ? (
            <TabBody model={model} snapshot={snapshot} ui={ui} platform={platform} ctx={ctx} onMenu={onMenu} />
          ) : (
            <Disconnected
              connection={snapshot.connection}
              prerequisite={missingCli(snapshot.connection)}
              onStart={() => void model.startSupervisor()}
              onReconnect={() => void model.reconnect()}
            />
          )}
        </main>
        <BottomStrip actions={stripItems(now)} platform={platform} right={supervisorLine(snapshot)} />

        {overlay?.kind === 'menu' && <ContextMenu sections={menuItems(ctx(overlay.targetId), overlay.group, platform)} at={overlay.at} onClose={close} />}
        {overlay?.kind === 'palette' && (
          <Palette entries={paletteFor(now)} query={overlay.query} onQuery={(query) => store.set({ kind: 'palette', query })} onClose={close} platform={platform} />
        )}
        {overlay?.kind === 'form' && (
          <Sheet title={overlay.spec.title} onClose={close}>
            <Form
              key={formKey(overlay.spec)}
              spec={overlay.spec}
              {...(overlay.initial === undefined ? {} : { initial: overlay.initial })}
              native={native}
              busy={overlay.busy}
              error={overlay.error}
              onCancel={close}
              onSubmit={(values, button) => submitForm(store, button === 'secondary' && overlay.spec.secondary !== undefined ? { ...values, __button: overlay.spec.secondary } : values)}
            />
          </Sheet>
        )}
        {overlay?.kind === 'confirm' && (
          <Confirm
            text={overlay.text}
            danger={overlay.danger}
            onNo={close}
            onYes={() => {
              close();
              overlay.onYes().catch((err: unknown) => ui.toast('err', describeError(err)));
            }}
          />
        )}
        <Toasts toasts={snapshot.toasts} onDismiss={(id) => model.dismissToast(id)} keyboard={overlay === null} />
      </div>
    </UiSlotsContext.Provider>
  );
}
