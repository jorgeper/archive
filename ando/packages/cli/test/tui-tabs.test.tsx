import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentRecord, InputRequest, McpRecord, ServerStatus, SessionRecord, SkillRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import type { SessionShow } from '../src/commands/session.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { DETAIL_COLUMN, detailFocused, FORM_HINT, pick, sidebarFocused } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const DOCS_HTTP = fileURLToPath(new URL('../../../examples/mcp/docs-http.yaml', import.meta.url));
const PROJECT_TOOLS = fileURLToPath(new URL('../../../examples/mcp/project-tools.yaml', import.meta.url));
const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const ESC = '\u001b';
const DOWN = '\u001b[B';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');
type Frames = { lastFrame: () => string | undefined };
const frame = (app: Frames): string => plain(app.lastFrame());
const until = (app: Frames, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);
const gone = (app: Frames, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).not.toContain(text) : expect(frame(app)).not.toMatch(text)), WAIT);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Agents, Inbox, Skills and MCP tabs', () => {
  let h: Harness;
  let model: TuiModel;
  let wsCount = 0;
  let unmount: (() => void) | undefined;
  const tmp = mkdtempSync(path.join(tmpdir(), 'ando-tabs-'));
  const others: Client[] = [];

  const json = async <T,>(argv: string[]): Promise<T> => {
    const r = await h.runCli([...argv, '--json']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    return JSON.parse(r.stdout) as T;
  };
  const show = (id: string): Promise<SessionShow> => json<SessionShow>(['session', 'show', id]);
  const newSession = async (agent = 'librarian'): Promise<SessionRecord> => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return json<SessionRecord>(['session', 'create', '--agent', agent, '--task', 'file my notes', '--workspace', ws]);
  };
  const untilState = async (id: string, state: string): Promise<void> => {
    await vi.waitFor(async () => expect((await show(id)).session.execution_state).toBe(state), WAIT);
  };
  const waitingSession = async (): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, PERMISSION]);
    await untilState(s.id, 'waiting_for_input');
    return s;
  };
  const agents = () => json<AgentRecord[]>(['agent', 'list']);
  const mount = async (env: NodeJS.ProcessEnv = {}) => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={false} columns={100} rows={30} onExit={() => {}} env={env} suspend={async (fn) => fn()} />);
    unmount = app.unmount;
    return app;
  };
  const key = (app: { stdin: { write: (s: string) => void } }, k: string) => app.stdin.write(k);

  beforeEach(async () => {
    h = await startHarness();
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(0);
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN])).code).toBe(0);
  });
  afterEach(async () => {
    unmount?.();
    unmount = undefined;
    await model?.stop();
    for (const c of others.splice(0)) c.close();
    await h.close();
  });

  describe('agents', () => {
    it('detail shows definition fields, session counts, cost and memory keys; Enter shows a key', async () => {
      await newSession();
      const mem = path.join(tmp, 'topics.md');
      writeFileSync(mem, 'remember the milk\n');
      expect((await h.runCli(['memory', 'write', '--agent', 'librarian', 'topics', '--file', mem])).code).toBe(0);
      const app = await mount();
      key(app, '2');
      await until(app, 'topics');
      const f = frame(app);
      expect(f).toMatch(/model\s+claude-sonnet-5-5/);
      expect(f).toMatch(/permissions\s+ask/);
      expect(f).toMatch(/sessions\s+created 1/);
      expect(f).toMatch(/cost\s+\$0\.00/);
      expect(f).toContain('memory');
      await pick(app, 'Read memory key');
      await until(app, detailFocused('agents'));
      key(app, '\r');
      await until(app, 'remember the milk');
      key(app, ESC);
      await gone(app, 'remember the milk');
      await until(app, detailFocused('agents'));
      key(app, ESC);
      await gone(app, detailFocused('agents'));
    });

    it('detail shows none when there is no memory', async () => {
      const app = await mount();
      key(app, '2');
      await until(app, new RegExp(`memory *\n {${DETAIL_COLUMN}}none`));
    });

    it('New session with this agent opens the new-session form with the agent preselected', async () => {
      expect((await h.runCli(['agent', 'clone', 'librarian', 'zeta'])).code).toBe(0);
      const app = await mount();
      key(app, '2');
      await until(app, 'zeta');
      await vi.waitFor(() => expect(model.getSnapshot().agents.length).toBe(2), WAIT);
      const second = model.getSnapshot().agents.find((a) => a.definition.name === 'zeta');
      model.select('agents', second?.id ?? null);
      await until(app, /name\s+zeta/);
      await pick(app, 'New session with this agent');
      await until(app, FORM_HINT);
      await until(app, /agent +○ librarian {2}● zeta/);
      const ws = path.join(h.home.root, 'ws-form');
      mkdirSync(ws, { recursive: true });
      key(app, 'sort the shelves');
      await until(app, 'sort the shelves');
      key(app, '\t');
      await until(app, '› workspace');
      key(app, ws);
      await until(app, ws.slice(-12));
      key(app, '\u001b[Z');
      await until(app, '› task');
      key(app, '\t');
      key(app, '\t');
      await until(app, '› model');
      key(app, '\r');
      await vi.waitFor(() => {
        const snap = model.getSnapshot();
        expect(snap.tab).toBe('sessions');
        expect(snap.sessions.find((x) => x.id === snap.selected.sessions)?.agent_name).toBe('zeta');
      }, WAIT);
      await until(app, detailFocused('sessions'));
      // An empty composer: the prompt, then only its send glyph (` ⏎ `) at the line's end.
      await until(app, new RegExp(`^ {${DETAIL_COLUMN}}› +⏎ ?$`, 'm'));
    });

    it('Enter on a memory key shows every line of a multi-line entry in order', async () => {
      const mem = path.join(tmp, 'poem.md');
      writeFileSync(mem, 'first line\nsecond line\nthird line\n');
      expect((await h.runCli(['memory', 'write', '--agent', 'librarian', 'poem', '--file', mem])).code).toBe(0);
      const app = await mount();
      key(app, '2');
      await until(app, 'poem');
      key(app, '\t');
      await until(app, detailFocused('agents'));
      key(app, '\r');
      await until(app, 'third line');
      const f = frame(app);
      expect(f.indexOf('first line')).toBeGreaterThan(-1);
      expect(f.indexOf('first line')).toBeLessThan(f.indexOf('second line'));
      expect(f.indexOf('second line')).toBeLessThan(f.indexOf('third line'));
    });

    it('C clones after the name form', async () => {
      const app = await mount();
      key(app, '2');
      await until(app, 'librarian');
      key(app, 'C');
      await until(app, FORM_HINT);
      await until(app, '› Clone librarian');
      key(app, 'scribe');
      await until(app, 'scribe');
      key(app, '\r');
      await vi.waitFor(async () => expect((await agents()).map((a) => a.definition.name).sort()).toEqual(['librarian', 'scribe']), WAIT);
      await until(app, 'cloned librarian as scribe');
    });

    it('Delete agent refuses while a session is live and deletes when idle', async () => {
      await waitingSession();
      expect((await h.runCli(['agent', 'clone', 'librarian', 'spare'])).code).toBe(0);
      const app = await mount();
      key(app, '2');
      await until(app, 'spare');
      await pick(app, 'Delete agent');
      await until(app, 'Delete agent librarian?');
      key(app, '\r');
      await until(app, 'E_BUSY');
      expect(await agents()).toHaveLength(2);
      const spare = model.getSnapshot().agents.find((a) => a.definition.name === 'spare');
      model.select('agents', spare?.id ?? null);
      await until(app, /name\s+spare/);
      await pick(app, 'Delete agent');
      await until(app, 'Delete agent spare?');
      key(app, ESC);
      await gone(app, 'Delete agent spare?');
      expect(await agents()).toHaveLength(2);
      await pick(app, 'Delete agent');
      await until(app, 'Delete agent spare?');
      key(app, '\r');
      await vi.waitFor(async () => expect((await agents()).map((a) => a.definition.name)).toEqual(['librarian']), WAIT);
    });

    const fakeEditor = (body: string): string => {
      const script = path.join(tmp, `editor-${Math.random().toString(36).slice(2)}.js`);
      writeFileSync(script, body);
      return `node ${script}`;
    };

    it('Edit in $EDITOR (from the menu) runs $EDITOR and applies the edited YAML', async () => {
      const editor = fakeEditor(
        `const fs = require('fs'); const f = process.argv[2];\n` +
          `fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^description:[\\s\\S]*?(?=^\\S)/m, 'description: edited\\n'));\n`,
      );
      const app = await mount({ EDITOR: editor });
      key(app, '2');
      await until(app, 'librarian');
      await pick(app, 'Edit in $EDITOR');
      await until(app, 'updated');
      const rec = await json<AgentRecord>(['agent', 'show', 'librarian']);
      expect(rec.definition.description).toBe('edited');
      expect(rec.version).toBe(2);
    });

    it('e shows the validation error and leaves the agent unchanged', async () => {
      const editor = fakeEditor(`require('fs').appendFileSync(process.argv[2], 'bogus_field: 1\\n');\n`);
      const app = await mount({ EDITOR: editor });
      key(app, '2');
      await until(app, 'librarian');
      key(app, 'e');
      await until(app, 'E_VALIDATION');
      expect((await json<AgentRecord>(['agent', 'show', 'librarian'])).version).toBe(1);
    });

    it('e with an unchanged file does nothing', async () => {
      const script = path.join(tmp, 'noop.sh');
      writeFileSync(script, '#!/bin/sh\nexit 0\n');
      chmodSync(script, 0o755);
      const app = await mount({ EDITOR: script });
      key(app, '2');
      await until(app, 'librarian');
      key(app, 'e');
      await until(app, 'no changes');
      expect((await json<AgentRecord>(['agent', 'show', 'librarian'])).version).toBe(1);
    });

    it('e with an editor that changes the file then exits non-zero applies nothing', async () => {
      const editor = fakeEditor(`require('fs').appendFileSync(process.argv[2], 'description: x\\n'); process.exit(1);\n`);
      const app = await mount({ EDITOR: editor });
      key(app, '2');
      await until(app, 'librarian');
      key(app, 'e');
      await until(app, 'editor exited with status 1; nothing applied');
      expect((await json<AgentRecord>(['agent', 'show', 'librarian'])).version).toBe(1);
    });

    it('e with an editor that cannot start shows the error', async () => {
      const app = await mount({ EDITOR: '/definitely/missing/editor' });
      key(app, '2');
      await until(app, 'librarian');
      key(app, 'e');
      // The toast wraps the message at its width.
      await until(app, 'could not run editor');
      await until(app, '/definitely/missing/editor');
      expect((await json<AgentRecord>(['agent', 'show', 'librarian'])).version).toBe(1);
    });

    it('e without $EDITOR says how to edit instead', async () => {
      const app = await mount({});
      key(app, '2');
      await until(app, 'librarian');
      key(app, 'e');
      await until(app, 'set $EDITOR or use :agent update NAME --from FILE');
    });
  });

  describe('inbox', () => {
    it('lists pending inputs across sessions oldest first; the card answers; o jumps to the session', async () => {
      const first = await waitingSession();
      const second = await waitingSession();
      const app = await mount();
      key(app, '3');
      await until(app, sidebarFocused('inbox'));
      expect(model.getSnapshot().inbox.map((r) => r.session_id)).toEqual([first.id, second.id]);
      expect(frame(app).match(/◐ librarian/g)).toHaveLength(2);
      await vi.waitFor(() => expect(model.getSnapshot().focused?.sessionId).toBe(first.id), WAIT);
      await until(app, 'Bash');
      await pick(app, 'Answer');
      await until(app, detailFocused('inbox'));
      key(app, 'a');
      await untilState(first.id, 'idle');
      expect((await show(second.id)).session.execution_state).toBe('waiting_for_input');
      await vi.waitFor(() => expect(model.getSnapshot().inbox.map((r) => r.session_id)).toEqual([second.id]), WAIT);
      key(app, ESC);
      await gone(app, detailFocused('inbox'));
      key(app, 'o');
      await vi.waitFor(() => {
        expect(model.getSnapshot().tab).toBe('sessions');
        expect(model.getSnapshot().selected.sessions).toBe(second.id);
      }, WAIT);
      await until(app, sidebarFocused('sessions'));
    });

    it('shows the session context lines above the card', async () => {
      await waitingSession();
      const app = await mount();
      key(app, '3');
      await until(app, new RegExp(`^.{${DETAIL_COLUMN}}context`, 'm'));
      const lines = frame(app).split('\n');
      const heading = lines.findIndex((l) => l.slice(DETAIL_COLUMN).startsWith('context'));
      const card = lines.findIndex((l) => l.includes('[a]llow'));
      expect(heading).toBeGreaterThan(-1);
      expect(card).toBeGreaterThan(heading + 1);
      // at least one non-empty event line sits between the heading and the card
      const between = lines.slice(heading + 1, card).map((l) => l.slice(DETAIL_COLUMN).trim());
      expect(between.some((l) => l !== '')).toBe(true);
    });

    it('is read-only when another client holds the lease', async () => {
      const s = await waitingSession();
      const c = await Client.connect(h.home, { autostart: false, clientName: 'other' });
      others.push(c);
      await c.call('control.acquire', { session: s.id });
      const app = await mount();
      key(app, '3');
      await until(app, 'read-only; detach the other client first');
      key(app, '\t');
      await until(app, detailFocused('inbox'));
      key(app, 'a');
      await sleep(300);
      expect((await show(s.id)).session.execution_state).toBe('waiting_for_input');
      expect(model.getSnapshot().inbox).toHaveLength(1);
      const pending = model.getSnapshot().inbox[0] as InputRequest;
      expect(pending.status).toBe('pending');
    });

    it('a non-Ando error answering a card shows in a toast instead of an unhandled rejection', async () => {
      await waitingSession();
      const app = await mount();
      key(app, '3');
      await until(app, 'Bash');
      key(app, '\t');
      await until(app, detailFocused('inbox'));
      const rejections: unknown[] = [];
      const onRejection = (r: unknown): void => void rejections.push(r);
      process.on('unhandledRejection', onRejection);
      try {
        const original = Client.prototype.call;
        vi.spyOn(Client.prototype, 'call').mockImplementation(async function (this: Client, method: string, params: unknown, opts?: { idempotencyKey?: string }) {
          if (method === 'input.respond') throw new TypeError('boom from a plain error');
          return original.call(this, method, params, opts);
        } as typeof Client.prototype.call);
        key(app, 'a');
        await until(app, 'boom from a plain error');
        await sleep(50);
        expect(rejections).toEqual([]);
      } finally {
        process.off('unhandledRejection', onRejection);
      }
    });
  });

  describe('skills', () => {
    it('detail lists files and referencing agents; D (the accelerator) is refused while referenced', async () => {
      const app = await mount();
      key(app, '4');
      await until(app, /name\s+note-taking/);
      const f = frame(app);
      expect(f).toContain('SKILL.md');
      expect(f).toMatch(/agents\s+librarian/);
      key(app, 'D');
      await until(app, 'Remove skill note-taking?');
      key(app, '\r');
      await until(app, 'E_REFERENCED');
      expect(await json<SkillRecord[]>(['skill', 'list'])).toHaveLength(1);
    });
  });

  describe('mcp', () => {
    afterEach(() => {
      delete process.env['ANDO_PROJECT_TOKEN'];
    });

    it('detail shows env presence from the supervisor and Remove MCP server removes an unreferenced server', async () => {
      process.env['ANDO_PROJECT_TOKEN'] = 'x';
      expect((await h.runCli(['mcp', 'add', 'docs', '--from', DOCS_HTTP])).code).toBe(0);
      expect((await h.runCli(['mcp', 'add', 'tools', '--from', PROJECT_TOOLS])).code).toBe(0);
      const app = await mount();
      key(app, '5');
      await until(app, /name\s+docs/);
      expect(frame(app)).toMatch(/type\s+http/);
      expect(frame(app)).toContain('✗ DOCS_API_KEY');
      key(app, DOWN);
      await until(app, /name\s+tools/);
      expect(frame(app)).toContain('✓ ANDO_PROJECT_TOKEN');
      expect(frame(app)).toContain('npx');
      await pick(app, 'Remove MCP server');
      await until(app, 'Remove MCP server tools?');
      key(app, '\r');
      await vi.waitFor(async () => expect((await json<McpRecord[]>(['mcp', 'list'])).map((m) => m.name)).toEqual(['docs']), WAIT);
      await until(app, 'removed tools');
    });
  });

  describe('server', () => {
    it('detail shows pid, version, config, harnesses and auth status; R (the accelerator) refreshes', async () => {
      const app = await mount();
      key(app, '6');
      const status = await json<ServerStatus>(['server', 'status']);
      await until(app, new RegExp(`pid\\s+${status.pid}`));
      await until(app, /auth\s+fake · fake@example\.invalid/);
      const f = frame(app);
      expect(f).toMatch(/version\s+test/);
      expect(f).toMatch(/default_harness\s+fake/);
      expect(f).toMatch(/harnesses\s+.*fake/);
      await sleep(200);
      const spy = vi.spyOn(Client.prototype, 'call');
      try {
        key(app, 'R');
        await vi.waitFor(() => {
          const methods = spy.mock.calls.map((c) => c[0]);
          expect(methods).toContain('server.status');
          expect(methods).toContain('auth.status');
        }, WAIT);
      } finally {
        spy.mockRestore();
      }
    });
  });

  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
});

describe('Server tab stop', () => {
  let h: Harness;
  let model: TuiModel;
  let unmount: (() => void) | undefined;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(async () => {
    unmount?.();
    await model?.stop();
    await h.close();
  });

  it('Stop supervisor asks; Esc keeps it, Enter stops it and the body says it is not running', async () => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={false} columns={100} rows={30} onExit={() => {}} env={{}} />);
    unmount = app.unmount;
    app.stdin.write('6');
    await until(app, /pid\s+\d+/);
    await pick(app, 'Stop supervisor');
    await until(app, 'Stop the supervisor?');
    app.stdin.write(ESC);
    await gone(app, 'Stop the supervisor?');
    expect(model.getSnapshot().connection.status).toBe('connected');
    await pick(app, 'Stop supervisor');
    await until(app, 'Stop the supervisor?');
    app.stdin.write('\r');
    await until(app, 'supervisor not running');
    expect(model.getSnapshot().connection).toEqual({ status: 'disconnected', reason: 'supervisor stopped' });
  });
});
