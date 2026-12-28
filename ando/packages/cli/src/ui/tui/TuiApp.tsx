import { AndoError } from '@ando/protocol';
import { Box, type SuspendTerminal, Text, useApp, useInput, useWindowSize } from 'ink';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type Action, type ActionContext, actionsFor, barFor, enabledOf, findAction, groupOf, type UiControls } from './actions/registry.js';
import { ActionBar } from './ActionBar.js';
import { ActionMenu, CONFIRM_HINT, MENU_HINT, menuHeight, placePopup } from './ActionMenu.js';
import { CommandLine } from './CommandLine.js';
import { Disconnected } from './Disconnected.js';
import { editYamlInEditor } from './editor.js';
import { Footer } from './Footer.js';
import { Form, FORM_HINT } from './form/Form.js';
import type { FormValues } from './form/spec.js';
import { Header } from './Header.js';
import { Palette, PALETTE_HINT, PALETTE_ROWS, paletteHeight, paletteWidth } from './Palette.js';
import { goTo, type PaletteEntry, rememberAction } from './palette/entries.js';
import { type FocusTarget, handleKey } from './keys.js';
import { clip, layout, MIN_COLUMNS, MIN_ROWS } from './layout.js';
import type { Tab, TuiModel } from './model.js';
import { Clickable, ClickLayerScope, type ClickLayer, type ClickRegistry, ClickRegistryProvider, type ClickState, dispatchMouse, INITIAL_CLICK_STATE } from './mouse/ClickRegistry.js';
import type { MouseEvent } from './mouse/parse.js';
import { type MouseControl, type MouseSink, useMouse } from './mouse/useMouse.js';
import { ResultsDrawer, resultLines } from './ResultsDrawer.js';
import { COMPACT_ROWS, rowsFor } from './rows.js';
import type { DetailLanding } from './SessionView.js';
import { selectedLine, Sidebar } from './Sidebar.js';
import { TabDetail } from './TabDetail.js';
import { tone } from './theme.js';
import { Ticker } from './Ticker.js';
import { Toasts, useToasts } from './Toasts.js';
import { DimContext } from '../dim.js';
import { useCommandLine } from './useCommandLine.js';
import { useOverlay } from './useOverlay.js';

export type TuiAppProps = {
  model: TuiModel;
  color: boolean;
  /** Explicit size overrides `useWindowSize` (tests). */
  columns?: number;
  rows?: number;
  /** Called once when the user quits; the caller unmounts and calls `model.stop()`. */
  onExit: () => void;
  env: NodeJS.ProcessEnv;
  /** The detail pane's content for the selected row; overrides the built-in tab details. */
  detail?: ReactNode;
  /** Hands the terminal to `$EDITOR`; default is Ink's `suspendTerminal` (tests pass `async (fn) => fn()`). */
  suspend?: SuspendTerminal;
  /** SGR mouse reporting (§5): written to `out` while `enabled`. Default off. */
  mouse?: { enabled: boolean; out: MouseSink };
};

const NO_BOXES: ClickRegistry = { boxes: () => [] };
const NO_SINK: MouseSink = () => {};

const TICKER_SHORT = 3;
const TICKER_LONG = 10;
const DRAWER_SHARE = 0.4;
/** The Disconnected card's buttons (§5b): the same registry actions as the bar under it. */
const CARD_BUTTONS = ['server.reconnect', 'server.start', 'ui.quit'].map(findAction);
const TITLES: Record<Tab, string> = { sessions: 'sessions', agents: 'agents', inbox: 'inbox', skills: 'skills', mcp: 'mcp', server: 'server' };

const describe = (err: unknown): string => (err instanceof AndoError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err));

export function TuiApp({ model, color, columns, rows, onExit, env, detail, suspend, mouse }: TuiAppProps) {
  const app = useApp();
  const snap = useSyncExternalStore(model.subscribe, model.getSnapshot);
  const win = useWindowSize();
  const cols = columns ?? win.columns;
  const height = rows ?? win.rows;
  const [focus, setFocus] = useState<FocusTarget>('sidebar');
  const [info, setInfo] = useState(false);
  const [tickerRows, setTickerRows] = useState(TICKER_SHORT);
  const [land, setLand] = useState<DetailLanding | undefined>(undefined);
  const ov = useOverlay();
  const { toasts, toast, dismissErrors, hasErrors } = useToasts(model, snap.message);
  const cmd = useCommandLine(model, toast);
  const exited = useRef(false);
  const paletteOpens = useRef(0);
  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  const mouseOn = mouse?.enabled === true;
  const mouseOut = mouse?.out ?? NO_SINK;
  const rawOut = mouse?.out;
  const registryRef = useRef<ClickRegistry>(NO_BOXES);
  const clicks = useRef<ClickState>(INITIAL_CLICK_STATE);
  /** Set from `useMouse` below (it runs after the shell's `useInput`). */
  const mouseControl = useRef<MouseControl | null>(null);
  // The board's elapsed and "ago" times: refreshed with the session list, and every second while a turn runs.
  const [now, setNow] = useState(() => Date.now());
  const anyRunning = snap.sessions.some((x) => x.execution_state === 'running');
  useEffect(() => setNow(Date.now()), [snap.sessions]);
  useEffect(() => {
    if (!anyRunning) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);

  const connected = snap.connection.status === 'connected';
  const selected = snap.selected[snap.tab];
  // The Server tab has no sidebar: its slot in the focus cycle is the detail.
  const at: FocusTarget = connected && snap.tab === 'server' && focus === 'sidebar' ? 'detail' : focus;
  const focusTo = (f: FocusTarget): void => setFocus(f);

  const quit = useCallback((): void => {
    if (exited.current) return;
    exited.current = true;
    exitRef.current();
  }, []);
  const toSidebar = useCallback((): void => {
    setInfo(false);
    setFocus('sidebar');
  }, []);
  const { open, close } = ov;
  const { showResult } = cmd;
  const ui = useMemo<UiControls>(
    () => ({
      cwd: process.cwd(),
      toast,
      openForm: (spec, submit) => open({ kind: 'form', spec, submit, error: null }),
      closeOverlay: close,
      // `card` / `composer` say where in the session view the keyboard lands, whichever had it before.
      focusDetail: (opts) => {
        if (opts?.info === true) setInfo(true);
        const to = opts?.card === true ? 'card' : opts?.composer === true ? 'composer' : null;
        if (to !== null) setLand((l) => ({ to, n: (l?.n ?? 0) + 1 }));
        setFocus('detail');
      },
      focusSidebar: toSidebar,
      openCommandLine: () => open({ kind: 'command' }),
      showResult: (lines) => showResult(['memory', 'search'], lines),
      // A fresh palette each time, even when one action closes it and the next opens it in the same update (Help).
      openPalette: (opts) => {
        paletteOpens.current += 1;
        open({ kind: 'palette', query: opts?.query ?? '', mode: opts?.mode ?? 'all' });
      },
      toggleTicker: () => setTickerRows((r) => (r === TICKER_SHORT ? TICKER_LONG : TICKER_SHORT)),
      quit,
      // The editor gets a terminal that neither reports the mouse nor has the ui reading stdin; both resume after.
      editText: async (text) => {
        mouseControl.current?.pause();
        try {
          return await editYamlInEditor(suspend ?? app.suspendTerminal, env, text);
        } finally {
          mouseControl.current?.resume();
        }
      },
      // The terminal the mouse reports go to (none in tests that pass no `mouse`).
      writeRaw: (bytes) => {
        if (rawOut === undefined) return false;
        rawOut(bytes);
        return true;
      },
    }),
    [toast, open, close, toSidebar, quit, suspend, app, env, showResult, rawOut],
  );
  const ctx: ActionContext = { tab: snap.tab, snapshot: snap, selected, focused: snap.focused, connection: snap.connection, model, ui };
  const fail = (err: unknown): void => toast('err', describe(err));

  /** Danger actions ask first (inside the menu when it is open); a new action clears the error toasts. */
  const runAction = (a: Action): void => {
    dismissErrors();
    if (a.danger === true) {
      const live = ov.peek();
      const menu = live?.kind === 'menu' ? { group: live.group, anchor: live.anchor } : null;
      return open({ kind: 'confirm', action: a, rowId: selected, menu });
    }
    close();
    if (a.form !== undefined) {
      // A run that settles after its form was cancelled must not move focus (the user is elsewhere by then). `state`
      // lives as long as this form; `update` reaches only this form.
      const state: Record<string, unknown> = {};
      const submit = (values: FormValues): Promise<void> =>
        a.run(
          {
            ...ctx,
            ui: { ...ui, focusDetail: (opts) => (ov.formOpen(submit) ? ui.focusDetail(opts) : undefined) },
            form: { state, update: (change) => ov.updateForm(submit, change) },
          },
          values,
        );
      return ui.openForm(typeof a.form === 'function' ? a.form(ctx) : a.form, submit);
    }
    a.run(ctx).catch(fail);
  };
  /**
   * A form's submit: its action's error shows under the buttons with the inputs kept; success closes the form. Only
   * while that form is still the open overlay: a result arriving after Esc never touches what opened since.
   */
  const submitForm = async (submit: (values: FormValues) => Promise<void>, values: FormValues): Promise<void> => {
    try {
      await submit(values);
    } catch (err) {
      if (ov.formOpen(submit)) ov.setFormError(describe(err));
      return;
    }
    if (ov.formOpen(submit)) close();
  };
  const cancelForm = (): void => {
    close();
    toSidebar();
  };
  /**
   * Enter on a palette row: an action goes through `runAction` like a menu row (confirm, form, toasts) and is
   * remembered; Go to switches tab and selects the item (if it is still there), back on the sidebar; the CLI line
   * runs in the drawer.
   */
  const choosePalette = (e: PaletteEntry): void => {
    switch (e.kind) {
      case 'action':
        rememberAction(e.action.id);
        return runAction(e.action);
      case 'goto':
        close();
        // The item may have gone since the palette listed it: then a toast, and nothing is selected.
        if (goTo(e, ctx)) toSidebar();
        return;
      case 'cli':
        close();
        return cmd.run(e.line);
      case 'refused':
        return;
    }
  };
  /** The live overlay (`peek`), not the rendered one: a second Enter in the same stdin read finds it closed. */
  const confirmRun = (): void => {
    const o = ov.peek();
    if (o?.kind !== 'confirm') return;
    close();
    // The row changed under the question (the close effect has not run yet): never act on its replacement.
    if (o.rowId === selected) o.action.run(ctx).catch(fail);
  };

  // Losing (or regaining) the connection swaps the body: no popup, `:` line or drawer outlives it, nor focus on a pane.
  useEffect(() => {
    if (!connected) toSidebar();
    if (ov.overlay !== null) close();
    cmd.closeDrawer();
  }, [connected]);

  // The drawer replaces the ticker: at most 40% of the body, never fewer rows than the ticker has.
  const drawerRows =
    cmd.result === null ? tickerRows : Math.max(tickerRows, Math.min(resultLines(cmd.result).length, Math.floor(layout(cols, height, tickerRows).body * DRAWER_SHARE)));
  const lay = layout(cols, height, drawerRows);
  const sidebarRows = rowsFor(snap.tab, snap, lay.sidebar, now, height < COMPACT_ROWS);
  const rowIds = sidebarRows.map((r) => r.id);

  // Review Focus 2: a menu or confirm whose row left the list (deleted elsewhere) closes rather than act on its successor.
  const rowKey = rowIds.join('\n');
  useEffect(() => {
    const o = ov.overlay;
    if ((o?.kind !== 'menu' && o?.kind !== 'confirm') || o.rowId === null) return;
    if (o.rowId !== selected || !rowIds.includes(o.rowId)) close();
  }, [ov.overlay, rowKey, selected]);

  const menuGroup = ov.overlay?.kind === 'menu' ? ov.overlay.group : ov.overlay?.kind === 'confirm' ? ov.overlay.menu?.group : undefined;
  const menuActions = menuGroup === undefined ? [] : actionsFor(ctx, menuGroup);
  const menuIndex = Math.max(0, Math.min(ov.index, menuActions.length - 1));
  const barActions = barFor(ctx);

  // True only when TabDetail renders a pane that takes Tab/Esc itself; a stale selection shows the placeholder,
  // which has no keys, so the router must keep handling them (else the focus is stuck in the detail).
  const ownsKeys =
    (snap.tab === 'sessions' && snap.focused !== null && snap.sessions.some((x) => x.id === snap.focused?.sessionId)) ||
    (snap.tab === 'agents' && snap.agents.some((a) => a.id === selected)) ||
    (snap.tab === 'inbox' && snap.inbox.some((r) => r.id === selected));

  useInput((input, key) => {
    if (key.ctrl && input === 'c') return quit();
    // Too small to show anything: only quitting is safe (d then Enter must not delete an invisible session).
    if (cols < MIN_COLUMNS || height < MIN_ROWS) return input === 'q' ? quit() : undefined;
    handleKey(input, key, {
      model,
      ctx,
      // Live, not as rendered: two keys in one stdin read must not both act on an overlay the first one closed.
      overlay: ov.peek(),
      menu: { actions: menuActions, index: menuIndex, setIndex: ov.setIndex },
      focus: at,
      setFocus: focusTo,
      focusSidebar: toSidebar,
      paneOwnsKeys: ownsKeys,
      openMenu: (anchor) => {
        const group = connected ? groupOf(snap.tab) : 'server';
        if (actionsFor(ctx, group).length > 0) open({ kind: 'menu', group, anchor, rowId: connected ? selected : null });
      },
      openPalette: () => ui.openPalette(),
      closeOverlay: close,
      runAction,
      confirmRun,
      quit,
      errors: { any: hasErrors, dismiss: dismissErrors },
      drawer: {
        open: cmd.result !== null,
        close: cmd.closeDrawer,
        page: (dir) => cmd.result !== null && cmd.scroll(dir * drawerRows, resultLines(cmd.result).length - drawerRows),
      },
    });
  });

  /** Esc on a popup: closes it, and a menu beside the sidebar hands the keyboard back to the sidebar. */
  const closePopup = (): void => {
    const o = ov.peek();
    close();
    if (o?.kind === 'menu' && o.anchor === 'sidebar') toSidebar();
  };
  /** A click on a row selects it (by id: the list may be scrolled) and gives the sidebar the keyboard. */
  const selectRow = (id: string): void => {
    model.select(snap.tab, id);
    toSidebar();
  };
  /** Enter on a row: selects it and opens its action menu beside it. */
  const activateRow = (id: string): void => {
    selectRow(id);
    const group = groupOf(snap.tab);
    if (actionsFor(ctx, group).length > 0) open({ kind: 'menu', group, anchor: 'sidebar', rowId: id });
  };
  const clickRow = (id: string): void => (model.getSnapshot().selected[snap.tab] === id ? activateRow(id) : selectRow(id));
  /** A menu row: runs it when enabled (a disabled one is highlighted, which shows its reason). */
  const clickMenuRow = (i: number): void => {
    const o = ov.peek();
    // Review Focus 2, as for Enter: the row the menu was opened for is no longer the selection.
    if (o?.kind === 'menu' && o.rowId !== null && o.rowId !== model.getSnapshot().selected[snap.tab]) return close();
    ov.setIndex(i);
    const a = menuActions[i];
    if (a !== undefined && enabledOf(a, ctx) === true) runAction(a);
  };
  const runButton = (a: Action): void => {
    if (enabledOf(a, ctx) === true) runAction(a);
  };
  const goToSession = (id: string): void => {
    model.setTab('sessions');
    model.select('sessions', id);
    toSidebar();
  };

  /**
   * One mouse event (§5.3): only the layer that has the keyboard is hit-tested: an open popup (a click outside it or
   * any right-click closes it), an open form (clicks elsewhere are ignored, never a cancel), else the screen. The `:`
   * line takes none.
   */
  const onMouse = (e: MouseEvent): void => {
    if (cols < MIN_COLUMNS || height < MIN_ROWS) return;
    const o = ov.peek();
    if (o?.kind === 'command') return;
    const layer: ClickLayer = o?.kind === 'menu' || o?.kind === 'confirm' || o?.kind === 'palette' ? 'popup' : o?.kind === 'form' ? 'form' : 'base';
    if (layer === 'popup' && e.kind === 'down' && e.button === 'right') {
      clicks.current = INITIAL_CLICK_STATE;
      return closePopup();
    }
    const all = registryRef.current.boxes();
    // Toasts are drawn over everything: a click on one never reaches what it covers.
    const over = all.filter((b) => b.layer === 'top' && e.x >= b.x && e.x < b.x + b.width && e.y >= b.y && e.y < b.y + b.height);
    const boxes = over.length > 0 ? over : all.filter((b) => b.layer === layer);
    const r = dispatchMouse(e, { boxes: () => boxes }, clicks.current);
    clicks.current = r.state;
    const h = r.hit?.handlers;
    switch (r.fired) {
      case 'click':
        if (h !== undefined) h.onClick?.();
        else if (layer === 'popup') closePopup();
        return;
      // Only surfaces that ask for it (rows, chips): the second click of a double on a button does nothing.
      case 'double':
        return h?.onDoubleClick?.();
      case 'right':
        return h?.onRightClick?.();
      case 'wheel':
        return h?.onWheel?.(e.dy);
      case null:
        return;
    }
  };
  // After the shell's `useInput`, so Ink's stdin listener is attached first.
  mouseControl.current = useMouse({ enabled: mouseOn, out: mouseOut, onEvent: onMouse });

  if (cols < MIN_COLUMNS || height < MIN_ROWS) {
    return <Text>{`ando ui needs at least ${MIN_COLUMNS}×${MIN_ROWS} (now ${cols}×${height})`}</Text>;
  }

  const o = ov.overlay;
  const dimmed = o?.kind === 'menu' || o?.kind === 'confirm' || o?.kind === 'palette';
  const keyboard = at === 'detail' && !dimmed;
  // Tab from the detail wraps to the header (§11.2); Esc returns to the list pane.
  const leave = (to?: 'next' | 'prev'): void => (to === 'next' ? focusTo('header') : toSidebar());
  // An open form takes over the detail pane, titled with the form's title; it has the keyboard.
  const form = o?.kind === 'form' ? o : null;
  const detailPane = (width: number) => (
    <Clickable id="detail" onClick={() => focusTo('detail')} width={width} height={lay.body} flexDirection="column" paddingLeft={1} overflow="hidden">
      <Text {...(at === 'detail' || form !== null ? tone(color, 'accent', { bold: true }, dimmed) : tone(color, 'dim'))}>
        {clip(form !== null ? `${color ? '' : '› '}${form.spec.title}` : `${!color && at === 'detail' ? '› ' : ''}${TITLES[snap.tab].toUpperCase()}`, width - 2)}
      </Text>
      {form !== null ? (
        <ClickLayerScope layer="form">
          <Form
            spec={form.spec}
            cwd={ui.cwd}
            error={form.error}
            onSubmit={(values) => submitForm(form.submit, values)}
            onCancel={cancelForm}
            onEdit={() => ov.setFormError(null)}
            width={width - 2}
            height={Math.max(1, lay.body - 1)}
            color={color}
            focused
          />
        </ClickLayerScope>
      ) : (
        <DimContext value={dimmed && color}>
          {detail ?? (
            <TabDetail
              snap={snap}
              model={model}
              width={width}
              height={lay.body}
              color={color}
              keyboard={keyboard}
              info={info}
              onInfo={setInfo}
              onLeave={leave}
              {...(land === undefined ? {} : { land })}
            />
          )}
        </DimContext>
      )}
    </Clickable>
  );

  const overlayHint =
    o?.kind === 'menu'
      ? MENU_HINT
      : o?.kind === 'confirm'
        ? CONFIRM_HINT
        : o?.kind === 'form'
          ? FORM_HINT
          : o?.kind === 'palette'
            ? PALETTE_HINT
            : cmd.running !== null
              ? `running: ${cmd.running}`
              : null;
  // §11.2: the bar leads with what Enter does where the focus is; a pane that owns its keys shows its own hints.
  const menuAvailable = actionsFor(ctx, connected ? groupOf(snap.tab) : 'server').length > 0;
  const enterHint: string | null =
    at === 'header'
      ? `←→ tabs  ⏎ ${!connected ? 'card' : snap.tab === 'server' ? 'detail' : 'list'}`
      : at === 'detail' && ownsKeys && connected
        ? null
        : menuAvailable
          ? '⏎ menu'
          : null;
  const bar = (
    <ActionBar
      actions={barActions}
      ctx={ctx}
      overlayHint={overlayHint}
      showQuit
      width={cols}
      color={color}
      hint={enterHint}
      onButton={runButton}
      onMore={() => ui.openPalette()}
      onQuit={quit}
    />
  );
  let body: ReactNode;
  if (snap.connection.status !== 'connected') {
    // The footer row shows the connection (it outranks the bar), so the bar sits under the card.
    body = (
      <Box flexDirection="column">
        <Disconnected connection={snap.connection} width={cols} height={lay.body - 1} color={color} buttons={CARD_BUTTONS} onButton={runButton} />
        {bar}
      </Box>
    );
  } else if (snap.tab === 'server') body = detailPane(cols);
  else
    body = (
      <>
        <Sidebar
          title={TITLES[snap.tab]}
          count={sidebarRows.length}
          {...(snap.tab === 'sessions' ? { subtitle: 'sorted by needs-you' } : {})}
          rows={sidebarRows}
          selected={selected}
          focused={at === 'sidebar' && form === null}
          height={lay.body}
          width={lay.sidebar}
          color={color}
          dimmed={dimmed}
          onRowClick={clickRow}
          onRowActivate={activateRow}
          onWheel={(dy) => model.move(snap.tab, Math.sign(dy))}
          onFocus={toSidebar}
        />
        {detailPane(lay.detail)}
      </>
    );

  let popup: ReactNode = null;
  if (o?.kind === 'menu' || o?.kind === 'confirm') {
    const anchor = o.kind === 'menu' ? o.anchor : (o.menu?.anchor ?? null);
    const sidebar = connected && snap.tab !== 'server' ? lay.sidebar : 0;
    const p = { actions: menuActions, ctx, selectedIndex: menuIndex, confirm: o.kind === 'confirm' ? o.action : null, maxRows: Math.max(1, lay.body - 3) };
    const place = placePopup({ anchor, cols, sidebar, body: lay.body, line: selectedLine(sidebarRows, selected, lay.body) }, (width) => menuHeight({ ...p, width }));
    popup = (
      <Clickable id="popup" onClick={() => {}} position="absolute" top={1 + place.top} left={place.left}>
        <ActionMenu
          {...p}
          width={place.width}
          color={color}
          onRow={clickMenuRow}
          onWheel={(dy) => ov.setIndex(Math.max(0, Math.min(menuActions.length - 1, menuIndex + Math.sign(dy))))}
          onConfirm={confirmRun}
          onCancel={close}
        />
      </Clickable>
    );
  }

  if (o?.kind === 'palette') {
    const width = paletteWidth(cols);
    const rows = Math.max(1, Math.min(PALETTE_ROWS, lay.body - 4));
    const top = Math.max(0, Math.floor((lay.body - paletteHeight(rows)) / 2));
    popup = (
      <Clickable id="popup" onClick={() => {}} position="absolute" top={1 + top} left={Math.floor((cols - width) / 2)}>
        <Palette key={paletteOpens.current} ctx={ctx} mode={o.mode} initialQuery={o.query} width={width} rows={rows} color={color} onChoose={choosePalette} onClose={close} />
      </Clickable>
    );
  }

  let footer: ReactNode = bar;
  if (snap.connection.status !== 'connected') footer = <Footer mode={{ kind: 'connection', connection: snap.connection }} color={color} width={cols} />;
  else if (o?.kind === 'command')
    footer = (
      <Footer
        mode={{ kind: 'command' }}
        color={color}
        width={cols}
        commandLine={
          <CommandLine
            history={cmd.history}
            color={color}
            onClose={close}
            onRun={(line) => {
              close();
              cmd.run(line);
            }}
          />
        }
      />
    );

  const result = cmd.result;
  return (
    <ClickRegistryProvider registryRef={registryRef}>
      <Box width={cols} height={height} flexDirection="column">
        <Header tab={snap.tab} inbox={snap.inbox.length} totals={snap.totals} color={color} width={cols} focused={at === 'header' && o === null} onTab={(t) => runAction(findAction(`ui.tab.${t}`))} />
        <Box height={lay.body}>{body}</Box>
        {result === null ? (
          <Ticker entries={snap.ticker} rows={lay.ticker} width={cols} color={color} dimmed={dimmed} {...(connected ? { onSession: goToSession } : {})} />
        ) : (
          <ResultsDrawer
            result={result}
            height={lay.ticker}
            width={cols}
            offset={cmd.offset}
            color={color}
            onWheel={(dy) => cmd.scroll(dy, resultLines(result).length - lay.ticker)}
          />
        )}
        {footer}
        <ClickLayerScope layer="popup">{popup}</ClickLayerScope>
        <Box position="absolute" top={1} right={0}>
          <ClickLayerScope layer="top">
            <Toasts toasts={toasts} width={Math.max(24, cols - lay.sidebar - 14)} color={color} onClick={dismissErrors} />
          </ClickLayerScope>
        </Box>
      </Box>
    </ClickRegistryProvider>
  );
}
