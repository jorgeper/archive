import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionShow } from '../src/commands/session.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { detailFocused, detailTitle, MENU_HINT, sidebarFocused } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const DOWN = '\u001b[B';
const ESC = '\u001b';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');

describe('TuiApp', () => {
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
  const newSession = async (): Promise<SessionRecord> => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return json<SessionRecord>(['session', 'create', '--agent', 'librarian', '--task', 'file my notes', '--workspace', ws]);
  };
  const untilState = async (id: string, state: string): Promise<void> => {
    await vi.waitFor(async () => expect((await show(id)).session.execution_state).toBe(state), WAIT);
  };
  const idleSession = async (): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: delta a | delta b']);
    await untilState(s.id, 'idle');
    return s;
  };
  const waitingSession = async (): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, PERMISSION]);
    await untilState(s.id, 'waiting_for_input');
    return s;
  };
  const mount = async (props: { columns?: number; rows?: number; onExit?: () => void } = {}) => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const onExit = props.onExit ?? (() => {});
    const el = (cols: number, rows: number) => <TuiApp model={model} color={false} columns={cols} rows={rows} onExit={onExit} env={{}} />;
    const app = render(el(props.columns ?? 100, props.rows ?? 30));
    unmount = app.unmount;
    return { app, el };
  };
  const frame = (app: { lastFrame: () => string | undefined }): string => plain(app.lastFrame());
  const footer = (app: { lastFrame: () => string | undefined }): string => frame(app).trimEnd().split('\n').at(-1) ?? '';
  const until = (app: { lastFrame: () => string | undefined }, text: string | RegExp) =>
    vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);

  beforeEach(async () => {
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

  it('renders header tabs, counts and the sessions list', async () => {
    await idleSession();
    await waitingSession();
    const { app } = await mount();
    const f = frame(app);
    for (const t of ['Sessions', 'Agents', 'Inbox 1', 'Skills', 'MCP', 'Server', '1 waiting', '◐ librarian', 'permission Bash']) expect(f).toContain(t);
    expect(app.lastFrame()).not.toMatch(ANSI);
  });

  it('number keys and ]/[ switch tabs; the sidebar shows that tab\'s rows', async () => {
    await idleSession();
    await waitingSession();
    const { app } = await mount();
    app.stdin.write('2');
    await until(app, sidebarFocused('agents'));
    expect(frame(app)).toMatch(/librarian {2}claude-sonnet/);
    app.stdin.write(']');
    await until(app, sidebarFocused('inbox'));
    expect(frame(app)).toMatch(/◐ librarian Bash/);
    app.stdin.write('[');
    await until(app, sidebarFocused('agents'));
    app.stdin.write('6');
    await until(app, detailTitle('server'));
  });

  it('arrow keys move the selection; Enter opens the menu, Open focuses the detail and Esc returns', async () => {
    const a = await idleSession();
    const b = await idleSession();
    const { app } = await mount();
    const marker = (): number => frame(app).split('\n').findIndex((l) => l.includes('›') && l.includes('librarian'));
    const first = marker();
    expect(first).toBeGreaterThan(-1);
    app.stdin.write(DOWN);
    // A board row is two lines: the marker moves down by two.
    await vi.waitFor(() => expect(marker()).toBe(first + 2), WAIT);
    const id = model.getSnapshot().selected.sessions;
    expect([a.id, b.id]).toContain(id);
    app.stdin.write('\r');
    await until(app, MENU_HINT);
    app.stdin.write('\r'); // Open, the first row
    await until(app, detailFocused('sessions'));
    expect(frame(app)).not.toContain(MENU_HINT);
    expect(frame(app)).toContain(id?.slice(0, 12));
    app.stdin.write(ESC);
    await vi.waitFor(() => expect(frame(app)).not.toMatch(detailFocused('sessions')), WAIT);
    expect(frame(app)).toMatch(sidebarFocused('sessions'));
  });

  it('the action bar shows Open … [q]uit at 80 columns', async () => {
    const s = await idleSession();
    const { app } = await mount({ columns: 80, rows: 24 });
    model.select('sessions', s.id);
    await vi.waitFor(() => expect(footer(app)).toMatch(/^⏎ menu {2}\[o Open\] {2}\[s Send a message\].*\[\^K more\] {2}\[q\]uit$/), WAIT);
    expect([...footer(app)].length).toBeLessThanOrEqual(80);
  });

  it('a focused session that vanishes from the board leaves the detail a placeholder, and Tab still moves on', async () => {
    const s = await idleSession();
    const { app } = await mount();
    model.select('sessions', s.id);
    await until(app, '[o Open]');
    app.stdin.write('\r');
    await until(app, MENU_HINT);
    app.stdin.write('\r'); // Open
    await until(app, detailFocused('sessions'));
    // Completing hides the session (completed rows are hidden by default): the detail shows the placeholder.
    expect((await h.runCli(['session', 'complete', s.id])).code).toBe(0);
    await until(app, 'nothing selected');
    expect(frame(app)).toMatch(detailFocused('sessions'));
    // The placeholder owns no keys, so Tab leaves the detail for the header instead of being swallowed.
    app.stdin.write('\t');
    await until(app, '›[Sessions]');
    expect(footer(app)).toMatch(/^←→ tabs {2}⏎ list/);
  });

  it('completed sessions are hidden by default; h shows them', async () => {
    const a = await idleSession();
    const b = await idleSession();
    expect((await h.runCli(['session', 'complete', a.id])).code).toBe(0);
    const { app } = await mount();
    await until(app, '○ librarian');
    expect(frame(app)).not.toContain('✓ librarian');
    expect(model.getSnapshot().sessions.map((s) => s.id)).toEqual([b.id]);
    app.stdin.write('h');
    await until(app, '✓ librarian');
    expect(model.getSnapshot().sessions.map((s) => s.id)).toEqual([b.id, a.id]);
    app.stdin.write('h');
    await vi.waitFor(() => expect(frame(app)).not.toContain('✓ librarian'), WAIT);
  });

  it('too small: 70x20 shows the size message and recovers when rerendered larger', async () => {
    await idleSession();
    const { app, el } = await mount({ columns: 70, rows: 20 });
    expect(frame(app).trim()).toBe('ando ui needs at least 80×24 (now 70×20)');
    app.rerender(el(100, 30));
    await until(app, 'Sessions');
    expect(frame(app)).not.toContain('needs at least');
  });

  it('t toggles the ticker between 3 and 10 rows', async () => {
    for (let i = 0; i < 4; i++) await idleSession(); // 3 notable events each
    const { app } = await mount();
    const count = (): number => frame(app).split('\n').filter((l) => /^\d\d:\d\d:\d\d /.test(l)).length;
    expect(count()).toBe(3);
    app.stdin.write('t');
    await vi.waitFor(() => expect(count()).toBe(10), WAIT);
    app.stdin.write('t');
    await vi.waitFor(() => expect(count()).toBe(3), WAIT);
  });

  it('a disconnected footer outranks the bar; messages are toasts', async () => {
    await idleSession();
    const { app } = await mount();
    expect(footer(app)).toContain('[q]uit');
    model.setMessage({ kind: 'err', text: 'E_BUSY: session is busy' });
    await until(app, '✕ E_BUSY: session is busy');
    expect(footer(app)).toContain('[q]uit');
    expect(footer(app)).not.toContain('E_BUSY');
    await h.close();
    // The footer names the connection state only; the card above carries the reason and the buttons.
    await vi.waitFor(() => expect(footer(app)).toMatch(/^(reconnecting… attempt \d|disconnected)\s*$/), WAIT);
    expect(footer(app)).not.toContain('r reconnect');
    expect(footer(app)).not.toContain('E_BUSY');
  });

  it('q calls onExit once; the model releases the lease', async () => {
    const s = await idleSession();
    const onExit = vi.fn();
    const { app } = await mount({ onExit });
    model.select('sessions', s.id);
    await model.send('fake: delta x');
    expect((await show(s.id)).controller).not.toBeNull();
    app.stdin.write('q');
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), WAIT);
    await model.stop();
    expect((await show(s.id)).controller).toBeNull();
  });

  it('Ctrl-C calls onExit once', async () => {
    await idleSession();
    const onExit = vi.fn();
    const { app } = await mount({ onExit });
    app.stdin.write('\u0003');
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), WAIT);
    await new Promise((r) => setTimeout(r, 50));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('below 80x24 only q and Ctrl-C act: d then Enter cannot delete an invisible session', async () => {
    const s = await idleSession();
    const onExit = vi.fn();
    const { app } = await mount({ columns: 70, rows: 20, onExit });
    expect(frame(app)).toContain('ando ui needs at least 80×24');
    app.stdin.write('d');
    await new Promise((r) => setTimeout(r, 50));
    app.stdin.write('\r');
    await new Promise((r) => setTimeout(r, 200));
    expect((await show(s.id)).session.id).toBe(s.id);
    expect(onExit).not.toHaveBeenCalled();
    app.stdin.write('q');
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), WAIT);
  });
});
