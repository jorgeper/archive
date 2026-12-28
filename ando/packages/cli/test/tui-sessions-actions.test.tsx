import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionListItem } from '@ando/protocol';
import type { SessionShow } from '../src/commands/session.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { detailFocused, FORM_HINT, highlight, MENU_HINT, menuLabels, pick } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = {
  autostart: false,
  selectDebounceMs: 30,
  reloadDebounceMs: 20,
  pollMs: 60_000,
  reconnectDelaysMs: [20, 40, 80],
} as const;
const ESC = '\u001b';
const SHIFT_TAB = '\u001b[Z';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');

describe('Sessions tab actions', () => {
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

  const key = (app: { stdin: { write: (s: string) => void } }, k: string) => app.stdin.write(k);
  const state = async (id: string) => (await show(id)).session;
  const mountSelected = async (id: string) => {
    const m = await mount();
    model.select('sessions', id);
    await vi.waitFor(() => expect(model.getSnapshot().focused?.show?.session.id).toBe(id), WAIT);
    return m;
  };

  it('i interrupts; Stop asks and stops on Enter; Resume, Complete task and Reopen task run from the menu', async () => {
    const s = await waitingSession();
    const { app } = await mountSelected(s.id);
    key(app, 'i');
    await until(app, 'interrupted');
    await untilState(s.id, 'interrupted');
    await pick(app, 'Stop session');
    await until(app, "Stop librarian's session?");
    key(app, '\r');
    await until(app, 'stopped');
    await untilState(s.id, 'stopped');
    await pick(app, 'Resume');
    await until(app, 'resumed');
    await vi.waitFor(async () => expect((await state(s.id)).execution_state).not.toBe('stopped'), WAIT);
    await pick(app, 'Complete task');
    await until(app, 'task completed');
    await vi.waitFor(async () => expect((await state(s.id)).task_status).toBe('completed'), WAIT);
    // Completed sessions are hidden by default: show them, then reopen this one.
    await vi.waitFor(() => expect(model.getSnapshot().sessions.some((r) => r.id === s.id)).toBe(false), WAIT);
    key(app, 'h');
    await vi.waitFor(() => expect(model.getSnapshot().focused?.sessionId).toBe(s.id), WAIT);
    await pick(app, 'Reopen task');
    await until(app, 'task reopened');
    await vi.waitFor(async () => expect((await state(s.id)).task_status).not.toBe('completed'), WAIT);
  });

  it('Esc at the stop confirm keeps the session running', async () => {
    const s = await waitingSession();
    const { app } = await mountSelected(s.id);
    await pick(app, 'Stop session');
    await until(app, "Stop librarian's session?");
    key(app, ESC);
    await vi.waitFor(() => expect(frame(app)).not.toContain("Stop librarian's session?"), WAIT);
    expect((await state(s.id)).execution_state).toBe('waiting_for_input');
  });

  it('Delete session asks; Esc keeps the session; Enter deletes it', async () => {
    const keep = await idleSession();
    const gone = await idleSession();
    const { app } = await mountSelected(gone.id);
    await pick(app, 'Delete session');
    await until(app, /Delete session ses_\w+\?/);
    key(app, ESC);
    await vi.waitFor(() => expect(frame(app)).not.toMatch(/Delete session ses_\w+\?/), WAIT);
    expect((await json<SessionListItem[]>(['session', 'list'])).length).toBe(2);
    await pick(app, 'Delete session');
    await until(app, /Delete session ses_\w+\?/);
    key(app, '\r');
    await vi.waitFor(async () => expect((await json<SessionListItem[]>(['session', 'list'])).map((x) => x.id)).toEqual([keep.id]), WAIT);
    await vi.waitFor(() => expect(model.getSnapshot().sessions.map((x) => x.id)).toEqual([keep.id]), WAIT);
  });

  it("Delete session on a running session shows the supervisor's E_BUSY", async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: delta a | wait_ms 20000']);
    await untilState(s.id, 'running');
    const { app } = await mountSelected(s.id);
    await pick(app, 'Delete session');
    await until(app, /Delete session ses_\w+\?/);
    key(app, '\r');
    await until(app, 'E_BUSY');
    expect((await json<SessionListItem[]>(['session', 'list'])).length).toBe(1);
  });

  it('Copy session id shows the session id in a toast', async () => {
    const s = await idleSession();
    const { app } = await mountSelected(s.id);
    await pick(app, 'Copy session id');
    await until(app, `✓ session ${s.id}`);
  });

  it('n opens the form; Tab cycles fields; Enter on the last field creates and selects the session', async () => {
    await idleSession();
    await idleSession();
    const { app } = await mount();
    const ws = path.join(h.home.root, 'ws-form');
    mkdirSync(ws, { recursive: true });
    key(app, 'n');
    await until(app, FORM_HINT);
    expect(frame(app)).toContain('● librarian');
    key(app, 'j'); // typed into the task, not a list move
    key(app, 'o');
    await until(app, 'jo');
    key(app, '\u007f');
    key(app, '\u007f');
    for (const c of 'tidy inbox') key(app, c);
    await until(app, 'tidy inbox');
    key(app, '\t');
    await until(app, '› workspace');
    key(app, ws);
    await until(app, ws.slice(-12));
    key(app, SHIFT_TAB);
    await until(app, '› task');
    key(app, '\t');
    key(app, '\t');
    await until(app, '› model');
    key(app, '\r');
    await vi.waitFor(async () => expect((await json<SessionListItem[]>(['session', 'list'])).length).toBe(3), WAIT);
    await vi.waitFor(() => expect(model.getSnapshot().focused?.show?.session.task_objective).toBe('tidy inbox'), WAIT);
    await vi.waitFor(() => expect(frame(app)).not.toContain(FORM_HINT), WAIT);
    await until(app, detailFocused('sessions'));
    key(app, 'zz'); // the composer has the keyboard
    await until(app, '› zz');
    expect(model.getSnapshot().tab).toBe('sessions');
  });

  it('Ctrl-J inserts a newline in the task', async () => {
    await idleSession();
    const { app } = await mount();
    await pick(app, 'New session');
    await until(app, FORM_HINT);
    key(app, 'a');
    key(app, '\n');
    key(app, 'b');
    await vi.waitFor(() => expect(frame(app)).toMatch(/task +a *\n +b/), WAIT);
  });

  it('an empty task is refused inline without calling the supervisor', async () => {
    await idleSession();
    const { app } = await mount();
    await pick(app, 'New session');
    await until(app, FORM_HINT);
    key(app, '\r');
    await until(app, '› workspace');
    key(app, '\r');
    await until(app, '› model');
    key(app, '\r');
    await until(app, 'task is required');
    expect((await json<SessionListItem[]>(['session', 'list'])).length).toBe(1);
  });

  it('form validation errors stay inline; Esc cancels', async () => {
    await idleSession();
    const { app } = await mount();
    await pick(app, 'New session');
    await until(app, FORM_HINT);
    for (const c of 'x task') key(app, c);
    key(app, '\t');
    await until(app, '› workspace');
    key(app, '/definitely/missing');
    key(app, '\r');
    await until(app, '› model');
    key(app, '\r');
    await until(app, 'no such directory');
    expect(frame(app)).toContain('x task');
    expect(frame(app)).toContain('/definitely/missing');
    expect(frame(app)).toContain(FORM_HINT);
    key(app, 'z');
    await vi.waitFor(() => expect(frame(app)).not.toContain('no such directory'), WAIT);
    key(app, ESC);
    await vi.waitFor(() => expect(frame(app)).not.toContain(FORM_HINT), WAIT);
  });

  it('while a modal is open only Ctrl-C reaches the app', async () => {
    const onExit = vi.fn();
    await idleSession();
    const { app } = await mount({ onExit });
    key(app, 'n');
    await until(app, FORM_HINT);
    key(app, 'q');
    key(app, '2');
    await until(app, 'q2'); // both keys reached the form's task field, so Ink has processed them
    expect(onExit).not.toHaveBeenCalled();
    expect(model.getSnapshot().tab).toBe('sessions');
    expect(frame(app)).toContain(FORM_HINT);
    key(app, '\u0003');
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), WAIT);
  });

  it('the menu lists New session', async () => {
    // An empty Sessions tab: Enter on the sidebar still opens the menu, with only what applies without a row.
    const { app } = await mount();
    key(app, '\r');
    await until(app, MENU_HINT);
    expect(menuLabels(frame(app))).toEqual(['New session', 'New agent']);
    key(app, '\r');
    await until(app, FORM_HINT);
    await until(app, '› New session');
  });

  it('the menu lists the session actions', async () => {
    const s = await idleSession();
    const { app } = await mountSelected(s.id);
    key(app, '\r');
    await until(app, MENU_HINT);
    expect(menuLabels(frame(app))).toEqual([
      'Open',
      'Send a message',
      'Interrupt turn',
      'Stop session',
      'Resume',
      'Complete task',
      'Reopen task',
      'Show info',
      'Copy session id',
      'Delete session',
      'New session',
      'New agent',
    ]);
    // A highlighted disabled row says why.
    await highlight(app, 'Resume');
    expect(frame(app)).toContain('session is not stopped');
  });
});
