import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unlockTree } from '@ando/core';
import type { InputRequest, SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import type { SessionShow } from '../src/commands/session.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { DETAIL_COLUMN, detailFocused, sidebarFocused } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const ESC = '\u001b';
const BACKSPACE = '\u007f';
const PGDN = '\u001b[6~';
const END = '\u001b[F';
const PGUP = '\u001b[5~';
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');

describe('SessionView', () => {
  let h: Harness;
  let model: TuiModel;
  let wsCount = 0;
  let unmount: (() => void) | undefined;
  const others: Client[] = [];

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
  type Screen = { lastFrame: () => string | undefined; stdin: { write: (s: string) => void } };
  const frame = (app: Screen): string => plain(app.lastFrame());
  const until = (app: Screen, text: string | RegExp) =>
    vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);
  const gone = (app: Screen, text: string | RegExp) =>
    vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).not.toContain(text) : expect(frame(app)).not.toMatch(text)), WAIT);
  /** Mounts the app at 100x30 with `s` selected and the detail pane focused. */
  const open = async (s: SessionRecord, cleanup = true) => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    model.select('sessions', s.id);
    const app = render(<TuiApp model={model} color={false} columns={100} rows={30} onExit={() => {}} env={{}} />);
    if (cleanup) unmount = app.unmount;
    await vi.waitFor(() => expect(model.getSnapshot().focused?.show?.session.id).toBe(s.id), WAIT);
    app.stdin.write('\t');
    await until(app, detailFocused('sessions'));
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
    await Promise.all(others.splice(0).map((c) => c.close()));
    await h.close();
  });

  it('header row shows id, agent, state with spinner, model, cost and pending', async () => {
    const s = await waitingSession();
    const app = await open(s);
    await until(app, /ses_\w+ · librarian · .*waiting_for_input/);
    // The header may wrap between the words; read the detail column alone (the board's second lines sit beside it).
    const detail = frame(app)
      .split('\n')
      .map((l) => l.slice(DETAIL_COLUMN))
      .join('\n');
    expect(detail).toMatch(/1\s+pending/);
    expect(detail).toMatch(/claude-\S+ ·\s+\$\d/);
  });

  it('log shows the replayed events', async () => {
    const s = await waitingSession();
    const app = await open(s);
    await until(app, '▶ turn started');
    expect(frame(app)).toMatch(/permission/);
    expect(frame(app)).toContain('Bash');
  });

  it('permission card answers by key and the log shows the resolution', async () => {
    const s = await waitingSession();
    const app = await open(s);
    await until(app, '[a]llow');
    const request = (await show(s.id)).pending_inputs[0] as InputRequest;
    app.stdin.write('d');
    await vi.waitFor(async () => expect((await json<InputRequest>(['input', 'show', request.id])).status).toBe('resolved'), WAIT);
    await gone(app, '[a]llow');
    await until(app, /input .* resolved/);
  });

  it('composer sends and the reply streams in', async () => {
    const s = await idleSession();
    const app = await open(s);
    app.stdin.write('hello');
    await until(app, '› hello');
    app.stdin.write('\r');
    // The reply sits at the detail's left edge; the echoed prompt is indented.
    await vi.waitFor(() => expect(frame(app)).toMatch(new RegExp(`^ {${DETAIL_COLUMN}}hello *$`, 'm')), WAIT);
    expect((await show(s.id)).controller?.client).toMatch(/^ui#/);
  });

  it('busy hint while a turn runs; /interrupt works', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: wait_ms 3000']);
    await untilState(s.id, 'running');
    const app = await open(s);
    app.stdin.write('x');
    await until(app, '› x');
    app.stdin.write('\r');
    await until(app, 'busy; /interrupt to cancel');
    app.stdin.write(BACKSPACE);
    await gone(app, '› x');
    app.stdin.write('/interrupt');
    await until(app, '› /interrupt');
    app.stdin.write('\r');
    await untilState(s.id, 'interrupted');
    await gone(app, 'busy; /interrupt to cancel');
  });

  it('read-only when another client holds the lease', async () => {
    const s = await idleSession();
    const c = await Client.connect(h.home, { autostart: false, clientName: 'test' });
    others.push(c);
    await c.call('control.acquire', { session: s.id });
    const app = await open(s);
    await until(app, /controlled by test#/);
    expect(frame(app)).toContain('read-only');
  });

  it('I toggles the info view with snapshot, runtime, drift and turns', async () => {
    const s = await idleSession();
    const app = await open(s);
    app.stdin.write(ESC);
    await gone(app, detailFocused('sessions'));
    app.stdin.write('I'); // from the sidebar: opens the info view and moves to the detail
    await until(app, 'session librarian');
    expect(frame(app)).toMatch(detailFocused('sessions'));
    app.stdin.write(PGDN);
    await until(app, 'configured (snapshot)');
    app.stdin.write(END);
    await until(app, /STATUS/);
    const f = frame(app);
    expect(f).toContain('runtime');
    expect(f).toMatch(/model\s+fake/);
    expect(f).toContain('turns');
    expect(f.match(/\bsuccess +\d\d:\d\d:\d\d/g)).toHaveLength(1);
    const copy = path.join(h.home.sessions, s.id, 'skills', 'note-taking');
    unlockTree(copy);
    writeFileSync(path.join(copy, 'data.json'), '{}');
    app.stdin.write('I');
    await gone(app, 'configured (snapshot)');
    app.stdin.write(ESC);
    await gone(app, detailFocused('sessions'));
    await json(['session', 'send', s.id, 'fake: delta c']); // a turn reloads the focused `session.show`
    await vi.waitFor(async () => expect((await show(s.id)).skill_drift).toHaveLength(1), WAIT);
    await until(app, 'turn started');
    app.stdin.write('I');
    await until(app, 'session librarian');
    app.stdin.write(PGDN);
    await until(app, '(modified)');
    app.stdin.write('I');
    await gone(app, '(modified)');
    await until(app, '▶ turn started');
  });

  it('/help shows a toast and /detach hands the keyboard back', async () => {
    const s = await idleSession();
    const app = await open(s);
    app.stdin.write('/help');
    await until(app, '› /help');
    app.stdin.write('\r');
    await until(app, '/interrupt cancel turn');
    app.stdin.write('/detach');
    await until(app, '› /detach');
    app.stdin.write('\r');
    await gone(app, detailFocused('sessions'));
  });

  it('Esc returns to the sidebar; Tab swaps card and composer when a card is showing', async () => {
    const s = await waitingSession();
    const app = await open(s);
    await until(app, '[a]llow');
    app.stdin.write('x'); // the card has the keyboard: not typed into the composer
    await new Promise((r) => setTimeout(r, 60));
    expect(frame(app)).not.toContain('› x');
    app.stdin.write('\t');
    await until(app, '(Tab to answer)');
    app.stdin.write('x');
    await until(app, '› x');
    expect(frame(app)).toContain('[a]llow');
    app.stdin.write(BACKSPACE);
    await gone(app, '› x');
    app.stdin.write('\t');
    await gone(app, '(Tab to answer)');
    expect((await show(s.id)).pending_inputs).toHaveLength(1);
    app.stdin.write(ESC);
    await gone(app, detailFocused('sessions'));
    expect(frame(app)).toMatch(sidebarFocused('sessions'));
  });

  it('Answer lands on the card and Send on the composer, whichever had focus before', { timeout: 20_000 }, async () => {
    const s = await waitingSession();
    const app = await open(s);
    await until(app, '[a]llow');
    // Tab to the composer, then back to the sidebar.
    app.stdin.write('\t');
    await until(app, '(Tab to answer)');
    app.stdin.write(ESC);
    await until(app, sidebarFocused('sessions'));
    app.stdin.write('a');
    await until(app, detailFocused('sessions'));
    await gone(app, '(Tab to answer)');
    // The card has the keyboard: a letter is not typed into the composer.
    app.stdin.write('x');
    await new Promise((r) => setTimeout(r, 60));
    expect(frame(app)).not.toContain('› x');
    app.stdin.write(ESC);
    await until(app, sidebarFocused('sessions'));
    app.stdin.write('s');
    await until(app, detailFocused('sessions'));
    await until(app, '(Tab to answer)');
    expect((await show(s.id)).pending_inputs).toHaveLength(1);
  });

  it('PgUp scrolls the log, new events show "↓ n new" and End follows again', async () => {
    const s = await newSession();
    for (let i = 0; i < 6; i++) {
      await json(['session', 'send', s.id, `fake: delta turn-${i}`]);
      await untilState(s.id, 'idle');
    }
    const app = await open(s);
    await until(app, 'turn-5');
    expect(frame(app)).not.toContain('turn-0');
    app.stdin.write(PGUP);
    await gone(app, 'turn-5');
    await json(['session', 'send', s.id, 'fake: delta latest']);
    await until(app, /↓ \d+ new/);
    app.stdin.write(END);
    await until(app, 'latest');
    expect(frame(app)).not.toMatch(/↓ \d+ new/);
  });

  it('Esc cancels the card text sub-mode and then the view, one level at a time', async () => {
    const s = await waitingSession();
    const app = await open(s);
    await until(app, '[a]llow');
    app.stdin.write('m');
    await until(app, 'esc cancels');
    app.stdin.write(ESC);
    await gone(app, 'esc cancels');
    await until(app, '[a]llow');
    expect(frame(app)).toMatch(detailFocused('sessions'));
    app.stdin.write(ESC);
    await gone(app, detailFocused('sessions'));
    expect((await show(s.id)).pending_inputs).toHaveLength(1);
  });

  it('Esc at the stop confirm cancels it and keeps the view', async () => {
    const s = await idleSession();
    const app = await open(s);
    app.stdin.write('/stop');
    await until(app, '› /stop');
    app.stdin.write('\r');
    await until(app, 'stop the session? (y/N)');
    app.stdin.write(ESC);
    await gone(app, 'stop the session?');
    expect(frame(app)).toMatch(detailFocused('sessions'));
    expect((await show(s.id)).session.execution_state).toBe('idle');
  });

  it('while a turn runs I opens the info view from the composer', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: wait_ms 3000']);
    await untilState(s.id, 'running');
    const app = await open(s);
    app.stdin.write('I');
    await until(app, 'I back');
    await json(['session', 'interrupt', s.id]);
  });

  it('/stop asks y/N and stops the session on y', async () => {
    const s = await idleSession();
    const app = await open(s);
    app.stdin.write('/stop');
    await until(app, '› /stop');
    app.stdin.write('\r');
    await until(app, 'stop the session? (y/N)');
    app.stdin.write('n');
    await gone(app, 'stop the session?');
    await until(app, 'not stopped');
    expect((await show(s.id)).session.execution_state).toBe('idle');
    app.stdin.write('/stop');
    await until(app, '› /stop');
    app.stdin.write('\r');
    await until(app, 'stop the session? (y/N)');
    app.stdin.write('y');
    await untilState(s.id, 'stopped');
  });

  it('letters typed in the composer do not switch tabs or quit', async () => {
    const s = await idleSession();
    const onExit = vi.fn();
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    model.select('sessions', s.id);
    const app = render(<TuiApp model={model} color={false} columns={100} rows={30} onExit={onExit} env={{}} />);
    unmount = app.unmount;
    await vi.waitFor(() => expect(model.getSnapshot().focused?.show).not.toBeNull(), WAIT);
    app.stdin.write('\t');
    await until(app, detailFocused('sessions'));
    app.stdin.write('q2?h');
    await until(app, '› q2?h');
    for (let i = 0; i < 4; i++) {
      app.stdin.write(BACKSPACE);
      await new Promise((r) => setTimeout(r, 30));
    }
    await gone(app, '› q2?h');
    app.stdin.write('I'); // a lone key press, as typed
    await until(app, '› I');
    app.stdin.write(' think');
    await until(app, '› I think');
    expect(frame(app)).not.toContain('configured (snapshot)');
    expect(frame(app)).not.toContain('I back');
    expect(onExit).not.toHaveBeenCalled();
    expect(model.getSnapshot().tab).toBe('sessions');
  });
});
