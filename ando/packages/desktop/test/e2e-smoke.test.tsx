// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { screen, waitFor, within } from '@testing-library/react';
import type { AgentDefinition } from '@ando/protocol';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PARITY } from '../src/actions/parity.js';
import { DesktopModel } from '../src/model/model.js';
import { renderApp } from './helpers/render.js';
import { type StubNative, stubNative } from './helpers/stub-native.js';
import { type FakeSupervisor, startFakeSupervisor } from './helpers/supervisor.js';

/*
 * The end-to-end smoke (Phase 3): the real App over the real `DesktopModel`, connected through the Node transport to
 * an in-process supervisor on a scratch home with the fake runtime. The tests run in order and share the supervisor,
 * the model and one agent with one session (the earlier tests make what the later ones use); each renders the App
 * afresh (RTL unmounts it after every test) and drives it only through what is on screen.
 */

const PERMISSION_SCRIPT = 'fake: wait_ms 300 | delta hello | permission Bash {"command":"ls"}';
const QUESTION_SCRIPT =
  'fake: question {"questions":[{"question":"Which folder?","header":"Folder","multiSelect":false,"options":[{"label":"notes","description":""},{"label":"daily","description":""}]}]}';
const NEW_MODEL = 'claude-opus-5-5';
const WAIT = { timeout: 5000 };
// A path, not a `URL`: under jsdom the global `URL` is jsdom's, which `node:fs` does not take.
const COMMANDS_MD = path.resolve(import.meta.dirname, '../../../docs/commands.md');

const stats = (): string => document.querySelector('.stats')?.textContent ?? '';
const strip = (): string => document.querySelector('.strip__right')?.textContent ?? '';
const grid = (name: string): HTMLElement => screen.getByRole('grid', { name });
const bodyRows = (name: string): HTMLElement[] => within(grid(name)).getAllByRole('row').slice(1);
const cells = (row: HTMLElement): string[] => within(row).getAllByRole('cell').map((c) => c.textContent ?? '');
/** The one session's row on the Sessions tab. */
const sessionRow = (): HTMLElement => {
  const rows = bodyRows('Sessions');
  expect(rows).toHaveLength(1);
  return rows[0]!;
};
const stateOf = (row: HTMLElement): string => cells(row)[1] ?? '';
const tab = (name: string | RegExp): HTMLElement => within(screen.getByRole('tablist', { name: 'Tabs' })).getByRole('tab', { name });
const connection = (): string => document.querySelector('.topbar .connection')?.textContent ?? '';
const logText = (): string => screen.getByRole('log', { name: 'Session log' }).textContent ?? '';

/** The markdown table under `### Where is ando X in the desktop app`: each row's first two cells, unquoted. */
function parityTable(md: string): Array<{ command: string; kind: string }> {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /^### Where is `?ando X`? in the desktop app/.test(l));
  if (start < 0) throw new Error('no "Where is ando X in the desktop app" section in docs/commands.md');
  const rows: Array<{ command: string; kind: string }> = [];
  let inTable = false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('#')) break;
    if (!line.startsWith('|')) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    const [command = '', kind = ''] = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim().replace(/^`|`$/g, ''));
    if (command === 'CLI command' || /^-+$/.test(command)) continue;
    rows.push({ command, kind });
  }
  return rows;
}

describe('desktop end to end (in-process supervisor, fake runtime)', { timeout: 20_000 }, () => {
  let f: FakeSupervisor;
  let native: StubNative;
  let model: DesktopModel;
  /** The id of the launcher's agent (`say-hi`), set by the second test. */
  let agentId = '';
  const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  let previousActEnv: boolean | undefined;

  const render = () => renderApp(model, { native });

  beforeAll(async () => {
    // The real model pushes snapshots from socket callbacks, outside any act(); RTL's own act() and async utils
    // still wrap what they drive (they turn the act environment on for their duration).
    previousActEnv = actEnv.IS_REACT_ACT_ENVIRONMENT;
    actEnv.IS_REACT_ACT_ENVIRONMENT = false;
    f = await startFakeSupervisor();
    native = stubNative({ home: f.home.root, socketPath: f.home.socketPath(), restart: () => f.restart(), folder: f.ws });
    model = new DesktopModel({ native, home: f.home.root, reloadDebounceMs: 20, selectDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [50] });
    await model.start();
  });

  afterAll(async () => {
    await model.stop();
    await f.close();
    window.localStorage.clear();
    actEnv.IS_REACT_ACT_ENVIRONMENT = previousActEnv;
  });

  it('opens connected on the Overview with zero counts and the supervisor version in the strip', async () => {
    render();
    expect(tab('Overview').getAttribute('aria-selected')).toBe('true');
    expect(connection()).toBe('● connected');
    expect(stats()).toBe('0 running · 0 need you · 0 agents · $0.00 today');
    expect(strip()).toMatch(/^supervisor vtest · .+ · 1 client$/);
    expect(screen.getByText('nothing needs you')).toBeTruthy();
  });

  it('New agent from the palette creates an agent and its first session, which appears idle in the Sessions table', async () => {
    const { user } = render();
    expect(tab('Overview').getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Meta>}k{/Meta}');
    const palette = screen.getByRole('dialog', { name: 'Everything' });
    await user.type(within(palette).getByRole('combobox'), 'new agent');
    const entry = within(palette)
      .getAllByRole('option')
      .find((o) => o.querySelector('.palette__label')?.textContent === 'New agent');
    expect(entry).toBeDefined();
    await user.click(entry!);

    const sheet = await screen.findByRole('dialog', { name: 'New agent' });
    await user.type(within(sheet).getByLabelText('Task'), 'say hi');
    expect((within(sheet).getByLabelText('Name') as HTMLInputElement).value).toBe('say-hi');
    await user.selectOptions(within(sheet).getByLabelText('Harness'), 'fake');
    await user.click(within(sheet).getByRole('button', { name: 'Choose folder…' }));
    await waitFor(() => expect((within(sheet).getByLabelText('Workspace') as HTMLInputElement).value).toBe(f.ws));
    await user.click(within(sheet).getByRole('button', { name: 'Create and start' }));

    await waitFor(() => expect(tab('Sessions').getAttribute('aria-selected')).toBe('true'), WAIT);
    expect(screen.queryByRole('dialog', { name: 'New agent' })).toBeNull();
    await waitFor(() => expect(cells(sessionRow()).slice(0, 3)).toEqual(['say-hi', 'idle', expect.stringMatching(/^say hi/)]), WAIT);
    expect(sessionRow().getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(stats()).toBe('0 running · 0 need you · 1 agent · $0.00 today'), WAIT);
    agentId = model.getSnapshot().agents.find((a) => a.definition.name === 'say-hi')?.id ?? '';
    expect(agentId).toMatch(/^ag_/);
    expect(native.calls['pickFolder']).toHaveLength(1);
  });

  it('sending a fake script makes the row running (live dot, moving ribbon), then waiting with a needs-you row, the top bar count and the Inbox badge', async () => {
    const { user } = render();
    expect(tab('Sessions').getAttribute('aria-selected')).toBe('true');
    const composer = screen.getByRole('textbox', { name: 'Message' });
    await user.click(composer);
    await user.paste(PERMISSION_SCRIPT);
    await user.keyboard('{Enter}');

    // One waitFor: the running window (wait_ms 300) closes when the permission arrives, so every running check is
    // taken from the same render.
    await waitFor(() => {
      expect(stateOf(sessionRow())).toBe('running');
      expect(sessionRow().querySelector('.dot.state-running.pulse.is-live')).not.toBeNull();
      expect(document.querySelector('.session-detail .ribbon')?.classList.contains('is-live')).toBe(true);
      expect(stats()).toMatch(/^1 running · /);
    }, WAIT);

    await waitFor(() => expect(stateOf(sessionRow())).toBe('waiting'), WAIT);
    await waitFor(() => expect(stats()).toBe('1 running · 1 need you · 1 agent · $0.00 today'), WAIT);
    expect(document.querySelector('.session-detail .ribbon')?.classList.contains('is-live')).toBe(false);
    expect(within(tab(/Inbox/)).getByText('1').className).toContain('state-waiting');
    expect(screen.getByRole('group', { name: 'permission · Bash' }).textContent).toContain('ls');

    await user.click(tab('Overview'));
    const needs = await screen.findByRole('grid', { name: 'Needs you' });
    const rows = within(needs).getAllByRole('row');
    expect(rows).toHaveLength(1);
    expect(cells(rows[0]!).slice(0, 3)).toEqual(['say-hi', 'permission', 'Bash ls · say hi']);
  });

  it('Allow on the needs-you row resolves the request; the log shows hello and ■ turn success; the row goes idle and the feed shows the turn', async () => {
    const { user } = render();
    const needs = screen.getByRole('grid', { name: 'Needs you' });
    await user.click(within(needs).getByRole('button', { name: 'Allow' }));

    await screen.findByText('nothing needs you', undefined, WAIT);
    await waitFor(() => expect(stats()).toBe('0 running · 0 need you · 1 agent · $0.00 today'), WAIT);
    expect(within(tab(/Inbox/)).queryByText('1')).toBeNull();
    const feed = await screen.findByRole('table', { name: 'Live activity' });
    await waitFor(() => expect(feed.textContent).toContain('■ turn success'), WAIT);

    await user.click(tab('Sessions'));
    await waitFor(() => expect(stateOf(sessionRow())).toBe('idle'), WAIT);
    await waitFor(() => expect(logText()).toContain('hello'), WAIT);
    expect(logText()).toContain('■ turn success');
    expect(screen.queryByRole('group', { name: 'permission · Bash' })).toBeNull();
  });

  it('a question script shows the question card; answering by option label resolves it', async () => {
    const { user } = render();
    const composer = screen.getByRole('textbox', { name: 'Message' });
    await user.click(composer);
    await user.paste(QUESTION_SCRIPT);
    await user.keyboard('{Enter}');

    const card = await screen.findByRole('group', { name: 'question' }, WAIT);
    expect(within(card).getByRole('radiogroup', { name: 'Which folder?' })).toBeTruthy();
    await waitFor(() => expect(stats()).toMatch(/· 1 need you ·/), WAIT);
    const answer = within(card).getByRole('button', { name: 'Answer' }) as HTMLButtonElement;
    expect(answer.disabled).toBe(true);
    await user.click(within(card).getByRole('radio', { name: 'daily' }));
    expect(answer.disabled).toBe(false);
    await user.click(answer);

    await waitFor(() => expect(screen.queryByRole('group', { name: 'question' })).toBeNull(), WAIT);
    await waitFor(() => expect(stats()).toBe('0 running · 0 need you · 1 agent · $0.00 today'), WAIT);
    await waitFor(() => expect(stateOf(sessionRow())).toBe('idle'), WAIT);
    expect(model.getSnapshot().inbox).toEqual([]);
    // The fake runtime echoes the response it got into the turn's message: the label, keyed by the question text.
    await waitFor(() => expect(logText()).toContain('[answered] {"Which folder?":"daily"}'), WAIT);
    expect(logText()).not.toContain('[answered] {"Which folder?":"notes"}');
  });

  it('the Agents form changes the model, saves, and the YAML sub-tab shows the new model while every other field is unchanged on disk', async () => {
    const file = path.join(f.home.agents, agentId, 'agent.yaml');
    const before = parse(readFileSync(file, 'utf8')) as AgentDefinition;
    expect(before.model.default).not.toBe(NEW_MODEL);

    const { user } = render();
    await user.click(tab('Agents'));
    await user.click(within(grid('Agents')).getByRole('row', { name: /say-hi/ }));
    const form = await screen.findByRole('form', { name: 'Agent say-hi' });
    const modelInput = within(form).getByLabelText('Model') as HTMLInputElement;
    expect(modelInput.value).toBe(before.model.default);
    await user.clear(modelInput);
    await user.type(modelInput, NEW_MODEL);
    expect(within(form).getByText('unsaved: model')).toBeTruthy();
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).queryByText(/^unsaved:/)).toBeNull(), WAIT);

    await user.click(within(screen.getByRole('tablist', { name: 'Agent details' })).getByRole('tab', { name: 'YAML' }));
    const yaml = within(screen.getByRole('tabpanel', { name: 'YAML' })).getByText((_, el) => el?.tagName === 'PRE');
    await waitFor(() => expect(yaml.textContent).toContain(`default: ${NEW_MODEL}`), WAIT);

    const after = parse(readFileSync(file, 'utf8')) as AgentDefinition;
    expect(after).toEqual({ ...before, model: { ...before.model, default: NEW_MODEL } });
  });

  it('the Server tab saves max_concurrent_sessions 5 to config.yaml and shows restart to apply', async () => {
    const before = parse(readFileSync(f.home.configPath, 'utf8')) as Record<string, unknown>;
    expect(before['max_concurrent_sessions']).not.toBe(5);

    const { user } = render();
    await user.click(tab('Server'));
    const config = screen.getByRole('region', { name: 'Config' });
    const max = (await within(config).findByLabelText('Max concurrent sessions', undefined, WAIT)) as HTMLInputElement;
    expect(within(config).queryByText('restart to apply')).toBeNull();
    await user.clear(max);
    await user.type(max, '5');
    await user.click(within(config).getByRole('button', { name: 'Save' }));

    await within(config).findByText('restart to apply', undefined, WAIT);
    expect(within(config).getByRole('button', { name: 'Restart supervisor' })).toBeTruthy();
    const after = parse(readFileSync(f.home.configPath, 'utf8')) as Record<string, unknown>;
    expect(after).toEqual({ ...before, max_concurrent_sessions: 5 });
  });

  it('right-click › Stop session asks and stops; Delete session… then removes the row', async () => {
    const { user } = render();
    await user.click(tab('Sessions'));
    const id = model.getSnapshot().selected.sessions;
    expect(id).toMatch(/^ses_/);

    await user.pointer({ keys: '[MouseRight]', target: sessionRow() });
    let menu = screen.getByRole('menu');
    await user.click(within(menu).getByRole('menuitem', { name: /Stop session/ }));
    expect(menu.querySelector('.menu-confirm')?.textContent).toBe("Stop say-hi's session?  [Enter] yes  [Esc] no");
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('menu')).toBeNull();
    await waitFor(() => expect(document.querySelector('.session-title__meta')?.textContent).toContain('stopped'), WAIT);

    await user.pointer({ keys: '[MouseRight]', target: sessionRow() });
    menu = screen.getByRole('menu');
    await user.click(within(menu).getByRole('menuitem', { name: /Delete session…/ }));
    expect(menu.querySelector('.menu-confirm')?.textContent).toBe(`Delete say-hi's session ${id}? Its log and turns are removed.  [Enter] yes  [Esc] no`);
    await user.keyboard('{Enter}');
    await screen.findByText('no sessions', undefined, WAIT);
    expect(model.getSnapshot().allSessions).toEqual([]);
  });

  it('closing the supervisor shows supervisor not running; Start supervisor reconnects', async () => {
    const { user } = render();
    await user.click(tab('Overview'));
    await f.sup.close();

    const region = await screen.findByRole('region', { name: 'Not connected' }, WAIT);
    await within(region).findByText('supervisor not running', undefined, WAIT);
    expect(connection()).toBe('○ supervisor not running');
    await user.click(within(region).getByRole('button', { name: 'Start supervisor' }));

    await waitFor(() => expect(connection()).toBe('● connected'), WAIT);
    expect(screen.queryByRole('region', { name: 'Not connected' })).toBeNull();
    expect(native.calls['startSupervisor']).toEqual([[f.home.root]]);
    await waitFor(() => expect(stats()).toBe('0 running · 0 need you · 1 agent · $0.00 today'), WAIT);
    expect(screen.getByRole('grid', { name: 'Agents' }).textContent).toContain('say-hi');
  });

  it('the parity table in docs/commands.md matches PARITY', () => {
    const rows = parityTable(readFileSync(COMMANDS_MD, 'utf8'));
    expect(rows.map((r) => r.command)).toEqual(Object.keys(PARITY));
    expect(rows.map((r) => r.kind)).toEqual(Object.values(PARITY).map((p) => p.kind));
  });
});
