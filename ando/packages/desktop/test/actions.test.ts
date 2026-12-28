import { AndoError, type ExecutionState, ExecutionStateSchema, type SessionAction, TRANSITIONS } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  type Action,
  type ActionContext,
  type Group,
  actionsFor,
  enabledOf,
  findAction,
  keyFor,
  labelOf,
  menuFor,
  paletteFor,
  runAction,
  stripFor,
  tabGroup,
} from '../src/actions/registry.js';
import { splitArgs } from '../src/actions/common.js';
import { TABS, type Tab } from '../src/model/snapshot.js';
import { context } from './helpers/action-context.js';
import { AGENT, AGENT_ID, REQUEST_ID, SESSION_ID, inputRequest, sessionItem, snapshot } from './helpers/fixtures.js';

const ids = (list: Action[]): string[] => list.map((a) => a.id);
const labels = (ctx: ActionContext, list: Action[]): string[] => list.map((a) => labelOf(a, ctx));

/** Every tab, connected and not, each session state, with a pending permission or question or none. */
function sweep(): ActionContext[] {
  const out: ActionContext[] = [];
  for (const tab of TABS)
    for (const disconnected of [false, true])
      for (const state of ExecutionStateSchema.options)
        for (const pending of [0, 1])
          for (const kind of ['permission', 'question'] as const) out.push(context(tab, { state, pending, kind, disconnected }).ctx);
  return out;
}

describe('the action registry', () => {
  it('ids are unique and every key is unique within its group plus ui', () => {
    expect(new Set(ids([...ACTIONS])).size).toBe(ACTIONS.length);
    // ui keys never collide with a group's key: they are live on every tab.
    const uiKeys = new Set(ACTIONS.filter((a) => a.group === 'ui' && a.key !== undefined).map((a) => a.key));
    for (const a of ACTIONS) if (a.group !== 'ui' && a.key !== undefined) expect(uiKeys.has(a.key), `${a.id} ${a.key}`).toBe(false);
    // Within a group, two actions may share a key only when they never apply together (inbox.allow / inbox.answer).
    const groups: Group[] = ['session', 'agent', 'inbox', 'skill', 'mcp', 'memory', 'server', 'ui'];
    for (const ctx of sweep())
      for (const g of groups) {
        const keys = actionsFor(ctx, g).flatMap((a) => (a.key === undefined ? [] : [a.key]));
        expect(new Set(keys).size, `${g} on ${ctx.tab}: ${keys.join(' ')}`).toBe(keys.length);
      }
    expect(findAction('inbox.allow').key).toBe(findAction('inbox.answer').key);
  });

  it('session menu on a running session lists Open, Send a message, Interrupt turn, Stop session, Resume, Complete task, Reopen task | Go to agent, Copy session id, Show info | Delete session… in sections', () => {
    const { ctx } = context('sessions', { state: 'running' });
    expect(menuFor(ctx, 'session').map((section) => labels(ctx, section))).toEqual([
      ['Open', 'Send a message', 'Interrupt turn', 'Stop session', 'Resume', 'Complete task', 'Reopen task'],
      [`Go to agent · ${AGENT}`, 'Copy session id', 'Show info'],
      ['Delete session…'],
    ]);
    // The Overview's session rows get the same menu.
    const overview = context('overview', { state: 'running' }, { ...snapshot('overview'), selected: { ...snapshot('overview').selected, overview: SESSION_ID } }).ctx;
    expect(menuFor(overview, 'session').map((s) => ids(s))).toEqual(menuFor(ctx, 'session').map((s) => ids(s)));
  });

  it('Answer pending input applies only with pending inputs and ranks first in the strip', () => {
    expect(findAction('sessions.answer').applies(context('sessions', { state: 'running' }).ctx)).toBe(false);
    const { ctx } = context('sessions', { state: 'waiting_for_input', pending: 1 });
    expect(findAction('sessions.answer').applies(ctx)).toBe(true);
    expect(stripFor(ctx)[0]?.id).toBe('sessions.answer');
    expect(menuFor(ctx, 'session')[0]?.[0]?.id).toBe('sessions.answer');
  });

  it('interrupt is enabled only where TRANSITIONS allows it; the reason reads "no turn is running"', () => {
    const interrupt = findAction('sessions.interrupt');
    for (const state of ExecutionStateSchema.options) {
      const ctx = context('sessions', { state }).ctx;
      expect(enabledOf(interrupt, ctx), state).toBe(TRANSITIONS[state].interrupt === undefined ? 'no turn is running' : true);
    }
    const gates: Array<[string, SessionAction]> = [
      ['sessions.stop', 'stop'],
      ['sessions.resume', 'resume'],
    ];
    for (const state of ExecutionStateSchema.options)
      for (const [id, action] of gates) expect(enabledOf(findAction(id), context('sessions', { state }).ctx) === true, `${id} from ${state}`).toBe(TRANSITIONS[state][action] !== undefined);
  });

  it('delete is disabled while running or waiting with "stop the session first"', () => {
    const del = findAction('sessions.delete');
    const on = (state: ExecutionState): true | string => enabledOf(del, context('sessions', { state }).ctx);
    expect(on('running')).toBe('stop the session first');
    expect(on('waiting_for_input')).toBe('stop the session first');
    expect(on('stopped')).toBe(true);
    expect(on('idle')).toBe(true);
    expect(del.danger).toBe(true);
    expect(del.confirm?.(context('sessions', { state: 'stopped' }).ctx)).toMatch(/^Delete librarian's session/);
    // The agent cannot be deleted while one of its sessions runs or waits.
    expect(enabledOf(findAction('agents.delete'), context('agents', { state: 'running' }).ctx)).toBe('stop its running sessions first');
    expect(enabledOf(findAction('agents.delete'), context('agents', { state: 'stopped' }).ctx)).toBe(true);
  });

  it('the strip shows at most five, ranked', () => {
    expect(ids(stripFor(context('sessions', { state: 'waiting_for_input', pending: 1 }).ctx))).toEqual([
      'sessions.answer',
      'sessions.open',
      'sessions.send',
      'sessions.interrupt',
      'sessions.stop',
    ]);
    expect(ids(stripFor(context('inbox', { state: 'waiting_for_input', pending: 1 }).ctx))).toEqual(['inbox.allow', 'inbox.deny', 'inbox.openSession']);
    expect(ids(stripFor(context('agents').ctx))).toEqual(['agents.newSession', 'agents.new']);
    expect(ids(stripFor(context('sessions', { disconnected: true }).ctx))).toEqual(['server.start', 'server.reconnect']);
    expect(ids(stripFor(context('server').ctx))).toEqual(['server.refresh', 'server.restart', 'server.stop']);
    for (const ctx of sweep()) {
      const strip = stripFor(ctx);
      expect(strip.length).toBeLessThanOrEqual(5);
      const ranks = strip.map((a) => a.strip ?? Number.NaN);
      expect(ranks).toEqual([...ranks].sort((x, y) => x - y));
      // Only the live group's actions: the Inbox tab's strip never carries the request's session actions.
      for (const a of strip) expect(a.group).toBe(ctx.snapshot.connection.status === 'connected' ? tabGroup(ctx.tab) : 'server');
    }
  });

  it('keyFor: a fires sessions.answer on the Sessions tab with a pending input; i is null while disconnected; Mod+K is ui.palette everywhere', () => {
    expect(keyFor(context('sessions', { state: 'waiting_for_input', pending: 1 }).ctx, 'a')?.id).toBe('sessions.answer');
    expect(keyFor(context('sessions', { state: 'running' }).ctx, 'a')).toBeNull();
    expect(keyFor(context('sessions', { state: 'running' }).ctx, 'i')?.id).toBe('sessions.interrupt');
    // Disabled: an idle session has no turn to interrupt.
    expect(keyFor(context('sessions', { state: 'idle' }).ctx, 'i')).toBeNull();
    expect(keyFor(context('sessions', { state: 'running', disconnected: true }).ctx, 'i')).toBeNull();
    // Another group's key does not fire: the Inbox's `a` is its own, `x` (stop) is the session group's.
    expect(keyFor(context('inbox', { state: 'waiting_for_input', pending: 1 }).ctx, 'a')?.id).toBe('inbox.allow');
    expect(keyFor(context('inbox', { state: 'waiting_for_input', pending: 1, kind: 'question' }).ctx, 'a')?.id).toBe('inbox.answer');
    expect(keyFor(context('inbox', { state: 'waiting_for_input', pending: 1 }).ctx, 'x')).toBeNull();
    for (const tab of TABS)
      for (const disconnected of [false, true]) expect(keyFor(context(tab, { disconnected }).ctx, 'Mod+K')?.id, tab).toBe('ui.palette');
    TABS.forEach((tab, i) => expect(keyFor(context('overview').ctx, `Mod+${i + 1}`)?.id).toBe(`ui.tab.${tab}`));
    expect(keyFor(context('agents').ctx, 'Mod+Shift+N')?.id).toBe('agents.new');
    expect(keyFor(context('skills').ctx, 'Mod+N')?.id).toBe('skills.add');
    expect(keyFor(context('sessions').ctx, 'Mod+N')?.id).toBe('sessions.new');
  });

  it('the Overview is live for the session and agent groups: the palette and Mod+Shift+N reach New agent there, not on Sessions', () => {
    const overview = context('overview').ctx;
    expect(overview.selected).toBeNull();
    expect(paletteFor(overview).map((e) => e.id)).toContain('agents.new');
    expect(keyFor(overview, 'Mod+Shift+N')?.id).toBe('agents.new');
    expect(keyFor(overview, 'Mod+N')?.id).toBe('sessions.new');
    const sessions = context('sessions').ctx;
    expect(paletteFor(sessions).map((e) => e.id)).not.toContain('agents.new');
    expect(keyFor(sessions, 'Mod+Shift+N')).toBeNull();
    // With a session row or an agent row selected, the two groups' applicable keys never collide.
    const base = snapshot('overview');
    for (const id of [SESSION_ID, AGENT_ID]) {
      const ctx = context('overview', {}, { ...base, selected: { ...base.selected, overview: id } }).ctx;
      const keys = [...actionsFor(ctx, 'session'), ...actionsFor(ctx, 'agent')].flatMap((x) => (x.key === undefined ? [] : [x.key]));
      expect(new Set(keys).size, `${id}: ${keys.join(' ')}`).toBe(keys.length);
    }
    expect(keyFor(context('overview', {}, { ...base, selected: { ...base.selected, overview: AGENT_ID } }).ctx, 'e')?.id).toBe('agents.editYaml');
  });

  it('the Overview strip keeps to the session group', () => {
    const none = stripFor(context('overview').ctx);
    expect(none.every((a) => a.group === 'session')).toBe(true);
    const base = snapshot('overview');
    const selected = context('overview', {}, { ...base, selected: { ...base.selected, overview: SESSION_ID } }).ctx;
    const strip = stripFor(selected);
    expect(strip.length).toBeGreaterThan(0);
    expect(strip.every((a) => a.group === 'session')).toBe(true);
  });

  it('while disconnected the live group is server: s is server.start, r is server.reconnect', () => {
    for (const tab of TABS) {
      const { ctx } = context(tab, { disconnected: true });
      expect(keyFor(ctx, 's')?.id, tab).toBe('server.start');
      expect(keyFor(ctx, 'r')?.id, tab).toBe('server.reconnect');
    }
    // Connected, `s` on the Sessions tab is Send a message and `r` is Resume (enabled on a stopped session).
    expect(keyFor(context('sessions', { state: 'stopped' }).ctx, 's')?.id).toBe('sessions.send');
    expect(keyFor(context('sessions', { state: 'stopped' }).ctx, 'r')?.id).toBe('sessions.resume');
    expect(keyFor(context('server').ctx, 's')).toBeNull();
  });

  it('paletteFor lists live actions and one Go to entry per session, agent and pending input', async () => {
    const snap = snapshot('sessions', { state: 'waiting_for_input', pending: 1 });
    const two = { ...snap, sessions: [...snap.sessions, sessionItem({ id: 'ses_2', task_objective: 'tidy the inbox', execution_state: 'idle' })] };
    const { ctx, ui } = context('sessions', {}, two);
    const entries = paletteFor(ctx);
    const byLabel = (l: string) => entries.find((e) => e.label === l);
    for (const a of ACTIONS.filter((x) => (x.group === 'session' || x.group === 'ui') && x.applies(ctx) && x.id !== 'ui.palette' && x.id !== 'ui.back'))
      expect(entries.map((e) => e.id), a.id).toContain(a.id);
    expect(entries.map((e) => e.id)).not.toContain('agents.clone');
    expect(entries.filter((e) => e.label.startsWith('Go to session · '))).toHaveLength(2);
    expect(byLabel(`Go to session · ${AGENT} · tidy the inbox`)).toBeDefined();
    expect(entries.filter((e) => e.label.startsWith('Go to agent · ') && e.id.startsWith('goto.'))).toHaveLength(1);
    expect(entries.filter((e) => e.label.startsWith('Go to request · '))).toEqual([expect.objectContaining({ label: `Go to request · ${AGENT} · Bash ls` })]);
    expect(byLabel('Stop session')?.key).toBe('x');
    // A disabled action stays listed with its reason.
    const idle = paletteFor(context('sessions', { state: 'idle' }).ctx);
    expect(idle.find((e) => e.id === 'sessions.interrupt')?.disabled).toBe('no turn is running');
    await byLabel(`Go to agent · ${AGENT}`)?.run();
    await entries.find((e) => e.label.startsWith('Go to request · '))?.run();
    expect(ui.goTo.mock.calls).toEqual([
      ['agents', AGENT_ID],
      ['inbox', REQUEST_ID],
    ]);
    // Disconnected: the server actions and ui only, no Go to rows.
    const off = paletteFor(context('sessions', { disconnected: true }).ctx).map((e) => e.id);
    expect(off).toContain('server.start');
    expect(off.some((id) => id.startsWith('goto.') || id.startsWith('sessions.'))).toBe(false);
  });

  it('copy id calls native.copyText and toasts "copied <id>"', async () => {
    const { ctx, ui } = context('sessions');
    await findAction('sessions.copyId').run(ctx);
    expect(ui.native.copyText).toHaveBeenCalledWith(SESSION_ID);
    expect(ui.toast).toHaveBeenCalledWith('ok', `copied ${SESSION_ID}`);
  });

  it('inbox.allowAlways responds with remember: true; inbox.deny with behavior deny', async () => {
    const { ctx, model } = context('inbox', { state: 'waiting_for_input', pending: 1 });
    await findAction('inbox.allowAlways').run(ctx);
    await findAction('inbox.deny').run(ctx);
    await findAction('inbox.denyMessage').run(ctx, { message: 'not that folder' });
    expect(model.respond.mock.calls).toEqual([
      [inputRequest(), { kind: 'permission', behavior: 'allow', remember: true }],
      [inputRequest(), { kind: 'permission', behavior: 'deny', remember: false }],
      [inputRequest(), { kind: 'permission', behavior: 'deny', message: 'not that folder', remember: false }],
    ]);
    expect(findAction('inbox.allow').applies(context('inbox', { pending: 1, kind: 'question' }).ctx)).toBe(false);
  });
});

describe('running actions', () => {
  it('runAction opens the form, asks before a confirm action, and runs a plain one', async () => {
    const { ctx, ui, model } = context('sessions', { state: 'running' });
    await runAction(findAction('sessions.new'), ctx);
    expect(ui.openForm).toHaveBeenCalledTimes(1);
    const [spec, submit] = ui.openForm.mock.calls[0] as unknown as [{ title: string; fields: Array<{ key: string }> }, (v: Record<string, unknown>) => Promise<void>];
    expect(spec.title).toBe('New session');
    expect(spec.fields.map((f) => f.key)).toEqual(['agent', 'task', 'harness', 'workspace', 'model', 'effort']);
    await submit({ agent: AGENT, task: 'tidy up', harness: 'fake', workspace: '/tmp/ws', model: '', effort: '' });
    expect(model.createSession).toHaveBeenCalledWith({ agent: AGENT, task: 'tidy up', harness: 'fake', workspace: '/tmp/ws' });
    expect(ui.focusComposer).toHaveBeenCalled();
    await expect(submit({ agent: AGENT, task: 'x', workspace: 'relative/dir' })).rejects.toMatchObject({ code: 'E_VALIDATION' });

    await runAction(findAction('sessions.stop'), ctx);
    expect(model.stopSession).not.toHaveBeenCalled();
    const [text, onYes, danger] = ui.openConfirm.mock.calls[0] as unknown as [string, () => Promise<void>, boolean];
    expect([text, danger]).toEqual([`Stop ${AGENT}'s session?`, true]);
    await onYes();
    expect(model.stopSession).toHaveBeenCalledWith(SESSION_ID);

    await runAction(findAction('sessions.interrupt'), ctx);
    expect(model.interrupt).toHaveBeenCalledWith(SESSION_ID);
    // A disabled action does nothing.
    const idle = context('sessions', { state: 'idle' });
    await runAction(findAction('sessions.interrupt'), idle.ctx);
    expect(idle.model.interrupt).not.toHaveBeenCalled();
  });

  it('runAction turns a failing run into an err toast, never a rejection, on the plain and the confirm path', async () => {
    const { ctx, ui, model } = context('sessions', { state: 'running' });
    ui.native.copyText.mockRejectedValueOnce(new Error('clipboard unavailable'));
    await expect(runAction(findAction('sessions.copyId'), ctx)).resolves.toBeUndefined();
    expect(ui.toast).toHaveBeenCalledWith('err', 'clipboard unavailable');
    model.stopSession.mockRejectedValueOnce(new AndoError('E_BUSY', 'a turn is ending'));
    await runAction(findAction('sessions.stop'), ctx);
    const [, onYes] = ui.openConfirm.mock.calls[0] as unknown as [string, () => Promise<void>];
    await expect(onYes()).resolves.toBeUndefined();
    expect(ui.toast).toHaveBeenLastCalledWith('err', 'E_BUSY: a turn is ending');
  });

  it('agents.newSession is the session form with this agent picked; agents.save applies only while the form is dirty', async () => {
    const { ctx, ui } = context('agents');
    const form = findAction('agents.newSession').form;
    const spec = typeof form === 'function' ? form(ctx) : form;
    expect(spec?.fields.find((f) => f.key === 'agent')).toMatchObject({ kind: 'select', initial: AGENT });
    expect(findAction('agents.save').applies(ctx)).toBe(false);
    ui.agentFormDirty.mockReturnValue(true);
    expect(keyFor(ctx, 'Mod+S')?.id).toBe('agents.save');
    await findAction('agents.save').run(ctx);
    expect(ui.saveAgentForm).toHaveBeenCalled();
  });

  it('ui.back closes an open overlay, else returns to the list; tabs switch through the model', async () => {
    const { ctx, ui, model } = context('sessions');
    await findAction('ui.back').run(ctx);
    expect(ui.focusList).toHaveBeenCalled();
    ui.overlayOpen.mockReturnValue(true);
    await findAction('ui.back').run(ctx);
    expect(ui.closeOverlay).toHaveBeenCalledTimes(1);
    await findAction('ui.tab.memory').run(ctx);
    expect(model.setTab).toHaveBeenCalledWith('memory');
    expect(labelOf(findAction('ui.tab.mcp'), ctx)).toBe('Go to MCP');
  });

  it('memory.write carries the existing entry revision; memory.search hands the hits to the tab', async () => {
    const snap = snapshot('memory');
    const entry = { key: 'style', revision: 3, sha256: 'x', bytes: 4, created_at: '', updated_at: '', source_session_id: null };
    const { ctx, model, ui } = context('memory', {}, { ...snap, memory: { agentId: AGENT_ID, entries: [entry] } });
    await findAction('memory.write').run(ctx, { key: 'style', content: 'terse' });
    await findAction('memory.write').run(ctx, { key: 'fresh', content: 'new' });
    expect(model.request.mock.calls).toEqual([
      ['memory.write', { agent: AGENT_ID, key: 'style', content: 'terse', expected_revision: 3 }],
      ['memory.write', { agent: AGENT_ID, key: 'fresh', content: 'new' }],
    ]);
    const hits = [{ key: 'style', line: 1, text: 'terse' }];
    model.request.mockResolvedValueOnce(hits);
    await findAction('memory.search').run(ctx, { query: 'terse', limit: 5 });
    expect(model.request).toHaveBeenLastCalledWith('memory.search', { agent: AGENT_ID, query: 'terse', limit: 5 });
    expect(ui.showMemoryHits).toHaveBeenCalledWith(AGENT_ID, 'terse', hits);
    expect(findAction('memory.read').applies(ctx)).toBe(false);
    ui.memoryKey.mockReturnValue('style');
    expect(keyFor(ctx, 'Enter')?.id).toBe('memory.read');
  });

  it('mcp.addFile parses the YAML file into mcp.add; a parse error is E_VALIDATION', async () => {
    const { ctx, model, ui } = context('mcp');
    ui.native.readTextFile.mockResolvedValueOnce('schema_version: 1\ntype: stdio\ncommand: gh-mcp\n');
    await findAction('mcp.addFile').run(ctx, { file: '/defs/gh.yaml', name: '', replace: false });
    expect(model.request).toHaveBeenCalledWith('mcp.add', { name: 'gh', definition: { schema_version: 1, type: 'stdio', command: 'gh-mcp' }, replace: false });
    ui.native.readTextFile.mockResolvedValueOnce('type: [unclosed');
    await expect(findAction('mcp.addFile').run(ctx, { file: '/defs/bad.yaml', name: 'bad' })).rejects.toMatchObject({ code: 'E_VALIDATION' });
  });

  it('splitArgs splits on whitespace and keeps quoted spaces; an unterminated quote is E_VALIDATION', () => {
    expect(splitArgs('--root "/My Folder" -v')).toEqual(['--root', '/My Folder', '-v']);
    expect(splitArgs("  -c 'it''s'  ")).toEqual(['-c', 'its']);
    expect(splitArgs(`--name='a "b"' --root="/x y"/z`)).toEqual(['--name=a "b"', '--root=/x y/z']);
    expect(splitArgs('"say \\"hi\\"" back\\ slash \'\'')).toEqual(['say "hi"', 'back slash', '']);
    expect(splitArgs('')).toEqual([]);
    expect(splitArgs('   ')).toEqual([]);
    for (const bad of ['--root "/My Folder', "it's", 'trailing\\']) {
      expect(() => splitArgs(bad), bad).toThrow(AndoError);
      expect(() => splitArgs(bad)).toThrow(/^unterminated/);
    }
  });

  it('mcp.add sends quote-aware stdio args', async () => {
    const { ctx, model } = context('mcp');
    await findAction('mcp.add').run(ctx, { name: 'fs', type: 'stdio', command: 'fs-mcp', args: '--root "/My Folder" -v', replace: false });
    expect(model.request).toHaveBeenCalledWith('mcp.add', {
      name: 'fs',
      definition: expect.objectContaining({ type: 'stdio', command: 'fs-mcp', args: ['--root', '/My Folder', '-v'] }),
      replace: false,
    });
    await expect(findAction('mcp.add').run(ctx, { name: 'fs', type: 'stdio', command: 'fs-mcp', args: '"open' })).rejects.toMatchObject({ code: 'E_VALIDATION' });
  });

  it('tabGroup maps each tab to its group', () => {
    const expected: Record<Tab, Group> = { overview: 'session', sessions: 'session', agents: 'agent', inbox: 'inbox', skills: 'skill', mcp: 'mcp', memory: 'memory', server: 'server' };
    for (const tab of TABS) expect(tabGroup(tab)).toBe(expected[tab]);
  });
});
