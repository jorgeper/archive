import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AndoEvent, SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { detailFocused, sidebarFocused } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const ESC = '\u001b';
const UP = '\u001b[A';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');
type Frames = { lastFrame: () => string | undefined };
const frame = (app: Frames): string => plain(app.lastFrame());
const until = (app: Frames, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);
const footer = (app: Frames): string => frame(app).trimEnd().split('\n').at(-1) ?? '';
const untilFooter = (app: Frames, text: string) => vi.waitFor(() => expect(footer(app)).toContain(text), WAIT);
const gone = (app: Frames, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).not.toContain(text) : expect(frame(app)).not.toMatch(text)), WAIT);

describe('the : command line', () => {
  let h: Harness;
  let model: TuiModel;
  let unmount: (() => void) | undefined;
  let wsCount = 0;
  const calls: string[] = [];

  const json = async <T,>(argv: string[]): Promise<T> => {
    const r = await h.runCli([...argv, '--json']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    return JSON.parse(r.stdout) as T;
  };
  const newSession = async (): Promise<SessionRecord> => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return json<SessionRecord>(['session', 'create', '--agent', 'librarian', '--task', 'file my notes', '--workspace', ws]);
  };
  const mount = async (onExit: () => void = () => {}) => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={false} columns={100} rows={30} onExit={onExit} env={{}} suspend={async (fn) => fn()} />);
    unmount = app.unmount;
    return app;
  };
  const type = async (app: { stdin: { write: (s: string) => void } }, text: string) => {
    for (const ch of text) {
      app.stdin.write(ch);
      await new Promise((r) => setTimeout(r, 2));
    }
  };
  const openLine = async (app: Frames & { stdin: { write: (s: string) => void } }) => {
    app.stdin.write(':');
    await untilFooter(app, 'ando');
  };
  const runLine = async (app: { stdin: { write: (s: string) => void } }, line: string) => {
    await type(app, line);
    app.stdin.write('\r');
  };

  beforeEach(async () => {
    calls.length = 0;
    const orig = Client.prototype.call;
    vi.spyOn(Client.prototype, 'call').mockImplementation(function (this: Client, method: string, params?: unknown) {
      calls.push(method);
      return orig.call(this, method, params as never);
    } as never);
    h = await startHarness();
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(0);
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN])).code).toBe(0);
  });
  afterEach(async () => {
    unmount?.();
    unmount = undefined;
    await model?.stop();
    await h.close();
    vi.restoreAllMocks();
  });

  it(': opens the line with the dim ando prefix; Enter runs, the drawer shows the output and a toast the status; Esc closes', async () => {
    await newSession();
    const app = await mount();
    await until(app, `librarian`);
    await openLine(app);
    expect(footer(app)).not.toContain('[q]uit');
    await runLine(app, 'agent list');
    await until(app, '✓ exit 0');
    const f = frame(app);
    expect(f).toContain('librarian');
    expect(f.split('\n').filter((l) => /^\d\d:\d\d:\d\d /.test(l))).toHaveLength(0);
    // The line is closed after Enter: normal keys work while the drawer is open.
    app.stdin.write('2');
    await until(app, sidebarFocused('agents'));
    app.stdin.write(ESC);
    await vi.waitFor(() => expect(frame(app).split('\n').filter((l) => /^\d\d:\d\d:\d\d /.test(l)).length).toBeGreaterThan(0), WAIT);
  });

  it('PgUp/PgDn scroll a long drawer', async () => {
    const app = await mount();
    await openLine(app);
    await runLine(app, 'agent --help');
    await until(app, '✓ exit 0');
    const drawer = (): string[] => frame(app).trimEnd().split('\n').slice(-11, -1);
    const first = drawer();
    app.stdin.write('\u001b[6~');
    await vi.waitFor(() => expect(drawer()).not.toEqual(first), WAIT);
    app.stdin.write('\u001b[5~');
    await vi.waitFor(() => expect(drawer()).toEqual(first), WAIT);
  });

  it('errors show the code in a toast', async () => {
    const app = await mount();
    await openLine(app);
    await runLine(app, 'agent show nope');
    await until(app, '✕ error[E_NOT_FOUND]');
    expect(frame(app)).toMatch(/E_NOT_FOUND.*nope|nope.*E_NOT_FOUND/s);
  });

  it('refused commands never run', async () => {
    const s = await newSession();
    const app = await mount();
    await openLine(app);
    await runLine(app, `session attach ${s.id}`);
    await until(app, 'needs the terminal');
    expect(frame(app)).not.toContain('exit ');
    expect(calls).not.toContain('control.acquire');
    expect(model.getSnapshot().lease).toBeNull();
  });

  it('history recalls with ↑', async () => {
    const app = await mount();
    await openLine(app);
    await runLine(app, 'agent list');
    await until(app, '✓ exit 0');
    await openLine(app);
    app.stdin.write(UP);
    await untilFooter(app, 'ando agent list');
    app.stdin.write(ESC);
    await vi.waitFor(() => expect(footer(app)).not.toContain('ando agent list'), WAIT);
  });

  it('a mutating command reloads lists', async () => {
    const app = await mount();
    app.stdin.write('2');
    await until(app, sidebarFocused('agents'));
    await openLine(app);
    await runLine(app, 'agent clone librarian zeta');
    await until(app, '✓ exit 0');
    await until(app, /zeta {2}claude-sonnet/);
  });

  it(':session send shares the TUI lease', async () => {
    const s = await newSession();
    const app = await mount();
    model.select('sessions', s.id);
    await vi.waitFor(() => expect(model.getSnapshot().focused?.show?.session.id).toBe(s.id), WAIT);
    await model.send('fake: delta hi');
    expect(model.getSnapshot().lease).not.toBeNull();
    await openLine(app);
    await runLine(app, `session send ${s.id} "fake: delta again"`);
    await until(app, '✓ exit 0');
    const out = await h.runCli(['session', 'events', s.id, '--json']);
    const events = out.stdout.trim().split('\n').map((l) => JSON.parse(l) as AndoEvent);
    expect(events.filter((e) => e.type === 'turn.started')).toHaveLength(2);
  });

  it(': is not taken while the session composer has focus', async () => {
    const s = await newSession();
    const app = await mount();
    model.select('sessions', s.id);
    await vi.waitFor(() => expect(model.getSnapshot().focused?.sessionId).toBe(s.id), WAIT);
    app.stdin.write('\t');
    await until(app, detailFocused('sessions'));
    app.stdin.write(':');
    await new Promise((r) => setTimeout(r, 100));
    expect(footer(app)).not.toMatch(/^ando\b/);
  });

  it('keys typed in the line never reach the app', async () => {
    const onExit = vi.fn();
    const app = await mount(onExit);
    await openLine(app);
    await type(app, 'q2[');
    await untilFooter(app, 'ando q2[');
    expect(onExit).not.toHaveBeenCalled();
    expect(model.getSnapshot().tab).toBe('sessions');
    expect(frame(app)).toMatch(sidebarFocused('sessions'));
  });

  it('a successful : command reloads the selected detail: memory write shows the new key on the Agents tab', async () => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const agent = model.getSnapshot().agents[0]!;
    model.setTab('agents');
    model.select('agents', agent.id);
    await vi.waitFor(() => expect(model.getSnapshot().memory?.agentId).toBe(agent.id), WAIT);
    expect(model.getSnapshot().memory?.entries.map((e) => e.key)).not.toContain('notes');
    const file = path.join(h.home.root, 'note.txt');
    writeFileSync(file, 'remember this\n');
    const res = await model.runCommand(`memory write --agent librarian --file ${file} notes`);
    expect(res.code).toBe(0);
    expect(model.getSnapshot().memory?.entries.map((e) => e.key)).toContain('notes');
    expect(model.getSnapshot().selected.agents).toBe(agent.id);
  });

  it('a successful : command reloads the selected detail: skill add --replace changes the sha on the Skills tab', async () => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    model.setTab('skills');
    model.select('skills', 'note-taking');
    await vi.waitFor(() => expect(model.getSnapshot().detail.skill?.name).toBe('note-taking'), WAIT);
    const before = model.getSnapshot().detail.skill?.sha256;
    const copy = path.join(h.home.root, 'note-taking-v2');
    cpSync(NOTE_TAKING, copy, { recursive: true });
    writeFileSync(path.join(copy, 'EXTRA.md'), 'one more file\n');
    const res = await model.runCommand(`skill add note-taking --path ${copy} --replace`);
    expect(res.code).toBe(0);
    expect(model.getSnapshot().detail.skill?.sha256).not.toBe(before);
  });

  it('a skill change push for the selected skill reloads its detail', async () => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    model.setTab('skills');
    model.select('skills', 'note-taking');
    await vi.waitFor(() => expect(model.getSnapshot().detail.skill?.name).toBe('note-taking'), WAIT);
    const before = model.getSnapshot().detail.skill?.sha256;
    const copy = path.join(h.home.root, 'note-taking-v3');
    cpSync(NOTE_TAKING, copy, { recursive: true });
    writeFileSync(path.join(copy, 'EXTRA.md'), 'another file\n');
    // Changed from outside the ui: only the change push can tell it.
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', copy, '--replace'])).code).toBe(0);
    await vi.waitFor(() => expect(model.getSnapshot().detail.skill?.sha256).not.toBe(before), WAIT);
  });

  it('while a : command runs the action bar shows running: <line> until the result arrives', async () => {
    const app = await mount();
    const original = TuiModel.prototype.runCommand;
    vi.spyOn(TuiModel.prototype, 'runCommand').mockImplementation(async function (this: TuiModel, line: string) {
      await new Promise((r) => setTimeout(r, 300));
      return original.call(this, line);
    });
    await openLine(app);
    await runLine(app, 'agent list');
    await untilFooter(app, 'running: agent list');
    await until(app, '✓ exit 0');
    await vi.waitFor(() => expect(footer(app)).not.toContain('running:'), WAIT);
    expect(footer(app)).toContain('[q]uit');
  });
});
