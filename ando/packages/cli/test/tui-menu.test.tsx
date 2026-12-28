import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionListItem, SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionShow } from '../src/commands/session.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TOAST_MS } from '../src/ui/tui/Toasts.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { DETAIL_COLUMN, detailFocused, highlight, MENU_HINT, menuLabels, sidebarFocused } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const ESC = '\u001b';
const RIGHT = '\u001b[C';
const LEFT = '\u001b[D';
const UP = '\u001b[A';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
type Screen = { lastFrame: () => string | undefined; stdin: { write: (s: string) => void } };
const frame = (app: Screen): string => (app.lastFrame() ?? '').replace(ANSI, '');
const footer = (app: Screen): string => frame(app).trimEnd().split('\n').at(-1) ?? '';
const until = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);
const gone = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).not.toContain(text) : expect(frame(app)).not.toMatch(text)), WAIT);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the action menu, the action bar and toasts', () => {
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
  const state = async (id: string) => (await json<SessionShow>(['session', 'show', id])).session;
  const untilState = (id: string, s: string | string[]) =>
    vi.waitFor(async () => expect([s].flat()).toContain((await state(id)).execution_state), WAIT);
  const newSession = async (): Promise<SessionRecord> => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return json<SessionRecord>(['session', 'create', '--agent', 'librarian', '--task', 'file my notes', '--workspace', ws]);
  };
  const idleSession = async (): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: delta a | delta b']);
    await untilState(s.id, 'idle');
    return s;
  };
  const runningSession = async (): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: delta a | wait_ms 20000']);
    await untilState(s.id, 'running');
    return s;
  };
  const mountSelected = async (id: string, onExit: () => void = () => {}) => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={false} columns={100} rows={30} onExit={onExit} env={{}} />);
    unmount = app.unmount;
    model.select('sessions', id);
    await vi.waitFor(() => expect(model.getSnapshot().focused?.show?.session.id).toBe(id), WAIT);
    return app;
  };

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

  it('Enter on a session row opens the menu with Open first and the inventory in order; Esc closes', async () => {
    const s = await idleSession();
    const app = await mountSelected(s.id);
    app.stdin.write('\r');
    await until(app, MENU_HINT);
    expect(menuLabels(frame(app)).slice(0, 4)).toEqual(['Open', 'Send a message', 'Interrupt turn', 'Stop session']);
    // Without colour the danger rows carry `!` (§5b), the others do not.
    expect(frame(app)).toMatch(/│[› ] Stop session ! +x│/);
    expect(frame(app)).toMatch(/│[› ] Delete session ! +d│/);
    expect(frame(app)).not.toMatch(/(Open|Send a message|Interrupt turn|Resume) !/);
    app.stdin.write(ESC);
    await gone(app, MENU_HINT);
    expect(menuLabels(frame(app))).toEqual([]);
    expect(frame(app)).toMatch(sidebarFocused('sessions'));
  });

  it('↓ then Enter runs the highlighted action', async () => {
    const s = await runningSession();
    const app = await mountSelected(s.id);
    await highlight(app, 'Interrupt turn');
    app.stdin.write('\r');
    await untilState(s.id, ['idle', 'interrupted']);
    await until(app, /✓ interrupted/);
    expect(frame(app)).not.toContain(MENU_HINT);
  });

  it('a danger action confirms inside the menu; Esc keeps the session, Enter stops it', async () => {
    const s = await runningSession();
    const app = await mountSelected(s.id);
    await highlight(app, 'Stop session');
    app.stdin.write('\r');
    await until(app, "Stop librarian's session?");
    expect(frame(app).split('\n').find((l) => l.includes("Stop librarian's session?"))).toMatch(/│.*Stop librarian's session\?.*│/);
    app.stdin.write(ESC);
    await gone(app, "Stop librarian's session?");
    await sleep(100);
    expect((await state(s.id)).execution_state).toBe('running');
    await highlight(app, 'Stop session');
    app.stdin.write('\r');
    await until(app, "Stop librarian's session?");
    app.stdin.write('\r');
    await untilState(s.id, 'stopped');
  });

  it('two Enters in one stdin read run a confirmed danger action, or a menu row, once', { timeout: 20_000 }, async () => {
    // Ink hands one read's keys to the handlers back to back, before any render; it splits `\r\r` only at an escape
    // sequence, so an arrow key sits between the two Enters.
    const twice = `\r${UP}\r`;
    const s = await runningSession();
    const app = await mountSelected(s.id);
    const stop = vi.spyOn(model, 'stopSession');
    await highlight(app, 'Stop session');
    app.stdin.write('\r');
    await until(app, "Stop librarian's session?");
    app.stdin.write(twice);
    await untilState(s.id, 'stopped');
    await sleep(200);
    expect(stop).toHaveBeenCalledTimes(1);
    // A plain menu row: the second Enter does not run it again from the closed menu.
    if (frame(app).includes(MENU_HINT)) {
      app.stdin.write(ESC);
      await gone(app, MENU_HINT);
    }
    const resume = vi.spyOn(model, 'resume');
    await highlight(app, 'Resume');
    app.stdin.write(twice);
    await vi.waitFor(() => expect(resume).toHaveBeenCalled(), WAIT);
    await sleep(200);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('disabled rows show their reason and do not run', async () => {
    const s = await idleSession();
    const app = await mountSelected(s.id);
    await highlight(app, 'Interrupt turn');
    expect(frame(app)).toContain('no turn is running');
    app.stdin.write('\r');
    await sleep(200);
    expect((await state(s.id)).execution_state).toBe('idle');
    expect(frame(app)).toContain(MENU_HINT);
  });

  it('Review Focus 2: the menu closes when its row disappears', async () => {
    const a = await idleSession();
    const b = await idleSession();
    const app = await mountSelected(a.id);
    await highlight(app, 'Complete task');
    expect((await h.runCli(['session', 'delete', a.id, '--yes'])).code).toBe(0);
    await vi.waitFor(() => expect(model.getSnapshot().sessions.map((x) => x.id)).toEqual([b.id]), WAIT);
    await gone(app, MENU_HINT);
    app.stdin.write('\r');
    await sleep(300);
    const after = await state(b.id);
    expect(after.task_status).toBe('open');
    expect(after.execution_state).toBe('idle');
  });

  it('the context bar says what Enter does, lists the ranked actions and q quit; Tab cycles header → list → detail', async () => {
    const s = await runningSession();
    const app = await mountSelected(s.id);
    // §11.2: the bar leads with `Enter menu` on a selected row. Without colour a destructive button is marked `!`.
    expect(footer(app)).toMatch(/^⏎ menu {2}\[o Open\] {2}\[s Send a message\] {2}\[i Interrupt turn\] {2}\[x Stop session !\].*\[q\]uit/);
    expect(footer(app)).not.toMatch(/(Open|Send a message|Interrupt turn) !\]/);
    expect(footer(app)).not.toContain('›');
    app.stdin.write('\t');
    await until(app, detailFocused('sessions'));
    app.stdin.write('\t');
    // The header is the third stop: its active tab carries the marker and the bar explains ←/→.
    await until(app, '›[Sessions]');
    await vi.waitFor(() => expect(footer(app)).toMatch(/^←→ tabs {2}⏎ list/), WAIT);
    app.stdin.write(RIGHT);
    await until(app, '›[Agents]');
    app.stdin.write(LEFT);
    await until(app, '›[Sessions]');
    app.stdin.write('\r');
    await until(app, sidebarFocused('sessions'));
    // Letters stay accelerators from the list: i interrupts.
    app.stdin.write('i');
    await untilState(s.id, ['idle', 'interrupted']);
  });

  it('Review Focus 1: letters typed in the composer never fire accelerators', async () => {
    const s = await runningSession();
    const onExit = vi.fn();
    const app = await mountSelected(s.id, onExit);
    app.stdin.write('\t');
    await until(app, detailFocused('sessions'));
    for (const c of 'xdq') {
      app.stdin.write(c);
      await sleep(20);
    }
    await until(app, '› xdq');
    await sleep(200);
    expect((await state(s.id)).execution_state).toBe('running');
    expect((await json<SessionListItem[]>(['session', 'list'])).map((x) => x.id)).toEqual([s.id]);
    expect(frame(app)).not.toContain('Delete session');
    expect(onExit).not.toHaveBeenCalled();
  });

  it('accelerators work from the sidebar: i interrupts', async () => {
    const s = await runningSession();
    const app = await mountSelected(s.id);
    app.stdin.write('i');
    await untilState(s.id, ['idle', 'interrupted']);
  });

  it('toasts replace footer messages: an error toast persists until Esc', { timeout: 20_000 }, async () => {
    const s = await runningSession();
    const app = await mountSelected(s.id);
    app.stdin.write('d');
    await until(app, /Delete session ses_\w+\?/);
    app.stdin.write('\r');
    await until(app, 'E_BUSY');
    const lines = frame(app).split('\n');
    const row = lines.findIndex((l) => l.includes('E_BUSY'));
    expect(row).toBe(1);
    expect(lines[row]?.indexOf('✕')).toBeGreaterThan(DETAIL_COLUMN);
    expect(footer(app)).not.toContain('E_BUSY');
    await sleep(TOAST_MS + 1000);
    expect(frame(app)).toContain('E_BUSY');
    app.stdin.write(ESC);
    await gone(app, 'E_BUSY');
    expect((await json<SessionListItem[]>(['session', 'list'])).length).toBe(1);
  });
});
