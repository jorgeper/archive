import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AgentRecord, AndoError, type SessionListItem } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findAction } from '../src/ui/tui/actions/registry.js';
import { MultiField } from '../src/ui/tui/form/MultiField.js';
import type { FormSpec } from '../src/ui/tui/form/spec.js';
import { DEFAULT_RUNTIME, definitionFrom, launcherSpec, MODELS_BY_RUNTIME, suggestName } from '../src/ui/tui/launcher.js';
import { TuiModel } from '../src/ui/tui/model.js';
import { TuiApp } from '../src/ui/tui/TuiApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';
import { agentRecord, context } from './helpers/tui-fixtures.js';
import { FORM_HINT, sidebarFocused } from './helpers/tui-frame.js';
import { ACCENT } from '../src/ui/tui/theme.js';

const bg = (hex: string): string => `48;2;${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(';')}m`;

// Force colour before Ink and chalk load, so the chip's colour-on check has a positive control and the colour-off
// checks are not vacuous (vitest's worker is not a TTY). Vitest isolates test files.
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
const IOS = fileURLToPath(new URL('../../../examples/skills/ios-development', import.meta.url));
const WAIT = { timeout: 5000, interval: 20 };
const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;
const TAB = '\t';
const SHIFT_TAB = '\u001b[Z';
const RIGHT = '\u001b[C';
const BACKSPACE = '\u007f';

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
type Screen = { lastFrame: () => string | undefined; stdin: { write: (s: string) => void } };
const frame = (app: Screen): string => (app.lastFrame() ?? '').replace(ANSI, '');
const until = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).toContain(text) : expect(frame(app)).toMatch(text)), WAIT);
const gone = (app: Screen, text: string | RegExp) =>
  vi.waitFor(() => (typeof text === 'string' ? expect(frame(app)).not.toContain(text) : expect(frame(app)).not.toMatch(text)), WAIT);
/** A form row's label, focused (`› url`) or not (`  url`). */
const row = (label: string): RegExp => new RegExp(`(?:› | {2})${label}(?: |$)`, 'm');
const lineOf = (app: Screen, re: RegExp | string): number => frame(app).split('\n').findIndex((l) => (typeof re === 'string' ? l.includes(re) : re.test(l)));
/** The frame line of the form row labelled `label`. */
const lineFor = (app: Screen, label: string): string => frame(app).split('\n')[lineOf(app, row(label))] ?? '';
const TASK = 'write release notes for v0.3';
const SLUG = 'write-release-notes';

describe('launcher helpers', () => {
  it('suggestName slugs the task and avoids collisions', () => {
    expect(suggestName(TASK, [])).toBe(SLUG);
    expect(suggestName(TASK, [SLUG])).toBe(`${SLUG}-2`);
    expect(suggestName(TASK, [SLUG, `${SLUG}-2`])).toBe(`${SLUG}-3`);
    expect(suggestName('Triage the inbox!', [])).toBe('triage-inbox');
    expect(suggestName('', [])).toBe('');
    // At most 24 characters, whole words only, and still a valid name with a suffix.
    expect(suggestName('consolidate quarterly bookkeeping spreadsheets', [])).toBe('consolidate-quarterly');
    const long = suggestName('internationalization', ['internationalization']);
    expect(long.length).toBeLessThanOrEqual(24);
    expect(long).toMatch(/^[a-z0-9][a-z0-9-]*-2$/);
  });

  it('definitionFrom builds the agent.create payload from blank or a copy', () => {
    const values = { task: 'tidy notes', name: 'tidy-notes', model: 'claude-opus-5-5', skills: ['note-taking'], mcp: ['docs'], memory: 'read-only', workspace: '/ws' };
    expect(definitionFrom(values, null)).toEqual({
      schema_version: 1,
      name: 'tidy-notes',
      description: '',
      system_prompt: 'tidy notes',
      runtime: 'claude-code',
      model: { default: 'claude-opus-5-5', fallback: 'error' },
      skills: ['note-taking'],
      mcp_servers: ['docs'],
      memory: { access: 'read-only' },
      permissions: { mode: 'ask', disallowed_tools: [] },
      workspace: { default: '/ws', allow_shared: false },
      inherit_user_settings: false,
    });
    const base = agentRecord('librarian').definition;
    const copy = definitionFrom({ ...values, workspace: undefined }, base);
    expect(copy.system_prompt).toBe('You file notes.');
    expect(copy.workspace).toEqual({ allow_shared: false });
    // A copy keeps the source's guard rails: permissions, effort, description, inherit_user_settings.
    const guarded = {
      ...base,
      description: 'files notes carefully',
      model: { ...base.model, effort: 'high' as const },
      permissions: { mode: 'plan' as const, disallowed_tools: ['Bash'] },
      inherit_user_settings: true,
    };
    const kept = definitionFrom(values, guarded);
    expect(kept.permissions).toEqual({ mode: 'plan', disallowed_tools: ['Bash'] });
    expect(kept.model).toEqual({ default: 'claude-opus-5-5', effort: 'high', fallback: 'error' });
    expect(kept.description).toBe('files notes carefully');
    expect(kept.inherit_user_settings).toBe(true);
  });

  it('runtime-neutral: a copy keeps its runtime; the model select follows the runtime in play', () => {
    const base = agentRecord('librarian').definition;
    expect(definitionFrom({ name: 'x', model: 'claude-opus-5-5' }, base).runtime).toBe(base.runtime);
    expect(definitionFrom({ name: 'x', model: 'claude-opus-5-5' }, null).runtime).toBe(DEFAULT_RUNTIME);
    expect(MODELS_BY_RUNTIME[DEFAULT_RUNTIME]).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
    // A copy's model joins the options when its runtime's list lacks it.
    const s = context('sessions');
    const odd = agentRecord('odd', 'agt_odd');
    odd.definition.model = { default: 'claude-custom-1', fallback: 'error' };
    s.ctx.snapshot = { ...s.ctx.snapshot, agents: [agentRecord('librarian'), odd] };
    const spec = launcherSpec(s.ctx);
    const options = (values: Record<string, unknown>): string[] => {
      const f = spec.fields.find((x) => x.key === 'model');
      const opts = f?.kind === 'select' ? (f.optionsFor?.(values) ?? f.options) : [];
      return opts.map((o) => o.value);
    };
    expect(options({ start_from: 'blank' })).toEqual(MODELS_BY_RUNTIME[DEFAULT_RUNTIME]);
    expect(options({ start_from: 'copy odd' })).toEqual([...(MODELS_BY_RUNTIME[DEFAULT_RUNTIME] ?? []), 'claude-custom-1']);
    expect(options({ start_from: 'copy librarian' })).toEqual(MODELS_BY_RUNTIME[DEFAULT_RUNTIME]);
  });

  it('derive suggests the name until it is edited; copy pre-fills and blank restores', () => {
    const { ctx } = context('sessions');
    const spec: FormSpec = launcherSpec(ctx);
    expect(spec.fields.map((f) => f.key)).toEqual(['task', 'name', 'start_from', 'model', 'skills', 'mcp', 'workspace', 'memory']);
    expect(spec.submit).toBe('Create and start');
    expect(spec.secondary?.label).toBe('Create only');
    const startFrom = spec.fields.find((f) => f.key === 'start_from');
    expect(startFrom?.kind === 'select' ? startFrom.options.map((o) => o.label) : []).toEqual(['blank', 'copy librarian']);
    const derive = spec.derive;
    if (derive === undefined) throw new Error('the launcher derives fields');
    expect(derive({ task: TASK }, 'task', new Set(['task']))).toMatchObject({ name: SLUG });
    // The taken names are the agents': `librarian` collides.
    expect(derive({ task: 'librarian' }, 'task', new Set(['task']))).toMatchObject({ name: 'librarian-2' });
    expect(derive({ task: TASK, name: 'mine' }, 'task', new Set(['task', 'name']))?.['name']).toBeUndefined();
    // A name cleared to empty is untouched again: the suggestion resumes.
    expect(derive({ task: TASK, name: '  ' }, 'task', new Set(['task', 'name']))).toMatchObject({ name: SLUG });
    expect(derive({ task: TASK, start_from: 'copy librarian' }, 'start_from', new Set(['start_from']))).toMatchObject({
      model: 'claude-sonnet-5-5',
      skills: [],
      mcp: [],
      memory: 'read-write',
      workspace: '',
    });
    const restored = derive({ start_from: 'blank', model: 'claude-opus-5-5', skills: ['x'] }, 'start_from', new Set(['start_from']));
    expect(restored).toMatchObject({ model: 'claude-sonnet-5-5', skills: [], mcp: [], memory: 'read-write', workspace: '' });
  });

  it('run: Create and start creates then starts; a start failure locks the agent fields and retries only the session', async () => {
    const s = context('sessions');
    const form = { state: {} as Record<string, unknown>, update: vi.fn() };
    s.ctx.form = form;
    const values = { task: 'tidy', name: 'tidy', start_from: 'blank', model: 'claude-sonnet-5-5', skills: [], mcp: [], memory: 'read-write', workspace: '/ws' };
    s.model.createSession.mockRejectedValueOnce(new AndoError('E_VALIDATION', 'boom'));
    const launch = findAction('agents.new');
    await expect(launch.run(s.ctx, values)).rejects.toThrow('boom');
    expect(s.model.request).toHaveBeenCalledTimes(1);
    expect(s.model.request).toHaveBeenCalledWith('agent.create', { definition: expect.objectContaining({ name: 'tidy', system_prompt: 'tidy' }) });
    expect(form.update).toHaveBeenCalledOnce();
    const change = form.update.mock.calls[0]?.[0] as (spec: FormSpec) => FormSpec;
    const after = change(launcherSpec(s.ctx));
    expect(after.title).toBe('agent tidy created · start failed');
    expect(after.fields.filter((f) => f.locked === true).map((f) => f.key)).toEqual(['name', 'start_from', 'model', 'skills', 'mcp', 'memory']);
    await launch.run(s.ctx, { ...values, name: 'edited' });
    expect(s.model.request).toHaveBeenCalledTimes(1);
    expect(s.model.createSession).toHaveBeenLastCalledWith({ agent: 'tidy', task: 'tidy', workspace: '/ws' });
    // Starting needs a workspace: refused before anything is created.
    const t = context('sessions');
    t.ctx.form = { state: {}, update: vi.fn() };
    await expect(launch.run(t.ctx, { ...values, workspace: undefined })).rejects.toThrow(/workspace/);
    expect(t.model.request).not.toHaveBeenCalled();
    await launch.run(t.ctx, { ...values, workspace: undefined, __button: 'create' });
    expect(t.model.request).toHaveBeenCalledOnce();
    expect(t.model.createSession).not.toHaveBeenCalled();
  });
});

describe('MultiField', () => {
  const OPTIONS = [
    { value: 'ios-development', label: 'ios-development', hint: 'Swift and Xcode' },
    { value: 'note-taking', label: 'note-taking' },
  ];

  it('chips read without colour and fill the active chip with the accent colour', () => {
    const off = render(<MultiField label="skills" options={OPTIONS} value={['note-taking']} onChange={() => {}} focus={false} width={70} color={false} />);
    expect(off.lastFrame()).not.toMatch(ANSI);
    expect(off.lastFrame()).toContain('✓ note-taking');
    expect(off.lastFrame()).toMatch(/ {2}ios-development/);
    off.unmount();
    const on = render(<MultiField label="skills" options={OPTIONS} value={['note-taking']} onChange={() => {}} focus={false} width={70} color />);
    // Positive control: colour is on in this file; the on chip has the accent background.
    expect(on.lastFrame()).toContain(`\u001b[${bg(ACCENT)}`);
    on.unmount();
  });

  it('the highlighted chip shows its hint on one line, clipped to the field', () => {
    const hint = 'a very long description of the skill that would otherwise wrap into the sidebar column';
    const app = render(<MultiField label="skills" options={[{ value: 'x', label: 'x', hint }]} value={[]} onChange={() => {}} focus width={40} color={false} />);
    const lines = (app.lastFrame() ?? '').split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]?.length).toBeLessThanOrEqual(40);
    expect(lines[1]).toContain('…');
    app.unmount();
  });
});

describe('the launcher in ando ui', () => {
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
  const agents = async (): Promise<string[]> => (await json<AgentRecord[]>(['agent', 'list'])).map((a) => a.definition.name).sort();
  const sessions = () => json<SessionListItem[]>(['session', 'list']);
  const workspace = (): string => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return ws;
  };
  const mount = async () => {
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={false} columns={120} rows={40} onExit={() => {}} env={{}} />);
    unmount = app.unmount;
    await until(app, sidebarFocused('sessions'));
    return app;
  };
  const key = (app: Screen, k: string) => app.stdin.write(k);
  /** `N` on the Sessions sidebar opens the launcher (the accelerator lives in the agents group). */
  const openLauncher = async (app: Screen) => {
    key(app, 'N');
    await until(app, FORM_HINT);
    await until(app, '› New agent');
    await until(app, '› task');
  };
  /** Tab until the row labelled `label` has focus. */
  const tabTo = async (app: Screen, label: string) => {
    for (let i = 0; i < 12 && !frame(app).includes(`› ${label}`); i++) {
      const before = frame(app);
      key(app, TAB);
      await vi.waitFor(() => expect(frame(app)).not.toBe(before), WAIT);
    }
    await until(app, `› ${label}`);
  };
  const typeTask = async (app: Screen, task: string) => {
    key(app, task);
    await until(app, task);
  };

  beforeEach(async () => {
    h = await startHarness();
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(0);
    expect((await h.runCli(['skill', 'add', 'ios-development', '--path', IOS])).code).toBe(0);
    // Librarian with non-default guard rails (plan mode), so a copy visibly keeps them.
    const librarian = path.join(h.home.root, 'librarian.yaml');
    writeFileSync(librarian, readFileSync(LIBRARIAN, 'utf8').replace(/mode: ask/, 'mode: plan'));
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', librarian])).code).toBe(0);
    const docs = path.join(h.home.root, 'docs.yaml');
    writeFileSync(docs, 'schema_version: 1\ntype: stdio\ncommand: docs-mcp\n');
    expect((await h.runCli(['mcp', 'add', 'docs', '--from', docs])).code).toBe(0);
  });
  afterEach(async () => {
    unmount?.();
    unmount = undefined;
    await model?.stop();
    await h.close();
  });

  it('N on the sessions list (the bar\'s New agent) opens the launcher with a suggested name', { timeout: 20_000 }, async () => {
    const app = await mount();
    await until(app, '[N New agent]');
    key(app, 'N');
    await until(app, FORM_HINT);
    await until(app, '› New agent');
    await until(app, '› task');
    expect(frame(app)).toContain('[ Create and start ]  [ Create only ]  [ Cancel ]');
    await typeTask(app, TASK);
    await vi.waitFor(() => expect(lineFor(app, 'name')).toContain(SLUG), WAIT);
    // Editing the name stops the suggestion: the cursor lands at the end of the suggested text.
    key(app, TAB);
    await until(app, '› name');
    key(app, 'z');
    await vi.waitFor(() => expect(lineFor(app, 'name')).toContain(`${SLUG}z`), WAIT);
    key(app, SHIFT_TAB);
    await until(app, '› task');
    key(app, ' today');
    await until(app, `${TASK} today`);
    expect(lineFor(app, 'name')).toContain(`${SLUG}z`);
    expect(lineFor(app, 'name')).not.toContain('today');
    // Clearing the name hands it back to the suggestion: the next task edit re-suggests.
    key(app, TAB);
    await until(app, '› name');
    // One at a time: ink-text-input edits from its last rendered value.
    for (let i = 0; i < `${SLUG}z`.length; i++) {
      const before = lineFor(app, 'name');
      key(app, BACKSPACE);
      await vi.waitFor(() => expect(lineFor(app, 'name')).not.toBe(before), WAIT);
    }
    await vi.waitFor(() => expect(lineFor(app, 'name')).not.toContain(SLUG), WAIT);
    key(app, SHIFT_TAB);
    await until(app, '› task');
    key(app, ' tomorrow');
    await vi.waitFor(() => expect(lineFor(app, 'name')).toContain(SLUG), WAIT);
    expect(lineFor(app, 'name')).not.toContain(`${SLUG}z`);
  });

  it('copy pre-fills from the chosen agent', { timeout: 20_000 }, async () => {
    const app = await mount();
    await openLauncher(app);
    await typeTask(app, 'tidy notes');
    // Move the model off librarian's first, so the copy visibly sets it.
    await tabTo(app, 'model');
    expect(lineFor(app, 'model')).toContain('● claude-sonnet-5-5');
    key(app, RIGHT);
    await vi.waitFor(() => expect(lineFor(app, 'model')).toContain('● claude-opus-5-5'), WAIT);
    key(app, SHIFT_TAB);
    await until(app, '› from');
    // Unfocused, the skills field is one summary line: `N of M · chosen`.
    expect(lineFor(app, 'skills')).toContain('0 of 2');
    key(app, RIGHT);
    await vi.waitFor(() => expect(lineFor(app, 'from')).toContain('● copy librarian'), WAIT);
    await vi.waitFor(() => expect(lineFor(app, 'skills')).toContain('1 of 2 · note-taking'), WAIT);
    expect(lineFor(app, 'skills')).not.toContain('ios-development');
    expect(lineFor(app, 'model')).toContain('● claude-sonnet-5-5');
    expect(lineFor(app, 'memory')).toContain('● read-write');
    // Create only: the copy keeps librarian's prompt and permissions.
    for (let i = 0; i < 12 && !frame(app).includes('›[ Create only ]'); i++) {
      const before = frame(app);
      key(app, TAB);
      await vi.waitFor(() => expect(frame(app)).not.toBe(before), WAIT);
    }
    key(app, '\r');
    await vi.waitFor(async () => expect(await agents()).toEqual(['librarian', 'tidy-notes']), WAIT);
    const [source, copy] = await Promise.all([json<AgentRecord>(['agent', 'show', 'librarian']), json<AgentRecord>(['agent', 'show', 'tidy-notes'])]);
    expect(source.definition.permissions.mode).toBe('plan');
    expect(copy.definition.permissions).toEqual(source.definition.permissions);
    expect(copy.definition.system_prompt).toBe(source.definition.system_prompt);
    expect(copy.definition.description).toBe(source.definition.description);
    expect(copy.definition.skills).toEqual(['note-taking']);
  });

  it('Space toggles a chip; typing filters the chips', { timeout: 20_000 }, async () => {
    const app = await mount();
    await openLauncher(app);
    await typeTask(app, 'build the app');
    await tabTo(app, 'skills');
    expect(lineFor(app, 'skills')).toContain('ios-development');
    expect(lineFor(app, 'skills')).toContain('note-taking');
    key(app, 'ios');
    await vi.waitFor(() => expect(lineFor(app, 'skills')).toContain('/ios'), WAIT);
    expect(lineFor(app, 'skills')).toContain('ios-development');
    expect(lineFor(app, 'skills')).not.toContain('note-taking');
    key(app, ' ');
    await vi.waitFor(() => expect(lineFor(app, 'skills')).toContain('✓ ios-development'), WAIT);
    // The chip row carries no colour codes under color:false (the state is the ✓).
    const raw = (app.lastFrame() ?? '').split('\n').find((l) => l.includes('/ios')) ?? '';
    expect(raw).not.toMatch(ANSI);
    for (let i = 0; i < 3; i++) key(app, BACKSPACE);
    await vi.waitFor(() => expect(lineFor(app, 'skills')).toContain('note-taking'), WAIT);
    expect(lineFor(app, 'skills')).not.toContain('/ios');
    expect(lineFor(app, 'skills')).toContain('✓ ios-development');
    expect(lineFor(app, 'skills')).not.toContain('✓ note-taking');
  });

  it('Create and start creates the agent and selects its first session', { timeout: 20_000 }, async () => {
    const app = await mount();
    await openLauncher(app);
    await typeTask(app, TASK);
    await tabTo(app, 'skills');
    key(app, 'note');
    await vi.waitFor(() => expect(lineFor(app, 'skills')).toContain('/note'), WAIT);
    key(app, ' ');
    await vi.waitFor(() => expect(lineFor(app, 'skills')).toContain('✓ note-taking'), WAIT);
    await tabTo(app, 'mcp');
    key(app, ' ');
    await vi.waitFor(() => expect(lineFor(app, 'mcp')).toContain('✓ docs'), WAIT);
    await tabTo(app, 'workspace');
    const ws = workspace();
    key(app, ws);
    await until(app, ws.slice(-12));
    await tabTo(app, 'memory');
    // Enter on the last field submits with the primary button.
    key(app, '\r');
    await vi.waitFor(async () => expect(await agents()).toEqual(['librarian', SLUG]), WAIT);
    const shown = await json<AgentRecord>(['agent', 'show', SLUG]);
    expect(shown.definition).toMatchObject({
      name: SLUG,
      system_prompt: TASK,
      runtime: 'claude-code',
      model: { default: 'claude-sonnet-5-5' },
      skills: ['note-taking'],
      mcp_servers: ['docs'],
      memory: { access: 'read-write' },
      workspace: { default: ws, allow_shared: false },
    });
    await vi.waitFor(async () => expect((await sessions()).map((s) => s.agent_name)).toEqual([SLUG]), WAIT);
    const [created] = await sessions();
    expect(created?.workspace).toBe(ws);
    await vi.waitFor(() => expect(model.getSnapshot().selected.sessions).toBe(created?.id), WAIT);
    expect(model.getSnapshot().tab).toBe('sessions');
    await gone(app, FORM_HINT);
  });

  it('Create only creates the agent without a session', { timeout: 20_000 }, async () => {
    const app = await mount();
    await openLauncher(app);
    await typeTask(app, 'triage the inbox');
    await vi.waitFor(() => expect(lineFor(app, 'name')).toContain('triage-inbox'), WAIT);
    // Shift-Tab from the first field wraps to Cancel, then Create only.
    key(app, SHIFT_TAB);
    await until(app, '›[ Cancel ]');
    key(app, SHIFT_TAB);
    await until(app, '›[ Create only ]');
    key(app, '\r');
    await vi.waitFor(async () => expect(await agents()).toEqual(['librarian', 'triage-inbox']), WAIT);
    await gone(app, FORM_HINT);
    await until(app, 'created agent triage-inbox');
    expect(await sessions()).toHaveLength(0);
    const shown = await json<AgentRecord>(['agent', 'show', 'triage-inbox']);
    expect(shown.definition.system_prompt).toBe('triage the inbox');
    expect(shown.definition.workspace).toEqual({ allow_shared: false });
  });

  it('at 80×24 the form windows its fields around the focus; the buttons and a server error stay visible', { timeout: 30_000 }, async () => {
    // 18 skills with long names (one chip per line when expanded) and 4 MCP servers.
    for (let i = 1; i <= 16; i++) {
      const name = `release-notes-writer-${String(i).padStart(2, '0')}`;
      const dir = path.join(h.home.root, 'skills-src', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: writes release notes, part ${i}\n---\n\n# ${name}\n`);
      expect((await h.runCli(['skill', 'add', name, '--path', dir])).code).toBe(0);
    }
    for (const name of ['search', 'tickets', 'calendar']) {
      const file = path.join(h.home.root, `${name}.yaml`);
      writeFileSync(file, `schema_version: 1\ntype: stdio\ncommand: ${name}-mcp\n`);
      expect((await h.runCli(['mcp', 'add', name, '--from', file])).code).toBe(0);
    }
    model = new TuiModel({ home: h.home, ...OPTS });
    await model.start();
    const app = render(<TuiApp model={model} color={false} columns={80} rows={24} onExit={() => {}} env={{}} />);
    unmount = app.unmount;
    await until(app, sidebarFocused('sessions'));
    await vi.waitFor(() => expect(model.getSnapshot().skills).toHaveLength(18), WAIT);
    await openLauncher(app);
    // The body is 19 rows: the header, the ticker and the footer take the rest.
    const BODY_END = 19;
    const visible = (text: string | RegExp): boolean => {
      const at = lineOf(app, text);
      return at >= 0 && at <= BODY_END;
    };
    expect(visible('[ Create and start ]')).toBe(true);
    // Unfocused multi fields are one line each: `N of M`.
    expect(lineFor(app, 'skills')).toContain('0 of 18');
    expect(lineFor(app, 'mcp')).toContain('0 of 4');
    // A tall task (it wraps over many lines).
    const task = 'write the release notes for the next version of the app '.repeat(8).trim();
    key(app, task);
    await until(app, 'next version');
    await tabTo(app, 'skills');
    // 18 chips, one per line: the fields above are windowed out, the buttons stay.
    expect(lineOf(app, row('task'))).toBe(-1);
    expect(visible('[ Create and start ]')).toBe(true);
    // The long placeholder squeezes the label (`› workspac`). `~` is the home directory (it exists).
    await tabTo(app, 'workspac');
    key(app, '~');
    await vi.waitFor(() => expect(lineFor(app, 'workspace')).toMatch(/workspace +~/), WAIT);
    // The last field: the tall task is windowed out, the fields before the focus and the buttons are visible.
    await tabTo(app, 'memory');
    expect(lineOf(app, row('task'))).toBe(-1);
    expect(visible(row('workspace'))).toBe(true);
    expect(visible(row('name'))).toBe(true);
    expect(visible('[ Create and start ]')).toBe(true);
    // A server error after submit shows under the buttons, inside the pane.
    vi.spyOn(model, 'createSession').mockRejectedValueOnce(new AndoError('E_VALIDATION', 'boom'));
    key(app, '\r');
    await until(app, 'E_VALIDATION: boom');
    expect(visible('E_VALIDATION: boom')).toBe(true);
    expect(lineOf(app, 'E_VALIDATION: boom')).toBeGreaterThan(lineOf(app, '[ Create and start ]'));
    expect(visible('[ Create and start ]')).toBe(true);
  });

  it('Review Focus 5: a start failure keeps the created agent and retries only the session', { timeout: 20_000 }, async () => {
    const app = await mount();
    const spy = vi.spyOn(model, 'createSession').mockRejectedValueOnce(new AndoError('E_VALIDATION', 'boom'));
    await openLauncher(app);
    await typeTask(app, TASK);
    await tabTo(app, 'workspace');
    const ws = workspace();
    key(app, ws);
    await until(app, ws.slice(-12));
    await tabTo(app, 'memory');
    key(app, '\r');
    await until(app, `agent ${SLUG} created · start failed`);
    await until(app, 'E_VALIDATION: boom');
    expect(lineOf(app, 'E_VALIDATION: boom')).toBeGreaterThan(lineOf(app, '[ Create and start ]'));
    expect(frame(app)).toContain(FORM_HINT);
    expect(await agents()).toEqual(['librarian', SLUG]);
    expect(await sessions()).toHaveLength(0);
    // The agent's fields are locked: Tab skips them (task, then workspace).
    expect(lineFor(app, 'name')).toContain(SLUG);
    await tabTo(app, 'task');
    key(app, TAB);
    // The long path squeezes the label (`› workspac`).
    await until(app, '› workspac');
    // Submit again: only the session is created.
    key(app, TAB);
    await until(app, '›[ Create and start ]');
    key(app, '\r');
    await vi.waitFor(async () => expect((await sessions()).map((s) => s.agent_name)).toEqual([SLUG]), WAIT);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(await agents()).toEqual(['librarian', SLUG]);
    await gone(app, FORM_HINT);
  });
});
