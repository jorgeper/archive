import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentRecord, McpRecord, SessionListItem, SkillRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Form } from '../src/ui/tui/form/Form.js';
import { type Field, type FormSpec, type FormValues, resolveValues, validateField } from '../src/ui/tui/form/spec.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { detailFocused, FORM_HINT, MENU_HINT, pick, sidebarFocused } from './helpers/tui-frame.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));
const IOS = fileURLToPath(new URL('../../../examples/skills/ios-development', import.meta.url));
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const ESC = '\u001b';
const TAB = '\t';
const RIGHT = '\u001b[C';
const SHIFT_TAB = '\u001b[Z';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
type Screen = { lastFrame: () => string | undefined; stdin: { write: (s: string) => void } };
const frame = (app: Screen): string => (app.lastFrame() ?? '').replace(ANSI, '');
const until = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);
const gone = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).not.toContain(text) : expect(frame(app)).not.toMatch(text)), WAIT);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A form row's label, focused (`› url`) or not (`  url`). */
const row = (label: string): RegExp => new RegExp(`(?:› | {2})${label}(?: |$)`, 'm');
/** The row index of the first frame line matching `re`. */
const lineOf = (app: Screen, re: RegExp | string): number => frame(app).split('\n').findIndex((l) => (typeof re === 'string' ? l.includes(re) : re.test(l)));

describe('form spec helpers', () => {
  const cwd = '/tmp/forms-cwd';

  it('validateField: required text, mustExist path, kv rows', () => {
    const task: Field = { key: 'task', label: 'task', kind: 'text', required: true };
    expect(validateField(task, '', cwd)).toBe('task is required');
    expect(validateField(task, '   ', cwd)).toBe('task is required');
    expect(validateField(task, 'tidy', cwd)).toBeNull();
    const ws: Field = { key: 'workspace', label: 'workspace', kind: 'path', mustExist: true };
    expect(validateField(ws, '/definitely/missing', cwd)).toBe('no such directory');
    expect(validateField(ws, '', cwd)).toBeNull();
    expect(validateField(ws, IOS, cwd)).toBeNull();
    const env: Field = { key: 'env', label: 'env', kind: 'kv' };
    expect(validateField(env, { KEY: '' }, cwd)).toBe('KEY needs an env var name');
    expect(validateField(env, { KEY: 'ENV_VAR' }, cwd)).toBeNull();
    expect(validateField(env, {}, cwd)).toBeNull();
    // `=VAR` and ` =VAR`: an empty key.
    expect(validateField(env, { '': 'VAR' }, cwd)).toBe('env rows need a KEY');
    expect(validateField(env, { ' ': 'VAR' }, cwd)).toBe('env rows need a KEY');
  });

  it('resolveValues resolves relative paths and shapes kv', () => {
    const spec: FormSpec = {
      title: 't',
      submit: 'Go',
      fields: [
        { key: 'workspace', label: 'workspace', kind: 'path' },
        { key: 'env', label: 'env', kind: 'kv' },
        { key: 'url', label: 'url', kind: 'text', when: (v) => v['type'] === 'http' },
        { key: 'type', label: 'type', kind: 'select', options: [{ value: 'stdio', label: 'stdio' }, { value: 'http', label: 'http' }] },
      ],
    };
    expect(resolveValues(spec, { workspace: 'ws', env: { A: 'B' }, url: 'https://x', type: 'stdio' }, cwd)).toEqual({
      workspace: path.resolve(cwd, 'ws'),
      env: { A: { from_env: 'B' } },
      type: 'stdio',
    });
  });

  it('path fields expand a leading ~ to the home directory in validateField and resolveValues', () => {
    const ws: Field = { key: 'workspace', label: 'workspace', kind: 'path', mustExist: true };
    // The home directory exists; `~` and `~/` name it, wherever cwd is.
    expect(validateField(ws, '~', cwd)).toBeNull();
    expect(validateField(ws, '~/', cwd)).toBeNull();
    expect(validateField(ws, '~/definitely-missing-ando-dir', cwd)).toBe('no such directory');
    const spec: FormSpec = { title: 't', submit: 'Go', fields: [ws] };
    expect(resolveValues(spec, { workspace: '~' }, cwd)).toEqual({ workspace: homedir() });
    expect(resolveValues(spec, { workspace: '~/' }, cwd)).toEqual({ workspace: homedir() });
    expect(resolveValues(spec, { workspace: '~/src/ando' }, cwd)).toEqual({ workspace: path.join(homedir(), 'src/ando') });
    // Only a leading `~`: `~user` and a `~` later in the path are left alone.
    expect(resolveValues(spec, { workspace: 'a/~/b' }, cwd)).toEqual({ workspace: path.resolve(cwd, 'a/~/b') });
    expect(resolveValues(spec, { workspace: '~other' }, cwd)).toEqual({ workspace: path.resolve(cwd, '~other') });
  });
});

describe('Form', () => {
  const BACKSPACE = '\u007f';
  const mountForm = (spec: FormSpec, onSubmit: (v: FormValues) => Promise<void> = async () => {}) =>
    render(<Form spec={spec} cwd="/tmp" error={null} onSubmit={onSubmit} onCancel={() => {}} onEdit={() => {}} width={70} color={false} focused />);

  it('derive runs after every edit; an edited key is touched and derive stops writing it', async () => {
    const derive = vi.fn((values: FormValues, _changed: string, touched: ReadonlySet<string>) =>
      touched.has('copy') ? undefined : { copy: `${String(values['source'] ?? '')}!` },
    );
    const spec: FormSpec = {
      title: 't',
      submit: 'Go',
      fields: [
        { key: 'source', label: 'source', kind: 'text', required: true },
        { key: 'copy', label: 'copy', kind: 'text' },
      ],
      derive,
    };
    const submitted: FormValues[] = [];
    const app = mountForm(spec, async (v) => {
      submitted.push(v);
    });
    app.stdin.write('ab');
    await until(app, /copy\s+ab!/);
    expect(derive).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'ab' }), 'source', new Set(['source']));
    app.stdin.write(TAB);
    await until(app, '› copy');
    // The derived value is not touched: the field's cursor starts at its end, and editing it marks it touched.
    app.stdin.write(BACKSPACE);
    await until(app, /copy\s+ab(?!!)/);
    app.stdin.write(SHIFT_TAB);
    await until(app, '› source');
    app.stdin.write('c');
    await until(app, /source\s+abc/);
    expect(frame(app)).toMatch(/copy\s+ab(?!!|c)/);
    app.stdin.write('\r');
    await until(app, '› copy');
    app.stdin.write('\r');
    await vi.waitFor(() => expect(submitted).toEqual([{ source: 'abc', copy: 'ab' }]), WAIT);
    app.unmount();
  });

  it('derive never writes a locked field; locked fields are shown but skipped by Tab', async () => {
    const spec: FormSpec = {
      title: 't',
      submit: 'Go',
      fields: [
        { key: 'source', label: 'source', kind: 'text', required: true },
        { key: 'copy', label: 'copy', kind: 'text', initial: 'kept', locked: true },
        { key: 'other', label: 'other', kind: 'text' },
      ],
      derive: (values) => ({ copy: String(values['source']), other: String(values['source']) }),
    };
    const app = mountForm(spec);
    app.stdin.write('x');
    await until(app, /other\s+x/);
    expect(frame(app)).toMatch(/copy\s+kept/);
    app.stdin.write(TAB);
    await until(app, '› other');
    app.stdin.write(SHIFT_TAB);
    await until(app, '› source');
    app.unmount();
  });

  it('a select too wide for its row shows a window around the chosen option', async () => {
    const options = Array.from({ length: 8 }, (_, i) => ({ value: `option-number-${i}`, label: `option-number-${i}` }));
    const app = mountForm({ title: 't', submit: 'Go', fields: [{ key: 'pick', label: 'pick', kind: 'select', options, initial: 'option-number-5' }] });
    const line = frame(app).split('\n').find((l) => l.includes('pick')) ?? '';
    expect(line).toContain('● option-number-5');
    expect(line).toContain('…');
    expect(line.length).toBeLessThanOrEqual(70);
    expect(line).not.toContain('option-number-0');
    app.unmount();
  });
});

describe('forms in ando ui', () => {
  let h: Harness;
  let model: TuiModel;
  let unmount: (() => void) | undefined;
  let wsCount = 0;

  const json = async <T,>(argv: string[]): Promise<T> => {
    const r = await h.runCli([...argv, '--json']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    return JSON.parse(r.stdout) as T;
  };
  const sessions = () => json<SessionListItem[]>(['session', 'list']);
  const workspace = (): string => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return ws;
  };
  const mount = async () => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={false} columns={100} rows={30} onExit={() => {}} env={{}} />);
    unmount = app.unmount;
    return app;
  };
  const key = (app: Screen, k: string) => app.stdin.write(k);
  /** Picks `label` from the menu and waits for its form. */
  const openForm = async (app: Screen, label: string, title: string) => {
    await pick(app, label);
    await until(app, FORM_HINT);
    await until(app, `› ${title}`);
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

  it('Tab moves across visible fields only; when hides url for stdio', { timeout: 20_000 }, async () => {
    const app = await mount();
    key(app, '5');
    await until(app, 'MCP');
    await openForm(app, 'Add MCP server', 'Add MCP server');
    expect(frame(app)).toMatch(row('command'));
    expect(frame(app)).toMatch(row('env'));
    expect(frame(app)).not.toMatch(row('url'));
    expect(frame(app)).toMatch(/● stdio {2}○ http/);
    key(app, 'docs');
    await until(app, 'docs');
    key(app, TAB);
    await until(app, '› type');
    key(app, RIGHT);
    await until(app, /○ stdio {2}● http/);
    expect(frame(app)).toMatch(row('url'));
    expect(frame(app)).toMatch(row('headers'));
    expect(frame(app)).not.toMatch(row('command'));
    expect(frame(app)).not.toMatch(row('args'));
    key(app, TAB);
    await until(app, '› url');
    key(app, 'https://docs.example.com/mcp');
    await until(app, 'docs.example.com/mcp');
    key(app, TAB);
    await until(app, '› headers');
    key(app, 'Authorization=DOCS_API_KEY');
    await until(app, 'Authorization = DOCS_API_KEY');
    key(app, TAB);
    await until(app, '› replace');
    key(app, TAB);
    await until(app, '›[ Add server ]');
    key(app, '\r');
    await vi.waitFor(async () => expect((await json<McpRecord[]>(['mcp', 'list'])).map((m) => m.name)).toEqual(['docs']), WAIT);
    const [docs] = await json<McpRecord[]>(['mcp', 'list']);
    expect(docs?.definition).toEqual({ schema_version: 1, type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: { from_env: 'DOCS_API_KEY' } } });
    await gone(app, FORM_HINT);
  });

  it('Enter on the last field or the button submits; Esc cancels', { timeout: 20_000 }, async () => {
    const app = await mount();
    await openForm(app, 'New session', 'New session');
    expect(frame(app)).toMatch(row('agent'));
    expect(frame(app)).toContain('● librarian');
    expect(frame(app)).toMatch(row('workspace'));
    expect(frame(app)).toMatch(row('model'));
    expect(frame(app)).toContain('[ Create ]  [ Cancel ]');
    key(app, ESC);
    await gone(app, FORM_HINT);
    expect(await sessions()).toHaveLength(0);

    await openForm(app, 'New session', 'New session');
    await until(app, '› task');
    key(app, 'tidy inbox');
    await until(app, 'tidy inbox');
    key(app, '\r');
    await until(app, '› workspace');
    const ws = workspace();
    key(app, ws);
    await until(app, ws.slice(-12));
    key(app, '\r');
    await until(app, '› model');
    key(app, '\r');
    await vi.waitFor(async () => expect(await sessions()).toHaveLength(1), WAIT);
    const [created] = await sessions();
    await vi.waitFor(() => expect(model.getSnapshot().selected.sessions).toBe(created?.id), WAIT);
    await gone(app, FORM_HINT);
    await until(app, detailFocused('sessions'));
    key(app, ESC);
    await until(app, sidebarFocused('sessions'));

    // The button: Tab past the last field, then Enter.
    await openForm(app, 'New session', 'New session');
    key(app, 'second');
    await until(app, 'second');
    key(app, TAB);
    await until(app, '› workspace');
    key(app, workspace());
    key(app, TAB);
    await until(app, '› model');
    key(app, TAB);
    await until(app, '›[ Create ]');
    key(app, '\r');
    await vi.waitFor(async () => expect(await sessions()).toHaveLength(2), WAIT);
  });

  it('errors keep inputs', { timeout: 20_000 }, async () => {
    const app = await mount();
    await openForm(app, 'New session', 'New session');
    key(app, 'x task');
    key(app, TAB);
    await until(app, '› workspace');
    key(app, '/definitely/missing');
    key(app, TAB);
    await until(app, '› model');
    key(app, '\r');
    await until(app, 'no such directory');
    // Inline: right under the workspace row.
    expect(lineOf(app, 'no such directory')).toBe(lineOf(app, row('workspace')) + 1);
    expect(frame(app)).toContain('x task');
    expect(frame(app)).toContain('/definitely/missing');
    expect(await sessions()).toHaveLength(0);
    // Editing clears it.
    key(app, 'z');
    await gone(app, 'no such directory');
    key(app, ESC);
    await gone(app, FORM_HINT);

    // A task of only spaces is refused client-side.
    await openForm(app, 'New session', 'New session');
    key(app, '   ');
    key(app, TAB);
    await until(app, '› workspace');
    key(app, workspace());
    key(app, TAB);
    key(app, TAB);
    await until(app, '›[ Create ]');
    key(app, '\r');
    await until(app, 'task is required');
    expect(await sessions()).toHaveLength(0);
    key(app, ESC);
    await gone(app, FORM_HINT);

    // The supervisor's error stays under the buttons, the form open and its values kept.
    const notASkill = workspace();
    key(app, '4');
    await until(app, 'note-taking');
    await openForm(app, 'Add skill', 'Add skill');
    key(app, 'broken');
    key(app, TAB);
    await until(app, '› path');
    key(app, notASkill);
    await until(app, notASkill.slice(-12));
    key(app, TAB);
    await until(app, '› replace');
    key(app, '\r');
    await until(app, 'E_VALIDATION: Skill source has no');
    expect(lineOf(app, 'E_VALIDATION')).toBeGreaterThan(lineOf(app, '[ Add skill ]'));
    expect(frame(app)).toContain(FORM_HINT);
    expect(frame(app)).toContain('broken');
    expect(frame(app)).toContain(notASkill.slice(-12));
    expect((await json<SkillRecord[]>(['skill', 'list'])).map((s) => s.name)).toEqual(['note-taking']);
  });

  it('Review Focus 4: a second submit while one is in flight is ignored', async () => {
    const app = await mount();
    await openForm(app, 'New session', 'New session');
    key(app, 'only once');
    key(app, TAB);
    await until(app, '› workspace');
    key(app, workspace());
    key(app, TAB);
    await until(app, '› model');
    key(app, '\r');
    key(app, '\r');
    await vi.waitFor(async () => expect(await sessions()).toHaveLength(1), WAIT);
    await gone(app, FORM_HINT);
    await sleep(200);
    expect(await sessions()).toHaveLength(1);
  });

  it('F1: the workspace and model placeholders follow the agent select', { timeout: 20_000 }, async () => {
    for (const name of ['alpha', 'beta']) {
      const file = path.join(h.home.root, `${name}.yaml`);
      writeFileSync(
        file,
        `schema_version: 1\nname: ${name}\ndescription: d\nsystem_prompt: p\nruntime: claude-code\nmodel:\n  default: model-${name}\nworkspace:\n  default: /tmp/${name}-ws\n`,
      );
      const r = await h.runCli(['agent', 'create', name, '--from', file]);
      expect(r.stderr).toBe('');
      expect(r.code).toBe(0);
    }
    const app = await mount();
    await openForm(app, 'New session', 'New session');
    await until(app, '› task');
    key(app, SHIFT_TAB);
    await until(app, '› agent');
    const lineFor = (label: string): string => frame(app).split('\n')[lineOf(app, row(label))] ?? '';
    for (const [name, other] of [['beta', 'alpha'], ['alpha', 'beta']] as const) {
      // Move the select (→) until it is on `name`; the agents' order is the supervisor's.
      for (let i = 0; i < 3 && !frame(app).includes(`● ${name}`); i++) {
        const before = frame(app);
        key(app, RIGHT);
        await vi.waitFor(() => expect(frame(app)).not.toBe(before), WAIT);
      }
      await until(app, `● ${name}`);
      await vi.waitFor(() => expect(lineFor('workspace')).toContain(`/tmp/${name}-ws`), WAIT);
      expect(frame(app)).not.toContain(`/tmp/${other}-ws`);
      expect(lineFor('model')).toContain(`model-${name}`);
    }
  });

  it('F2: a submit that resolves after Esc does not close the menu opened since', { timeout: 20_000 }, async () => {
    const app = await mount();
    let resolve: (() => void) | undefined;
    const pending = new Promise<SessionListItem>((r) => {
      resolve = () => r({ id: 'ses_late' } as SessionListItem);
    });
    const spy = vi.spyOn(model, 'createSession').mockReturnValue(pending);
    await openForm(app, 'New session', 'New session');
    key(app, 'late');
    await until(app, 'late');
    key(app, TAB);
    await until(app, '› workspace');
    key(app, TAB);
    await until(app, '› model');
    key(app, '\r');
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce(), WAIT);
    key(app, ESC);
    await gone(app, FORM_HINT);
    await until(app, sidebarFocused('sessions'));
    key(app, '\r');
    await until(app, MENU_HINT);
    resolve?.();
    await pending;
    await sleep(150);
    expect(frame(app)).toContain(MENU_HINT);
    // Nor did the late success move focus to the detail.
    key(app, ESC);
    await gone(app, MENU_HINT);
    await until(app, sidebarFocused('sessions'));
    expect(frame(app)).not.toMatch(detailFocused('sessions'));
  });

  it('F3: the bar shows the form hint and no button marker while a form is open', { timeout: 20_000 }, async () => {
    const app = await mount();
    await until(app, sidebarFocused('sessions'));
    expect(frame(app)).toContain('[n New session]');
    key(app, 'n');
    await until(app, FORM_HINT);
    await until(app, '› New session');
    const lines = frame(app).trimEnd().split('\n');
    const bar = lines[lines.length - 1] ?? '';
    expect(bar).toContain(FORM_HINT);
    expect(bar).not.toContain('›');
    expect(frame(app)).not.toContain('›[n New session]');
  });

  it('clone through the form, add skill with replace, memory write without a file', { timeout: 20_000 }, async () => {
    const app = await mount();
    key(app, '2');
    await until(app, /name\s+librarian/);
    await openForm(app, 'Clone', 'Clone librarian');
    key(app, 'librarian-2');
    await until(app, 'librarian-2');
    key(app, '\r');
    await vi.waitFor(async () => expect((await json<AgentRecord[]>(['agent', 'list'])).map((a) => a.definition.name).sort()).toEqual(['librarian', 'librarian-2']), WAIT);
    await until(app, 'cloned librarian as librarian-2');
    await gone(app, FORM_HINT);

    key(app, '4');
    await until(app, 'note-taking');
    await openForm(app, 'Add skill', 'Add skill');
    key(app, 'ios-development');
    key(app, TAB);
    await until(app, '› path');
    key(app, IOS);
    key(app, TAB);
    await until(app, '› replace');
    expect(frame(app)).toContain('[ ]');
    key(app, ' ');
    await until(app, '[x]');
    key(app, '\r');
    await vi.waitFor(async () => expect((await json<SkillRecord[]>(['skill', 'list'])).map((s) => s.name).sort()).toEqual(['ios-development', 'note-taking']), WAIT);
    await gone(app, FORM_HINT);

    key(app, '2');
    const librarian = model.getSnapshot().agents.find((a) => a.definition.name === 'librarian');
    model.select('agents', librarian?.id ?? null);
    await until(app, /name\s+librarian\b/);
    await openForm(app, 'Write memory', 'Write memory · librarian');
    key(app, 'notes');
    key(app, '\r');
    await until(app, '› content');
    key(app, 'hello');
    await until(app, 'hello');
    key(app, '\r');
    await until(app, '› file');
    key(app, '\r');
    await vi.waitFor(async () => {
      const r = await h.runCli(['memory', 'read', '--agent', 'librarian', 'notes']);
      expect(r.stdout).toBe('hello');
    }, WAIT);
    await gone(app, FORM_HINT);
  });

  it('memory search shows hits in the drawer', { timeout: 20_000 }, async () => {
    const app = await mount();
    key(app, '2');
    await until(app, /name\s+librarian/);
    await openForm(app, 'Write memory', 'Write memory · librarian');
    key(app, 'notes');
    key(app, '\r');
    await until(app, '› content');
    key(app, 'hello');
    key(app, '\r');
    await until(app, '› file');
    key(app, '\r');
    await gone(app, FORM_HINT);
    await until(app, 'notes');

    await openForm(app, 'Search memory', 'Search memory · librarian');
    expect(frame(app)).toMatch(/limit +10/);
    key(app, 'hello');
    key(app, '\r');
    await until(app, '› limit');
    key(app, '\r');
    await gone(app, FORM_HINT);
    await until(app, 'notes:1 · hello');
  });
});
