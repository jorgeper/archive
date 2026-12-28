import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InputRequest, SessionListItem, SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionShow } from '../src/commands/session.js';
import { InputPanel } from '../src/ui/attach/InputPanel.js';
import { type ClickHandlers, type ClickRegistry, dispatchMouse, INITIAL_CLICK_STATE } from '../src/ui/tui/mouse/ClickRegistry.js';
import { DISABLE_MOUSE, ENABLE_MOUSE, type MouseEvent } from '../src/ui/tui/mouse/parse.js';
import { mouseWanted } from '../src/ui/tui/mouse/useMouse.js';
import { resetPaletteHistory } from '../src/ui/tui/palette/entries.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { DETAIL_COLUMN, detailFocused, FORM_HINT, MENU_HINT, menuLabels, sidebarFocused } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const END = '\u001b[F';
/** Longer than the double-click window: the next click on the same cell is a new single click. */
const PAUSE = 450;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
type Screen = { lastFrame: () => string | undefined; stdin: { write: (s: string) => void } };
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');
const frame = (app: Screen): string => plain(app.lastFrame());
const until = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);
const gone = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).not.toContain(text) : expect(frame(app)).not.toMatch(text)), WAIT);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Where = { minX?: number; maxX?: number; minY?: number; dx?: number };
/** The 0-based cell of the first `text` in the plain frame (top to bottom, then left to right) inside `where`. */
function cellOf(app: Screen, text: string, where: Where = {}): { x: number; y: number } {
  const lines = frame(app).split('\n');
  for (let y = where.minY ?? 0; y < lines.length; y++) {
    const line = lines[y] as string;
    let x = line.indexOf(text, where.minX ?? 0);
    while (x >= 0 && where.maxX !== undefined && x >= where.maxX) x = -1;
    if (x >= 0) return { x: x + (where.dx ?? 0), y };
  }
  throw new Error(`"${text}" is not on the screen:\n${frame(app)}`);
}
const sgr = (code: number, x: number, y: number, final: 'M' | 'm'): string => `\u001b[<${code};${x + 1};${y + 1}${final}`;
/** A left click (press and release on one cell) on `text`. */
function click(app: Screen, text: string, where?: Where): void {
  const { x, y } = cellOf(app, text, where);
  app.stdin.write(sgr(0, x, y, 'M') + sgr(0, x, y, 'm'));
}
function rightClick(app: Screen, text: string, where?: Where): void {
  const { x, y } = cellOf(app, text, where);
  app.stdin.write(sgr(2, x, y, 'M') + sgr(2, x, y, 'm'));
}
/** One wheel notch over `text`: button 64 (up, dy -3) or 65 (down, dy +3). */
function wheel(app: Screen, text: string, dy: -1 | 1, where?: Where): void {
  const { x, y } = cellOf(app, text, where);
  app.stdin.write(sgr(dy < 0 ? 64 : 65, x, y, 'M'));
}
const SIDEBAR = { maxX: DETAIL_COLUMN - 1 };

describe('dispatchMouse', () => {
  const ev = (over: Partial<MouseEvent>): MouseEvent => ({ kind: 'down', button: 'left', x: 2, y: 1, shift: false, ctrl: false, alt: false, dy: 0, ...over });
  const registry = (boxes: Array<{ id: string; x: number; y: number; width: number; height: number; handlers: ClickHandlers }>): ClickRegistry => ({
    boxes: () => boxes,
  });
  const row: ClickHandlers = { onClick: () => {}, onDoubleClick: () => {}, onRightClick: () => {} };
  const reg = registry([
    { id: 'list', x: 0, y: 0, width: 10, height: 10, handlers: { onWheel: () => {} } },
    { id: 'row', x: 0, y: 1, width: 10, height: 2, handlers: row },
  ]);

  it('a click is a press and a release on one cell within 400 ms; a second one there is a double', () => {
    let r = dispatchMouse(ev({}), reg, INITIAL_CLICK_STATE, 1000);
    expect(r.fired).toBeNull();
    r = dispatchMouse(ev({ kind: 'up' }), reg, r.state, 1100);
    expect(r.fired).toBe('click');
    expect(r.hit?.id).toBe('row');
    r = dispatchMouse(ev({}), reg, r.state, 1200);
    r = dispatchMouse(ev({ kind: 'up' }), reg, r.state, 1250);
    expect(r.fired).toBe('double');
    expect(r.hit?.id).toBe('row');
    // A third click starts over.
    r = dispatchMouse(ev({}), reg, r.state, 1300);
    r = dispatchMouse(ev({ kind: 'up' }), reg, r.state, 1350);
    expect(r.fired).toBe('click');
  });

  it('no click for a slow press, a release elsewhere, or other buttons; a late second click is single', () => {
    let r = dispatchMouse(ev({}), reg, INITIAL_CLICK_STATE, 0);
    expect(dispatchMouse(ev({ kind: 'up' }), reg, r.state, 401).fired).toBeNull();
    expect(dispatchMouse(ev({ kind: 'up', x: 3 }), reg, r.state, 10).fired).toBeNull();
    expect(dispatchMouse(ev({ kind: 'up', button: 'middle' }), reg, r.state, 10).fired).toBeNull();
    r = dispatchMouse(ev({ kind: 'up' }), reg, r.state, 10);
    r = dispatchMouse(ev({}), reg, r.state, 500);
    expect(dispatchMouse(ev({ kind: 'up' }), reg, r.state, 520).fired).toBe('click');
  });

  it('a double whose second click lands on another box hits nothing; right press and wheel find their handlers', () => {
    const moved = registry([{ id: 'popup', x: 0, y: 0, width: 10, height: 10, handlers: { onClick: () => {} } }]);
    let r = dispatchMouse(ev({}), reg, INITIAL_CLICK_STATE, 0);
    r = dispatchMouse(ev({ kind: 'up' }), reg, r.state, 10);
    r = dispatchMouse(ev({}), moved, r.state, 20);
    r = dispatchMouse(ev({ kind: 'up' }), moved, r.state, 30);
    expect(r).toMatchObject({ fired: 'double', hit: null });
    expect(dispatchMouse(ev({ button: 'right' }), reg, INITIAL_CLICK_STATE, 0)).toMatchObject({ fired: 'right', hit: { id: 'row' } });
    // The wheel goes to the innermost box with a wheel handler: the list, not the row.
    expect(dispatchMouse(ev({ kind: 'wheel', button: 'none', dy: 3 }), reg, INITIAL_CLICK_STATE, 0)).toMatchObject({ fired: 'wheel', hit: { id: 'list' } });
    expect(dispatchMouse(ev({ kind: 'up', x: 50 }), reg, { down: { x: 50, y: 1, at: 0 }, last: null }, 1)).toMatchObject({ fired: 'click', hit: null });
  });

  it('mouseWanted: a TTY, unless ANDO_NO_MOUSE is 1, true or yes', () => {
    expect(mouseWanted(true, {})).toBe(true);
    expect(mouseWanted(false, {})).toBe(false);
    expect(mouseWanted(true, { ANDO_NO_MOUSE: '1' })).toBe(false);
    expect(mouseWanted(true, { ANDO_NO_MOUSE: '0' })).toBe(true);
    // `1`, `true` and `yes`, in any case, switch it off; anything else leaves it on.
    for (const off of ['true', 'TRUE', 'yes', 'Yes', ' 1 ']) expect(mouseWanted(true, { ANDO_NO_MOUSE: off }), off).toBe(false);
    for (const on of ['', 'no', 'false', 'off']) expect(mouseWanted(true, { ANDO_NO_MOUSE: on }), on).toBe(true);
  });
});

describe('the mouse in ando ui', () => {
  let h: Harness;
  let model: TuiModel;
  let wsCount = 0;
  let unmount: (() => void) | undefined;

  const json = async <T,>(argv: string[]): Promise<T> => {
    const r = await h.runCli([...argv, '--json']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    return JSON.parse(r.stdout) as T;
  };
  const show = (id: string): Promise<SessionShow> => json<SessionShow>(['session', 'show', id]);
  const workspace = (): string => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return ws;
  };
  const newSession = (task = 'file my notes'): Promise<SessionRecord> =>
    json<SessionRecord>(['session', 'create', '--agent', 'librarian', '--task', task, '--workspace', workspace()]);
  const untilState = async (id: string, state: string): Promise<void> => {
    await vi.waitFor(async () => expect((await show(id)).session.execution_state).toBe(state), WAIT);
  };
  const waitingSession = async (task?: string): Promise<SessionRecord> => {
    const s = await newSession(task);
    await json(['session', 'send', s.id, PERMISSION]);
    await untilState(s.id, 'waiting_for_input');
    return s;
  };
  const idleSession = async (task?: string, script = 'fake: delta a | delta b'): Promise<SessionRecord> => {
    const s = await newSession(task);
    await json(['session', 'send', s.id, script]);
    await untilState(s.id, 'idle');
    return s;
  };
  const mount = async (
    opts: {
      mouse?: boolean;
      out?: (s: string) => void;
      rows?: number;
      /** 100 by default; the bar tests widen it so `[i Interrupt turn]` survives `fitBar` next to the `⏎ menu` hint. */
      columns?: number;
      select?: string;
      env?: NodeJS.ProcessEnv;
      suspend?: (fn: () => void | Promise<void>) => Promise<void>;
      detail?: ReactNode;
    } = {},
  ) => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    if (opts.select !== undefined) model.select('sessions', opts.select);
    const out = opts.out ?? (() => {});
    const app = render(
      <TuiApp
        model={model}
        color={false}
        columns={opts.columns ?? 100}
        rows={opts.rows ?? 30}
        onExit={() => {}}
        env={opts.env ?? {}}
        suspend={(opts.suspend ?? (async (fn: () => void | Promise<void>) => fn())) as never}
        {...(opts.mouse === false ? {} : { mouse: { enabled: true, out } })}
        {...(opts.detail === undefined ? {} : { detail: opts.detail })}
      />,
    );
    unmount = app.unmount;
    if (opts.select !== undefined) await vi.waitFor(() => expect(model.getSnapshot().focused?.show?.session.id).toBe(opts.select), WAIT);
    // The first frame is laid out before the first click is measured.
    await until(app, sidebarFocused('sessions'));
    return app;
  };

  beforeEach(async () => {
    resetPaletteHistory();
    h = await startHarness();
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(0);
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN])).code).toBe(0);
  });
  afterEach(async () => {
    unmount?.();
    unmount = undefined;
    await model?.stop();
    await h.close();
  });

  it('enabling writes the SGR sequences and unmount disables', { timeout: 20_000 }, async () => {
    const out = vi.fn();
    const app = await mount({ out });
    expect(out).toHaveBeenCalledWith(ENABLE_MOUSE);
    expect(out).not.toHaveBeenCalledWith(DISABLE_MOUSE);
    app.unmount();
    unmount = undefined;
    expect(out).toHaveBeenLastCalledWith(DISABLE_MOUSE);
  });

  it('click a tab switches; click a row selects; click the selected row opens the menu; click a menu row runs it', { timeout: 20_000 }, async () => {
    const a = await idleSession('alpha notes');
    const b = await waitingSession('beta notes');
    const app = await mount();
    await vi.waitFor(() => expect(model.getSnapshot().sessions).toHaveLength(2), WAIT);
    await until(app, 'alpha notes');
    click(app, 'Agents');
    await vi.waitFor(() => expect(model.getSnapshot().tab).toBe('agents'), WAIT);
    await until(app, sidebarFocused('agents'));
    click(app, 'Sessions');
    await vi.waitFor(() => expect(model.getSnapshot().tab).toBe('sessions'), WAIT);
    await until(app, 'alpha notes');
    // Needs-you first: beta is on top and selected; a click on alpha selects it, a second on beta selects it back.
    click(app, 'alpha notes', SIDEBAR);
    await vi.waitFor(() => expect(model.getSnapshot().selected.sessions).toBe(a.id), WAIT);
    expect(frame(app)).not.toContain(MENU_HINT);
    await sleep(PAUSE);
    click(app, 'beta notes', SIDEBAR);
    await vi.waitFor(() => expect(model.getSnapshot().selected.sessions).toBe(b.id), WAIT);
    await sleep(PAUSE);
    click(app, 'beta notes', SIDEBAR);
    await until(app, MENU_HINT);
    expect(menuLabels(frame(app))).toContain('Interrupt turn');
    click(app, 'Interrupt turn');
    await gone(app, MENU_HINT);
    await untilState(b.id, 'interrupted');
  });

  it('double-click on a row opens its menu; right-click closes the menu; click outside closes it', { timeout: 20_000 }, async () => {
    const a = await idleSession('alpha notes');
    await waitingSession('beta notes');
    const app = await mount();
    await vi.waitFor(() => expect(model.getSnapshot().sessions).toHaveLength(2), WAIT);
    await until(app, 'alpha notes');
    // Double-click on the row that is not selected: the first click selects it, the second activates it.
    click(app, 'alpha notes', SIDEBAR);
    click(app, 'alpha notes', SIDEBAR);
    await until(app, MENU_HINT);
    expect(model.getSnapshot().selected.sessions).toBe(a.id);
    // Right-click anywhere closes it.
    rightClick(app, 'Server');
    await gone(app, MENU_HINT);
    expect(model.getSnapshot().tab).toBe('sessions');
    // Right-click on a row opens its menu.
    await sleep(PAUSE);
    rightClick(app, 'alpha notes', SIDEBAR);
    await until(app, MENU_HINT);
    // A click outside closes it and does nothing else: the tab under the pointer does not switch.
    click(app, 'Agents');
    await gone(app, MENU_HINT);
    await sleep(50);
    expect(model.getSnapshot().tab).toBe('sessions');
    await until(app, sidebarFocused('sessions'));
    // A click inside the popup but off a row keeps it open.
    app.stdin.write('\r');
    await until(app, MENU_HINT);
    const { x, y } = cellOf(app, '╭');
    app.stdin.write(sgr(0, x + 2, y, 'M') + sgr(0, x + 2, y, 'm'));
    await sleep(100);
    expect(frame(app)).toContain(MENU_HINT);
  });

  it('Review Focus 3a: mouse bytes never reach the composer', { timeout: 20_000 }, async () => {
    const s = await idleSession('alpha notes', 'fake: delta first reply line');
    const app = await mount({ select: s.id });
    app.stdin.write('o');
    await until(app, detailFocused('sessions'));
    await until(app, 'first reply line');
    click(app, 'first reply line');
    wheel(app, 'first reply line', -1);
    rightClick(app, 'first reply line');
    await sleep(100);
    expect(frame(app)).not.toContain('[<');
    expect(frame(app)).not.toMatch(/\d+;\d+;\d+/);
    // The composer still has the keyboard and its draft is what was typed.
    app.stdin.write('hi');
    await until(app, /› hi ?/);
    expect(frame(app)).not.toMatch(/› \S*\[</);
    await until(app, detailFocused('sessions'));
  });

  it('Review Focus 3b: a click on a scrolled list hits the row under the pointer', { timeout: 30_000 }, async () => {
    const tasks = Array.from({ length: 12 }, (_, i) => `task ${String(i + 1).padStart(2, '0')}`);
    for (const t of tasks) await newSession(t);
    const listed = await json<SessionListItem[]>(['session', 'list']);
    const idOf = (task: string): string => listed.find((x) => x.task_objective === task)?.id ?? '';
    const firstVisible = (app: Screen): string => {
      const m = /task \d\d/.exec(frame(app).split('\n').map((l) => l.slice(0, DETAIL_COLUMN - 1)).join('\n'));
      if (m === null) throw new Error('no row is visible');
      return m[0];
    };
    // 24 rows: one-line rows; 34 rows: two-line rows. The long ticker leaves the sidebar too short for all twelve.
    for (const rows of [24, 34]) {
      const app = await mount({ rows });
      await vi.waitFor(() => expect(model.getSnapshot().sessions).toHaveLength(12), WAIT);
      app.stdin.write('t');
      await sleep(100);
      const initial = firstVisible(app);
      app.stdin.write(END);
      // The window scrolled: the first visible row is not the list's first.
      await vi.waitFor(() => expect(firstVisible(app)).not.toBe(initial), WAIT);
      const top = firstVisible(app);
      const ids = (await json<SessionListItem[]>(['session', 'list'])).map((x) => x.id);
      expect(ids).toContain(idOf(top));
      const selected = model.getSnapshot().selected.sessions;
      expect(selected).not.toBe(idOf(top));
      if (rows === 24) click(app, top, SIDEBAR);
      else {
        // Two-line rows: a click on the row's second line hits that row too.
        const { y } = cellOf(app, top, SIDEBAR);
        app.stdin.write(sgr(0, 4, y + 1, 'M') + sgr(0, 4, y + 1, 'm'));
      }
      await vi.waitFor(() => expect(model.getSnapshot().selected.sessions).toBe(idOf(top)), WAIT);
      unmount?.();
      unmount = undefined;
      await model.stop();
    }
  });

  it('wheel over the log scrolls it; wheel over the sidebar moves the selection', { timeout: 20_000 }, async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `log line ${String(i).padStart(2, '0')}`);
    const s = await idleSession('alpha notes', `fake: ${lines.map((l) => `tool Read {"file":"${l}"}`).join(' | ')}`);
    const other = await idleSession('beta notes');
    const app = await mount({ select: s.id });
    await until(app, 'log line 59');
    wheel(app, 'log line 59', -1);
    wheel(app, 'log line 5', -1, { minX: DETAIL_COLUMN });
    await gone(app, 'log line 59');
    // Back down to the tail.
    for (let i = 0; i < 4; i++) wheel(app, 'log line', 1, { minX: DETAIL_COLUMN });
    await until(app, 'log line 59');

    // alpha is selected; the wheel moves toward beta, wherever the board put it.
    expect(model.getSnapshot().selected.sessions).toBe(s.id);
    const down = cellOf(app, 'beta notes', SIDEBAR).y > cellOf(app, 'alpha notes', SIDEBAR).y;
    wheel(app, 'alpha notes', down ? 1 : -1, SIDEBAR);
    await vi.waitFor(() => expect(model.getSnapshot().selected.sessions).toBe(other.id), WAIT);
    // One row per notch, and clamped at the end of the list.
    wheel(app, 'alpha notes', down ? 1 : -1, SIDEBAR);
    await sleep(100);
    expect(model.getSnapshot().selected.sessions).toBe(other.id);
  });

  it('card buttons answer: click [ Allow ] resolves the request', { timeout: 20_000 }, async () => {
    const s = await waitingSession();
    const app = await mount({ select: s.id });
    await until(app, '[ Allow ]');
    expect(frame(app)).toContain('[ Allow ]  [ Allow always ]  [ Deny ]  [ Deny with message ]');
    // The keys are still listed.
    expect(frame(app)).toContain('[a]llow');
    const request = (await show(s.id)).pending_inputs[0] as InputRequest;
    click(app, '[ Allow ]', { dx: 2 });
    await vi.waitFor(async () => expect((await json<InputRequest>(['input', 'show', request.id])).status).toBe('resolved'), WAIT);
    await gone(app, '[ Allow ]');
  });

  it('a question card: [ Answer ] on an option answers with it', { timeout: 20_000 }, async () => {
    const question = {
      questions: [{ question: 'Which colour?', header: '', multiSelect: false, options: [{ label: 'red', description: '' }, { label: 'blue', description: '' }] }],
    };
    const s = await newSession();
    await json(['session', 'send', s.id, `fake: question ${JSON.stringify(question)} | delta ok`]);
    await untilState(s.id, 'waiting_for_input');
    const app = await mount({ select: s.id });
    await until(app, 'Which colour?');
    await until(app, /blue +\[ Answer \]/);
    const request = (await show(s.id)).pending_inputs[0] as InputRequest;
    click(app, '[ Answer ]', { minY: cellOf(app, 'blue', { minX: DETAIL_COLUMN }).y, dx: 2 });
    await vi.waitFor(async () => expect((await json<InputRequest>(['input', 'show', request.id])).status).toBe('resolved'), WAIT);
    expect(JSON.stringify(await json<InputRequest>(['input', 'show', request.id]))).toContain('"blue"');
  });

  it('the editor gets a terminal without mouse reporting, and reporting resumes after', { timeout: 20_000 }, async () => {
    const seen: string[] = [];
    const out = (bytes: string): void => {
      seen.push(bytes === ENABLE_MOUSE ? 'enable' : bytes === DISABLE_MOUSE ? 'disable' : bytes);
    };
    // While the editor has the terminal the ui must not read stdin: Ink stops reading, and a `data` listener left
    // behind would switch the stream to flowing mode and swallow the editor's keystrokes.
    const screen: { stdin?: { listenerCount: (event: string) => number } } = {};
    const suspend = async (fn: () => void | Promise<void>): Promise<void> => {
      seen.push(`editor data=${screen.stdin?.listenerCount('data')}`);
      await fn();
    };
    const app = await mount({ out, suspend, env: { EDITOR: 'true' } });
    screen.stdin = app.stdin as unknown as { listenerCount: (event: string) => number };
    expect(screen.stdin.listenerCount('data')).toBe(1);
    app.stdin.write('2');
    await until(app, sidebarFocused('agents'));
    app.stdin.write('e');
    await vi.waitFor(() => expect(seen).toEqual(['enable', 'disable', 'editor data=0', 'enable']), WAIT);
    expect(screen.stdin.listenerCount('data')).toBe(1);
    // The mouse works again afterwards.
    click(app, 'Sessions');
    await vi.waitFor(() => expect(model.getSnapshot().tab).toBe('sessions'), WAIT);
  });

  it('toasts absorb clicks: a click on an error toast over a card button dismisses it and answers nothing', { timeout: 20_000 }, async () => {
    const s = await waitingSession();
    const request = (await show(s.id)).pending_inputs[0] as InputRequest;
    const answered = vi.fn();
    // The card at the top of the detail, so the toast stack (rows 1-9) lies over its buttons.
    const app = await mount({ detail: <InputPanel pending={[request]} onRespond={answered} focused={false} color={false} buttons /> });
    app.stdin.write('3');
    await until(app, '[ Deny with message ]');
    const button = cellOf(app, '[ Deny with message ]', { dx: 4 });
    for (let i = 0; i < 3; i++) {
      model.setMessage({ kind: 'err', text: `E_TEST: failure number ${i}, a message that is long enough to wrap onto three lines of the toast stack, which reaches the card's buttons` });
      await until(app, `failure number ${i}`);
    }
    // The toast now covers the button's cell.
    const covered = frame(app).split('\n')[button.y] ?? '';
    expect(covered).not.toContain('[ Deny with message ]');
    expect(covered.slice(button.x - 1, button.x + 2).trim()).not.toBe('');
    app.stdin.write(sgr(0, button.x, button.y, 'M') + sgr(0, button.x, button.y, 'm'));
    await gone(app, 'failure number');
    await sleep(100);
    expect(answered).not.toHaveBeenCalled();
    expect((await json<InputRequest>(['input', 'show', request.id])).status).toBe('pending');
    expect(frame(app)).toContain('[ Deny with message ]');
    // With the toasts gone the same cell is the button again: it opens the deny-with-message line.
    await sleep(PAUSE);
    app.stdin.write(sgr(0, button.x, button.y, 'M') + sgr(0, button.x, button.y, 'm'));
    await until(app, 'deny with message (enter sends');
    expect(answered).not.toHaveBeenCalled();
  });

  it('a double-click on a bar button runs it once', { timeout: 20_000 }, async () => {
    const interrupt = vi.spyOn(TuiModel.prototype, 'interrupt');
    const a = await waitingSession('alpha notes');
    const app = await mount({ select: a.id, columns: 120 });
    await until(app, '[i Interrupt turn]');
    const { x, y } = cellOf(app, '[i Interrupt turn]', { dx: 3 });
    const one = sgr(0, x, y, 'M') + sgr(0, x, y, 'm');
    app.stdin.write(one + one);
    await untilState(a.id, 'interrupted');
    await sleep(200);
    expect(interrupt).toHaveBeenCalledTimes(1);
    interrupt.mockRestore();
  });

  it('bar button click runs; palette row click runs; form button click submits', { timeout: 20_000 }, async () => {
    const a = await waitingSession('alpha notes');
    const app = await mount({ select: a.id, columns: 120 });
    await until(app, '[i Interrupt turn]');
    click(app, '[i Interrupt turn]', { dx: 3 });
    await untilState(a.id, 'interrupted');

    const b = await waitingSession('beta notes');
    model.select('sessions', b.id);
    await vi.waitFor(() => expect(model.getSnapshot().focused?.show?.session.id).toBe(b.id), WAIT);
    click(app, '[^K more]', { dx: 2 });
    await until(app, '│ ⌕ ');
    click(app, 'Interrupt turn', { minY: cellOf(app, '│ ⌕ ').y });
    await gone(app, '│ ⌕ ');
    await untilState(b.id, 'interrupted');

    // The New session form: a click on a field focuses it, a click on the button submits.
    await until(app, sidebarFocused('sessions'));
    app.stdin.write('n');
    await until(app, FORM_HINT);
    await until(app, '› task');
    app.stdin.write('tidy inbox');
    await until(app, 'tidy inbox');
    click(app, 'workspace', { minX: DETAIL_COLUMN });
    await until(app, '› workspace');
    app.stdin.write(workspace());
    await sleep(50);
    // A click outside the form is ignored: no tab switch, the form stays.
    click(app, 'Agents');
    await sleep(100);
    expect(model.getSnapshot().tab).toBe('sessions');
    expect(frame(app)).toContain(FORM_HINT);
    click(app, '[ Create ]', { dx: 2 });
    await vi.waitFor(async () => expect(await json<SessionListItem[]>(['session', 'list'])).toHaveLength(3), WAIT);
    await gone(app, FORM_HINT);
  });

  it('a click on a chip toggles it; a click on a select option chooses it', { timeout: 20_000 }, async () => {
    const app = await mount();
    app.stdin.write('2');
    await until(app, sidebarFocused('agents'));
    app.stdin.write('N');
    await until(app, FORM_HINT);
    const skills = (): string => frame(app).split('\n').find((l) => /(?:› | {2})skills /.test(l)) ?? '';
    // Unfocused, the field is one summary line; a click on it focuses it and shows the chips.
    await vi.waitFor(() => expect(skills()).toContain('0 of 1'), WAIT);
    click(app, '0 of 1', { minX: DETAIL_COLUMN });
    await until(app, '› skills');
    await until(app, 'note-taking');
    expect(skills()).not.toContain('✓ note-taking');
    await sleep(PAUSE);
    click(app, 'note-taking', { minX: DETAIL_COLUMN });
    await vi.waitFor(() => expect(skills()).toContain('✓ note-taking'), WAIT);
    await until(app, '› skills');
    await sleep(PAUSE);
    click(app, 'note-taking', { minX: DETAIL_COLUMN });
    await vi.waitFor(() => expect(skills()).not.toContain('✓ note-taking'), WAIT);
    // Rows and chips opt in to the double-click: two quick clicks on a chip toggle it twice (on, then off).
    await sleep(PAUSE);
    const chip = cellOf(app, 'note-taking', { minX: DETAIL_COLUMN });
    const one = sgr(0, chip.x, chip.y, 'M') + sgr(0, chip.x, chip.y, 'm');
    // In one chunk, so the second is certainly within the window (were it ignored, the chip would stay on).
    app.stdin.write(one + one);
    await sleep(150);
    expect(skills()).not.toContain('✓ note-taking');
    // start from: blank or copy librarian.
    click(app, 'copy librarian', { minX: DETAIL_COLUMN });
    await until(app, '● copy librarian');
  });

  it('with mouse disabled nothing is written and keyboard paths still work', { timeout: 20_000 }, async () => {
    const out = vi.fn();
    const app = await mount({ mouse: false, out });
    click(app, 'Agents');
    await sleep(100);
    expect(model.getSnapshot().tab).toBe('sessions');
    expect(frame(app)).not.toContain('[<');
    app.stdin.write('2');
    await until(app, sidebarFocused('agents'));
    app.unmount();
    unmount = undefined;
    expect(out).not.toHaveBeenCalled();
  });
});
