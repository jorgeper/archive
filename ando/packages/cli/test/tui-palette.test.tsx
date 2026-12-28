import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type GotoEntry, goTo, paletteEntries, resetPaletteHistory } from '../src/ui/tui/palette/entries.js';
import { scoreMatch } from '../src/ui/tui/palette/match.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { AGENT, AGENT_ID, context, SESSION_ID, sessionItem } from './helpers/tui-fixtures.js';
import { detailFocused, FORM_HINT, sidebarFocused } from './helpers/tui-frame.js';
import { ACCENT } from '../src/ui/tui/theme.js';
import { GRUVBOX } from '../src/ui/theme.js';

/** The truecolor SGR for `hex`, e.g. `38;2;R;G;Bm`. */
const fg = (hex: string): string => `38;2;${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(';')}m`;

// Force colour before Ink and chalk load, so the colour-on checks have a positive control (vitest's worker is not a
// TTY). Vitest isolates test files.
const previousForceColor = vi.hoisted(() => {
  const before = process.env.FORCE_COLOR;
  process.env.FORCE_COLOR = '3';
  return before;
});
// Restored after the file, as tui-ribbon does.
afterAll(() => {
  if (previousForceColor === undefined) delete process.env.FORCE_COLOR;
  else process.env.FORCE_COLOR = previousForceColor;
});

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const ESC = '\u001b';
const DOWN = '\u001b[B';
const CTRL_K = '\u000b';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
type Screen = { lastFrame: () => string | undefined; stdin: { write: (s: string) => void } };
const frame = (app: Screen): string => (app.lastFrame() ?? '').replace(ANSI, '');
const until = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);
const gone = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).not.toContain(text) : expect(frame(app)).not.toMatch(text)), WAIT);

/** A palette row under `color: false`: the marker (`›` on the highlighted row), the text, and the key at the right. */
type Row = { on: boolean; text: string; key: string };

/** The palette's query (after `⌕ `) and its rows, top to bottom; null while it is closed. */
function palette(f: string): { query: string; rows: Row[] } | null {
  const lines = f.split('\n');
  const at = lines.findIndex((l) => l.includes('│ ⌕ '));
  if (at < 1) return null;
  const left = (lines[at] as string).indexOf('│ ⌕ ');
  const top = lines[at - 1] as string;
  const right = top.indexOf('╮', left);
  const inner = (l: string): string => l.slice(left + 1, right);
  const query = inner(lines[at] as string).slice(3).trimEnd();
  const rows: Row[] = [];
  for (let i = at + 2; i < lines.length && !(lines[i] as string).slice(left).startsWith('╰'); i++) {
    const seg = inner(lines[i] as string);
    // The reason under a highlighted disabled row (indented past the label column).
    if (seg.startsWith('    ')) continue;
    rows.push({ on: seg.startsWith('›'), text: seg.slice(2, -4).trim(), key: seg.slice(-3, -1).trim() });
  }
  return { query, rows };
}
const rowsOf = (app: Screen): Row[] => palette(frame(app))?.rows ?? [];
const highlighted = (app: Screen): string | undefined => rowsOf(app).find((r) => r.on)?.text;

describe('scoreMatch', () => {
  it('is a case-insensitive subsequence score; word starts and consecutive runs score higher', () => {
    expect(scoreMatch('sto', 'Stop session')).toEqual(expect.any(Number));
    expect(scoreMatch('sto', 'Show info')).toBeNull();
    expect(scoreMatch('ss', 'Stop session')).toEqual(expect.any(Number));
    // `stop` is not a subsequence of "Toggle completed sessions" (no `t` after its only `s`s): compare it with a
    // text that does contain the letters, scattered, to check that a word start and a run beat them.
    expect(scoreMatch('stop', 'Toggle completed sessions')).toBeNull();
    expect(scoreMatch('stop', 'Stop session') as number).toBeGreaterThan(scoreMatch('stop', 'Sync with the cloud provider') as number);
    expect(scoreMatch('stop', 'Stop session') as number).toBeGreaterThan(scoreMatch('stop', 'Restore to pending') as number);
    expect(scoreMatch('', 'x')).toBe(0);
    expect(scoreMatch('zz', 'Stop')).toBeNull();
    expect(scoreMatch('STOP', 'stop session')).toEqual(expect.any(Number));
  });
});

describe('paletteEntries', () => {
  beforeEach(() => resetPaletteHistory());

  it('lists the live actions on the selection (minus tab switches and the palette), then Go to entries', () => {
    const { ctx } = context('sessions', { state: 'running' });
    const entries = paletteEntries(ctx, '', []);
    const actions = entries.flatMap((e) => (e.kind === 'action' ? [e.action.id] : []));
    expect(actions).toContain('sessions.stop');
    expect(actions).toContain('agents.new');
    expect(actions).toContain('ui.help');
    expect(actions.some((id) => id.startsWith('ui.tab.') || id === 'ui.palette')).toBe(false);
    // Actions of other tabs are not live here.
    expect(actions).not.toContain('agents.delete');
    expect(actions).not.toContain('skills.add');
    const stop = entries.find((e) => e.kind === 'action' && e.action.id === 'sessions.stop');
    expect(stop).toMatchObject({ target: `${AGENT} · file my notes`, disabled: null });
    // Actions that do not act on the selection carry no target.
    expect(entries.find((e) => e.kind === 'action' && e.action.id === 'sessions.new')).toMatchObject({ target: '' });
    const gotos = entries.filter((e) => e.kind === 'goto').map((e) => (e.kind === 'goto' ? e.label : ''));
    expect(gotos).toEqual([`Go to session · ${AGENT} · file my notes`, `Go to agent · ${AGENT}`]);
    expect(entries.some((e) => e.kind === 'cli')).toBe(false);
  });

  it('disabled actions carry their reason; history floats chosen actions to the top of an empty query', () => {
    const { ctx } = context('sessions', { state: 'idle' });
    expect(paletteEntries(ctx, '', []).find((e) => e.kind === 'action' && e.action.id === 'sessions.interrupt')).toMatchObject({
      disabled: 'no turn is running',
    });
    const first = (history: string[], query = ''): string | undefined => {
      const e = paletteEntries(ctx, query, history)[0];
      return e?.kind === 'action' ? e.action.id : e?.kind;
    };
    expect(first([])).toBe('sessions.open');
    expect(first(['sessions.copyId', 'ui.ticker'])).toBe('sessions.copyId');
    // History only orders an empty query; ids that do not apply here are skipped.
    expect(first(['skills.add', 'ui.ticker'])).toBe('ui.ticker');
    expect(first(['ui.ticker'], 'stop')).toBe('sessions.stop');
  });

  it('offers the CLI for : queries and for text that matches nothing; refused lines say why', () => {
    const { ctx } = context('sessions');
    expect(paletteEntries(ctx, ':agent list', [])).toEqual([{ kind: 'cli', line: 'agent list' }]);
    expect(paletteEntries(ctx, 'session list --json', [])).toEqual([{ kind: 'cli', line: 'session list --json' }]);
    expect(paletteEntries(ctx, ':ui', [])).toEqual([{ kind: 'refused', line: 'ui', reason: '`ui` is already running' }]);
    expect(paletteEntries(ctx, ':', [])).toEqual([]);
    // Disconnected: no runner and no Go to entries, only the server group (and ui).
    const off = context('sessions', { disconnected: true }).ctx;
    expect(paletteEntries(off, 'agent list', [])).toEqual([]);
    const offIds = paletteEntries(off, '', []).map((e) => (e.kind === 'action' ? e.action.id : e.kind));
    expect(offIds).toContain('server.reconnect');
    expect(offIds).not.toContain('goto');
    expect(offIds).not.toContain('sessions.stop');
  });

  it('a query starting with a CLI command always ends with the CLI row, even when Go to rows match it', () => {
    const base = context('sessions').ctx;
    const ctx = { ...base, snapshot: { ...base.snapshot, sessions: [sessionItem({ task_objective: 'write a test suite' })] } };
    const entries = paletteEntries(ctx, 'session list', []);
    expect(entries.some((e) => e.kind === 'goto' && e.label === `Go to session · ${AGENT} · write a test suite`)).toBe(true);
    expect(entries.at(-1)).toEqual({ kind: 'cli', line: 'session list' });
    expect(entries.filter((e) => e.kind === 'cli')).toHaveLength(1);
    const ui = paletteEntries(ctx, 'ui', []);
    expect(ui.length).toBeGreaterThan(1);
    expect(ui.at(-1)).toEqual({ kind: 'refused', line: 'ui', reason: '`ui` is already running' });
    // Not a command: no CLI row while something matches.
    expect(paletteEntries(ctx, 'stop', []).some((e) => e.kind === 'cli' || e.kind === 'refused')).toBe(false);
    // The help lists no CLI row, and nor does a disconnected palette.
    expect(paletteEntries(ctx, 'session list', [], 'accelerators').some((e) => e.kind === 'cli')).toBe(false);
    expect(paletteEntries(context('sessions', { disconnected: true }).ctx, 'session list', []).some((e) => e.kind === 'cli')).toBe(false);
  });

  it('Go to an item that is gone toasts and selects nothing', () => {
    const { ctx, model, ui } = context('agents');
    const gone: GotoEntry = { kind: 'goto', label: 'Go to session · librarian · old', target: '', tab: 'sessions', id: 'ses_deleted' };
    expect(goTo(gone, ctx)).toBe(false);
    expect(model.setTab).not.toHaveBeenCalled();
    expect(model.select).not.toHaveBeenCalled();
    expect(ui.toast).toHaveBeenCalledWith('err', 'that session is gone');
    const here: GotoEntry = { kind: 'goto', label: `Go to session · ${AGENT} · file my notes`, target: '', tab: 'sessions', id: SESSION_ID };
    expect(goTo(here, ctx)).toBe(true);
    expect(model.setTab).toHaveBeenCalledWith('sessions');
    expect(model.select).toHaveBeenCalledWith('sessions', SESSION_ID);
    expect(goTo({ ...here, tab: 'agents', id: AGENT_ID }, ctx)).toBe(true);
    expect(goTo({ ...here, tab: 'inbox', id: 'inp_gone' }, ctx)).toBe(false);
    expect(ui.toast).toHaveBeenLastCalledWith('err', 'that input is gone');
  });

  it('accelerators mode lists only actions with a key', () => {
    const { ctx } = context('sessions');
    const entries = paletteEntries(ctx, '', [], 'accelerators');
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) expect(e.kind === 'action' && e.action.accelerator !== undefined, JSON.stringify(e)).toBe(true);
    expect(paletteEntries(ctx, 'session list --json', [], 'accelerators')).toEqual([]);
  });
});

describe('the command palette', () => {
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
  const newSession = async (task = 'file my notes'): Promise<SessionRecord> => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return json<SessionRecord>(['session', 'create', '--agent', 'librarian', '--task', task, '--workspace', ws]);
  };
  const untilState = async (id: string, state: string): Promise<void> => {
    await vi.waitFor(async () => expect((await json<{ session: { execution_state: string } }>(['session', 'show', id])).session.execution_state).toBe(state), WAIT);
  };
  const waitingSession = async (): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, PERMISSION]);
    await untilState(s.id, 'waiting_for_input');
    return s;
  };
  const mount = async (color = false) => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={color} columns={100} rows={30} onExit={() => {}} env={{}} suspend={async (fn) => fn()} />);
    unmount = app.unmount;
    return app;
  };
  const mountSelected = async (id: string, color = false) => {
    const app = await mount(color);
    model.select('sessions', id);
    await vi.waitFor(() => expect(model.getSnapshot().focused?.show?.session.id).toBe(id), WAIT);
    return app;
  };
  const type = async (app: Screen, text: string) => {
    for (const ch of text) {
      app.stdin.write(ch);
      await new Promise((r) => setTimeout(r, 2));
    }
  };
  const open = async (app: Screen, key = CTRL_K) => {
    app.stdin.write(key);
    await vi.waitFor(() => expect(palette(frame(app))).not.toBeNull(), WAIT);
  };
  const query = async (app: Screen, text: string) => {
    await type(app, text);
    await vi.waitFor(() => expect(palette(frame(app))?.query).toBe(text), WAIT);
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
    vi.restoreAllMocks();
  });

  it('Ctrl-K opens the palette listing actions on the selection and Go to entries', { timeout: 20_000 }, async () => {
    const s = await newSession();
    const app = await mountSelected(s.id);
    await open(app);
    expect(palette(frame(app))?.query).toBe('');
    expect(rowsOf(app).find((r) => r.text.startsWith('Stop session'))?.text).toMatch(/^Stop session +librarian · file my notes$/);
    expect(rowsOf(app).length).toBeLessThanOrEqual(12);
    // Ctrl-K inside the palette types nothing (ink-text-input would insert its `k`).
    app.stdin.write(CTRL_K);
    await new Promise((r) => setTimeout(r, 50));
    expect(palette(frame(app))?.query).toBe('');
    await query(app, 'go to');
    await vi.waitFor(() => expect(rowsOf(app).some((r) => /^Go to agent · librarian\b/.test(r.text))).toBe(true), WAIT);
    app.stdin.write(ESC);
    await vi.waitFor(() => expect(palette(frame(app))).toBeNull(), WAIT);
    await until(app, sidebarFocused('sessions'));
  });

  it('Ctrl-K opens it from the composer without typing a k there; / stays text in the composer', { timeout: 20_000 }, async () => {
    const s = await newSession();
    const app = await mountSelected(s.id);
    app.stdin.write('o');
    await until(app, detailFocused('sessions'));
    await type(app, 'hello/');
    // The composer line ends in its clickable send glyph (` ⏎ `).
    await until(app, /› hello\/ +⏎ ?$/m);
    expect(palette(frame(app))).toBeNull();
    await open(app);
    app.stdin.write(ESC);
    await vi.waitFor(() => expect(palette(frame(app))).toBeNull(), WAIT);
    await new Promise((r) => setTimeout(r, 50));
    expect(frame(app)).toMatch(/› hello\/ +⏎ ?$/m);
    expect(frame(app)).not.toContain('hello/k');
  });

  it('/ opens it from the sidebar; typing filters; Enter runs', { timeout: 20_000 }, async () => {
    const s = await waitingSession();
    const app = await mountSelected(s.id);
    await open(app, '/');
    await query(app, 'inter');
    await vi.waitFor(() => expect(highlighted(app)).toMatch(/^Interrupt turn\b/), WAIT);
    app.stdin.write('\r');
    await vi.waitFor(() => expect(palette(frame(app))).toBeNull(), WAIT);
    await untilState(s.id, 'interrupted');
  });

  it('actions run through the menu path: danger asks first, form-backed ones open their form', { timeout: 20_000 }, async () => {
    const s = await waitingSession();
    const app = await mountSelected(s.id);
    await open(app);
    await query(app, 'stop sess');
    await vi.waitFor(() => expect(highlighted(app)).toMatch(/^Stop session\b/), WAIT);
    app.stdin.write('\r');
    await until(app, "Stop librarian's session?");
    expect(palette(frame(app))).toBeNull();
    app.stdin.write(ESC);
    await gone(app, "Stop librarian's session?");
    expect((await json<{ session: { execution_state: string } }>(['session', 'show', s.id])).session.execution_state).toBe('waiting_for_input');
    await open(app);
    await query(app, 'new session');
    await vi.waitFor(() => expect(highlighted(app)).toMatch(/^New session\b/), WAIT);
    app.stdin.write('\r');
    await until(app, FORM_HINT);
  });

  it('Go to selects the item on its tab', { timeout: 20_000 }, async () => {
    const a = await newSession('alpha notes');
    const b = await newSession('beta notes');
    const app = await mount();
    await vi.waitFor(() => expect(model.getSnapshot().sessions).toHaveLength(2), WAIT);
    const first = model.getSnapshot().selected.sessions;
    expect(first).not.toBeNull();
    const second = first === a.id ? b : a;
    app.stdin.write('2');
    await until(app, sidebarFocused('agents'));
    await open(app);
    await query(app, 'Go to session');
    await vi.waitFor(() => expect(highlighted(app)).toMatch(/^Go to session · librarian · /), WAIT);
    app.stdin.write(DOWN);
    await vi.waitFor(() => expect(highlighted(app)).toContain(second.task_objective), WAIT);
    app.stdin.write('\r');
    await vi.waitFor(() => expect(model.getSnapshot().tab).toBe('sessions'), WAIT);
    await vi.waitFor(() => expect(model.getSnapshot().selected.sessions).toBe(second.id), WAIT);
    await vi.waitFor(() => expect(palette(frame(app))).toBeNull(), WAIT);
  });

  it('unknown text offers Run CLI command and hands off to the : runner', { timeout: 20_000 }, async () => {
    await newSession('write a test suite');
    const app = await mount();
    await open(app);
    // Without `:`: the Go to row matches `session list` fuzzily, and the CLI row still comes last.
    await query(app, 'session list');
    await vi.waitFor(() => expect(rowsOf(app).at(-1)?.text).toBe('Run CLI command: session list'), WAIT);
    expect(rowsOf(app).some((r) => r.text.startsWith('Go to session · librarian · write a test suite'))).toBe(true);
    await type(app, ' --json');
    await vi.waitFor(() => expect(palette(frame(app))?.query).toBe('session list --json'), WAIT);
    await vi.waitFor(() => expect(highlighted(app)).toBe('Run CLI command: session list --json'), WAIT);
    app.stdin.write('\r');
    await until(app, '✓ exit 0');
    // Not a TTY inside the ui: the JSON is compact.
    await until(app, '"agent_name":"librarian"');
    expect(palette(frame(app))).toBeNull();
  });

  it('refused commands are listed disabled with the reason', { timeout: 20_000 }, async () => {
    const run = vi.spyOn(TuiModel.prototype, 'runCommand');
    const app = await mount(true);
    await open(app);
    await query(app, ':ui');
    // Colour is on (no `›` marker): the only row is the highlighted one.
    await vi.waitFor(() => expect(rowsOf(app).map((r) => r.text)).toEqual([expect.stringMatching(/^Run CLI command: ui +`ui` is already running$/)]), WAIT);
    // Dim, and no accent: a disabled row is never the accent, even highlighted.
    const raw = (app.lastFrame() ?? '').split('\n').find((l) => l.includes('Run CLI command: ui')) ?? '';
    expect(raw).toContain(`\u001b[${fg(GRUVBOX.gray)}`);
    expect(raw).not.toContain('38;2;129;140;248');
    app.stdin.write('\r');
    await new Promise((r) => setTimeout(r, 100));
    expect(palette(frame(app))?.query).toBe(':ui');
    expect(run).not.toHaveBeenCalled();
  });

  it('? opens the palette filtered to actions with accelerators', { timeout: 20_000 }, async () => {
    const s = await newSession();
    const app = await mountSelected(s.id);
    await open(app, '?');
    const rows = rowsOf(app);
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) expect(r.key, r.text).not.toBe('');
    expect(rows.some((r) => r.text.startsWith('Go to'))).toBe(false);
    await query(app, 'help');
    await vi.waitFor(() => expect(rowsOf(app)[0]).toEqual({ on: true, text: 'Help', key: '?' }), WAIT);
  });

  it('history floats the last chosen action to the top', { timeout: 20_000 }, async () => {
    const s = await waitingSession();
    const app = await mountSelected(s.id);
    await open(app);
    expect(highlighted(app)).not.toMatch(/^Interrupt turn/);
    await query(app, 'inter');
    await vi.waitFor(() => expect(highlighted(app)).toMatch(/^Interrupt turn\b/), WAIT);
    app.stdin.write('\r');
    await untilState(s.id, 'interrupted');
    await open(app);
    await vi.waitFor(() => expect(rowsOf(app)[0]?.text).toMatch(/^Interrupt turn\b/), WAIT);
    expect(rowsOf(app)[0]?.on).toBe(true);
  });

  it('colour: the accent is on the highlighted row only; color:false emits no ANSI but the input cursor', { timeout: 20_000 }, async () => {
    const s = await newSession();
    const app = await mountSelected(s.id, true);
    await open(app);
    // The palette's rows: from the query line down to its bottom border (the header and pane titles have their own).
    const lines = (app.lastFrame() ?? '').split('\n');
    const plainLines = frame(app).split('\n');
    const from = plainLines.findIndex((l) => l.includes('│ ⌕ '));
    const to = plainLines.findIndex((l, i) => i > from && l.includes('╰'));
    const accent = lines.slice(from, to + 1).filter((l) => l.includes(fg(ACCENT).slice(0, -1)));
    expect(accent).toHaveLength(1);
    expect(accent[0]?.replace(ANSI, '')).toContain('Open');
    unmount?.();
    await model.stop();
    const plainApp = await mountSelected(s.id, false);
    await open(plainApp);
    // ink-text-input draws its cursor with inverse video (pre-existing, documented in the form tests).
    const rest = (plainApp.lastFrame() ?? '').replace(/\u001b\[(?:7|27)m/g, '');
    expect(rest).not.toMatch(ANSI);
  });
});
