import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AndoEvent, ExecutionState, InputRequest, SessionListItem, SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionShow } from '../src/commands/session.js';
import { activityFor } from '../src/ui/tui/activity.js';
import { type TickerEntry, TuiModel } from '../src/ui/tui/model.js';
import { Sidebar, type SidebarRow } from '../src/ui/tui/Sidebar.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
/** The 30-column sidebar below 120 columns cannot hold `needs you · permission: Bash` on its second line; 120 gives it 48. */
const WIDE = 120;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');

describe('the sessions board', () => {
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
  const mount = async (props: { columns?: number; rows?: number } = {}) => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={false} columns={props.columns ?? 100} rows={props.rows ?? 30} onExit={() => {}} env={{}} />);
    unmount = app.unmount;
    return app;
  };
  const frame = (app: { lastFrame: () => string | undefined }): string => plain(app.lastFrame());
  /** The frame's lines that carry a session row's first line (the state glyph, then the agent). */
  const rowLines = (app: { lastFrame: () => string | undefined }): string[] => frame(app).split('\n').filter((l) => /[●◐○■✕✓] librarian/.test(l));
  const lineAfter = (app: { lastFrame: () => string | undefined }, needle: string): string | undefined => {
    const lines = frame(app).split('\n');
    const at = lines.findIndex((l) => l.includes(needle));
    return at < 0 ? undefined : lines[at + 1];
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

  it('rows are two lines: name, task, cost; then the live activity', async () => {
    await idleSession();
    await waitingSession();
    const app = await mount({ columns: WIDE });
    await vi.waitFor(() => expect(lineAfter(app, '◐ librarian  file my notes')).toContain('needs you · permission: Bash'), WAIT);
    expect(lineAfter(app, '○ librarian  file my notes')).toContain('idle · last turn');
    expect(lineAfter(app, '○ librarian  file my notes')).toMatch(/idle · last turn \d+s ago/);
    // The cost sits at the right of line one.
    expect(rowLines(app)[0]).toMatch(/file my notes +\$0\.00/);
    expect(frame(app)).toContain('SESSIONS  2 · sorted by needs-you');
  });

  it('needs-you rows sort first and the header counts them as waiting', async () => {
    await idleSession();
    const waiting = await waitingSession();
    // A running session updated after the waiting one: newest-first alone would put it on top.
    const running = await newSession();
    await json(['session', 'send', running.id, 'fake: wait_ms 4000 | delta done']);
    await untilState(running.id, 'running');
    const app = await mount();
    await vi.waitFor(() => expect(rowLines(app)).toHaveLength(3), WAIT);
    expect(rowLines(app)[0]).toContain('◐ librarian');
    expect(rowLines(app)[1]).toContain('● librarian');
    expect(rowLines(app)[2]).toContain('○ librarian');
    expect(model.getSnapshot().sessions[0]?.id).toBe(waiting.id);
    expect(frame(app).split('\n')[0]).toContain('1 waiting');
  });

  it('below 30 rows the activity is appended to one line', async () => {
    await waitingSession();
    const app = await mount({ rows: 24 });
    await vi.waitFor(() => expect(rowLines(app)).toHaveLength(1), WAIT);
    // The 30-column sidebar has room for the activity or the task, not both: the activity wins.
    expect(rowLines(app)[0]).toContain('needs you');
    expect(lineAfter(app, '◐ librarian')).not.toContain('needs you');
    const at = (columns: number) =>
      app.rerender(<TuiApp model={model} color={false} columns={columns} rows={24} onExit={() => {}} env={{}} />);
    at(80);
    await vi.waitFor(() => expect(rowLines(app)[0]).toContain('needs you'), WAIT);
    // A wide sidebar fits the task and the whole activity on the one line.
    at(170);
    await vi.waitFor(() => expect(rowLines(app)[0]).toContain('◐ librarian  file my notes · needs you · permission: Bash'), WAIT);
  });

  it('a running session shows the current tool and elapsed', async () => {
    const s = await newSession();
    const app = await mount();
    await json(['session', 'send', s.id, 'fake: tool Read {"path":"notes.md"} | wait_ms 4000 | delta done']);
    // The 30-column sidebar cuts the tool's input, not the elapsed time.
    await vi.waitFor(() => expect(lineAfter(app, '● librarian')).toMatch(/⚙ Read .*… · \d+s/), WAIT);
  });

  it('the sidebar window keeps the selected two-line row whole', () => {
    const rows: SidebarRow[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, lines: [[{ text: `row ${id}` }], [{ text: `  act ${id}` }]] }));
    // A title line and four lines: two whole rows.
    const app = render(<Sidebar title="sessions" count={4} rows={rows} selected="c" focused height={5} width={30} color={false} />);
    const f = plain(app.lastFrame());
    expect(f).toContain('› row c');
    expect(f).toContain('act c');
    expect(f.split('\n').filter((l) => /row [a-d]/.test(l))).toHaveLength(2);
    app.unmount();
  });
});

describe('activityFor', () => {
  const NOW = Date.parse('2026-11-08T10:10:00Z');
  const item = (execution_state: ExecutionState, extra: Partial<SessionListItem> = {}): SessionListItem =>
    ({ id: 'ses_1', execution_state, task_status: 'open', state_reason: null, last_turn: null, pending_inputs: 0, ...extra }) as SessionListItem;
  const turn = (started_at: string, ended_at: string | null) => ({ id: 'trn_1', status: 'completed', started_at, ended_at });
  const request = (kind: InputRequest['kind'], prompt: unknown): InputRequest => ({ id: 'req_1', session_id: 'ses_1', kind, prompt }) as InputRequest;
  const entry = (type: AndoEvent['type'], payload: Record<string, unknown>, session_id = 'ses_1'): TickerEntry => ({
    ev: { schema_version: 1, id: `evt_${type}`, seq: 1, session_id, turn_id: 'trn_1', ts: '2026-11-08T10:09:00Z', type, payload },
    agent: 'librarian',
  });

  it('a pending request or waiting state needs you, naming the tool or the kind', () => {
    expect(activityFor(item('waiting_for_input'), [request('permission', { tool_name: 'Bash', input: {}, suggestions: [] })], [], NOW)).toEqual({ text: 'needs you · permission: Bash', token: 'warn' });
    expect(activityFor(item('running', { pending_inputs: 1 }), [request('question', { questions: [] })], [], NOW)).toEqual({ text: 'needs you · question', token: 'warn' });
    expect(activityFor(item('waiting_for_input'), [request('auth', { message: 'log in', instructions: '' })], [], NOW).text).toBe('needs you · auth');
  });

  it('running shows the current turn\'s latest tool or message and the elapsed turn time', () => {
    const running = item('running', { last_turn: turn('2026-11-08T10:08:29Z', null) });
    expect(activityFor(running, [], [], NOW)).toEqual({ text: 'thinking · 1m 31s', token: 'muted' });
    const tool = entry('tool.started', { tool_name: 'Read', input: { file_path: 'notes/x.md' } });
    expect(activityFor(running, [], [tool], NOW).text).toBe('⚙ Read  notes/x.md · 1m 31s');
    expect(activityFor(running, [], [tool, entry('message.completed', { text: 'filed it\nand more' })], NOW).text).toBe('filed it · 1m 31s');
    // Another session's tool and a new turn's start both leave this one thinking.
    expect(activityFor(running, [], [entry('tool.started', { tool_name: 'Bash', input: {} }, 'ses_2')], NOW).text).toBe('thinking · 1m 31s');
    expect(activityFor(running, [], [tool, entry('turn.started', { text: 'next' })], NOW).text).toBe('thinking · 1m 31s');
  });

  it('failed, stopped, interrupted, idle, new and done', () => {
    expect(activityFor(item('failed', { state_reason: 'worker exit' }), [], [], NOW)).toEqual({ text: 'failed · worker exit', token: 'danger' });
    expect(activityFor(item('recovery_required'), [], [], NOW)).toEqual({ text: 'failed · see log', token: 'danger' });
    expect(activityFor(item('stopped'), [], [], NOW)).toEqual({ text: 'stopped', token: 'dim' });
    expect(activityFor(item('interrupted'), [], [], NOW)).toEqual({ text: 'interrupted', token: 'dim' });
    expect(activityFor(item('idle', { last_turn: turn('2026-11-08T09:55:00Z', '2026-11-08T09:56:00Z') }), [], [], NOW)).toEqual({ text: 'idle · last turn 14m 0s ago', token: 'dim' });
    expect(activityFor(item('created'), [], [], NOW)).toEqual({ text: 'new', token: 'dim' });
    expect(activityFor(item('idle', { task_status: 'completed' }), [], [], NOW)).toEqual({ text: 'done', token: 'dim' });
  });
});
