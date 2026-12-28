import { type SessionAction, TRANSITIONS } from '@ando/core';
import { type ExecutionState, ExecutionStateSchema } from '@ando/protocol';
import { describe, expect, it, vi } from 'vitest';
import { ACTIONS, type Action, type ActionContext, acceleratorFor, actionsFor, barFor, findAction, liveActions } from '../src/ui/tui/actions/registry.js';
import { type FormSpec, placeholderOf } from '../src/ui/tui/form/spec.js';
import { type Tab, TABS } from '../src/ui/tui/model.js';
import { AGENT, MCP, REQUEST_ID, SESSION_ID, SKILL, agentRecord, context } from './helpers/tui-fixtures.js';

const ids = (list: Action[]): string[] => list.map((a) => a.id);

describe('the action registry', () => {
  it('the sessions group lists the inventory in declared order for a running session', () => {
    const { ctx } = context('sessions', { state: 'running' });
    expect(ids(actionsFor(ctx, 'session'))).toEqual([
      'sessions.open',
      'sessions.send',
      'sessions.interrupt',
      'sessions.stop',
      'sessions.resume',
      'sessions.complete',
      'sessions.reopen',
      'sessions.info',
      'sessions.copyId',
      'sessions.delete',
      'sessions.new',
      // From the agents group, listed here through `alsoOn` (ruling: one action, also on the Sessions tab).
      'agents.new',
    ]);
    expect(findAction('sessions.interrupt').enabled?.(ctx)).toBe(true);
  });

  it('answer applies and ranks first when the session has pending inputs', () => {
    const { ctx } = context('sessions', { state: 'waiting_for_input', pending: 1 });
    const bar = ids(barFor(ctx));
    expect(bar[0]).toBe('sessions.answer');
    expect(bar.length).toBeLessThanOrEqual(6);
    // Seven candidates once the launcher applies: New session (rank 6) drops off; the menu still lists it.
    expect(bar).toEqual(['sessions.answer', 'sessions.open', 'sessions.send', 'sessions.interrupt', 'sessions.stop', 'agents.new']);
  });

  it('interrupt is disabled with a reason on an idle session', () => {
    const { ctx } = context('sessions', { state: 'idle' });
    expect(findAction('sessions.interrupt').enabled?.(ctx)).toBe('no turn is running');
  });

  it('lifecycle actions say why they are disabled', () => {
    const stopped = context('sessions', { state: 'stopped' }).ctx;
    expect(findAction('sessions.stop').enabled?.(stopped)).toBe('session already stopped');
    expect(findAction('sessions.stop').enabled?.(context('sessions', { state: 'created' }).ctx)).toBe('session has not started');
    expect(findAction('sessions.resume').enabled?.(stopped)).toBe(true);
    expect(findAction('sessions.resume').enabled?.(context('sessions', { state: 'running' }).ctx)).toBe('session is not stopped');
    const done = context('sessions', { state: 'idle', task: 'completed' }).ctx;
    expect(findAction('sessions.complete').enabled?.(done)).toBe('task already completed');
    expect(findAction('sessions.reopen').enabled?.(done)).toBe(true);
    expect(findAction('sessions.reopen').enabled?.(context('sessions', { state: 'idle' }).ctx)).toBe('task is open');
  });

  it('lifecycle gates follow the core state machine', () => {
    const on = (id: string, state: ExecutionState): string | true | undefined => findAction(id).enabled?.(context('sessions', { state }).ctx);
    expect(on('sessions.interrupt', 'waiting_for_input')).toBe(true);
    for (const state of ['interrupted', 'failed', 'recovery_required'] as const) expect(on('sessions.stop', state), state).toBe(true);
    expect(on('sessions.resume', 'recovery_required')).toBe(true);
    expect(on('sessions.resume', 'created')).toBe(true);
    const gates: Array<[string, SessionAction]> = [['sessions.interrupt', 'interrupt'], ['sessions.stop', 'stop'], ['sessions.resume', 'resume']];
    for (const state of ExecutionStateSchema.options) {
      for (const [id, action] of gates) expect(on(id, state) === true, `${id} from ${state}`).toBe(TRANSITIONS[state][action] !== undefined);
    }
  });

  it('acceleratorFor ignores keys of other tabs and disabled actions', () => {
    const { ctx } = context('agents');
    expect(acceleratorFor(ctx, 'x')).toBeNull();
    expect(acceleratorFor(ctx, 'D')?.id).toBe('agents.delete');
    expect(acceleratorFor(context('sessions', { state: 'idle' }).ctx, 'i')).toBeNull();
    expect(acceleratorFor(context('sessions', { state: 'running' }).ctx, 'i')?.id).toBe('sessions.interrupt');
    expect(acceleratorFor(ctx, '2')?.id).toBe('ui.tab.agents');
  });

  it('ids are unique, accelerators are unique within a group, tab actions stay out of the bar', () => {
    expect(new Set(ids([...ACTIONS])).size).toBe(ACTIONS.length);
    const byGroup = new Map<string, string[]>();
    for (const a of ACTIONS) if (a.accelerator !== undefined) byGroup.set(a.group, [...(byGroup.get(a.group) ?? []), a.accelerator]);
    for (const [group, keys] of byGroup) expect(new Set(keys).size, `duplicate accelerator in ${group}: ${keys.join(' ')}`).toBe(keys.length);
    const tabs = ACTIONS.filter((a) => a.id.startsWith('ui.tab.'));
    expect(tabs.map((a) => a.id)).toEqual(TABS.map((t) => `ui.tab.${t}`));
    for (const a of tabs) expect(a.bar).toBeUndefined();
    for (const tab of TABS) expect(ids(barFor(context(tab).ctx)).some((id) => id.startsWith('ui.tab.'))).toBe(false);
    expect(findAction('ui.quit').applies(context('sessions').ctx)).toBe(true);
    expect(() => findAction('nope.nothing')).toThrow(/nope\.nothing/);
  });

  it('every danger action has confirm text naming its target', () => {
    const danger = ACTIONS.filter((a) => a.danger === true);
    expect(ids(danger)).toEqual(['sessions.stop', 'sessions.delete', 'agents.delete', 'skills.remove', 'mcp.remove', 'server.stop']);
    const target: Record<string, { tab: (typeof TABS)[number]; text: string }> = {
      'sessions.stop': { tab: 'sessions', text: "Stop librarian's session?" },
      'sessions.delete': { tab: 'sessions', text: `Delete session ${SESSION_ID.slice(0, 12)}?` },
      'agents.delete': { tab: 'agents', text: `Delete agent ${AGENT}?` },
      'skills.remove': { tab: 'skills', text: `Remove skill ${SKILL}?` },
      'mcp.remove': { tab: 'mcp', text: `Remove MCP server ${MCP}?` },
      'server.stop': { tab: 'server', text: 'Stop the supervisor? The ui will disconnect.' },
    };
    for (const a of danger) {
      const t = target[a.id];
      if (t === undefined) throw new Error(`no expected confirm for ${a.id}`);
      const { ctx } = context(t.tab);
      expect(a.applies(ctx), a.id).toBe(true);
      expect(a.confirm?.(ctx)).toBe(t.text);
    }
  });

  it('the bar ranks per tab and falls back to reconnect while disconnected', () => {
    expect(ids(barFor(context('inbox', { pending: 1 }).ctx))).toEqual(['inbox.answer', 'inbox.openSession']);
    expect(ids(barFor(context('skills').ctx))).toEqual(['skills.add', 'skills.remove']);
    expect(ids(barFor(context('mcp').ctx))).toEqual(['mcp.add', 'mcp.remove']);
    expect(ids(barFor(context('agents').ctx))).toEqual(['agents.new', 'agents.newSession', 'agents.edit', 'agents.clone', 'agents.delete']);
    expect(ids(barFor(context('server').ctx))).toEqual(['server.refresh', 'server.stop']);
    const agentsNew = findAction('agents.new');
    expect(typeof agentsNew.bar === 'function' ? agentsNew.bar(context('sessions').ctx) : agentsNew.bar).toBe(5);
    expect(typeof agentsNew.bar === 'function' ? agentsNew.bar(context('agents').ctx) : agentsNew.bar).toBe(1);
    const off = context('sessions', { disconnected: true }).ctx;
    expect(ids(barFor(off))).toEqual(['server.reconnect', 'server.start']);
    expect(actionsFor(off, 'session')).toEqual([]);
    expect(acceleratorFor(off, 'r')?.id).toBe('server.reconnect');
  });

  it('Open is first in the agent, skill and MCP menus and focuses the detail', async () => {
    for (const [tab, group, id] of [['agents', 'agent', 'agents.open'], ['skills', 'skill', 'skills.open'], ['mcp', 'mcp', 'mcp.open']] as const) {
      const c = context(tab);
      const first = actionsFor(c.ctx, group)[0];
      expect(first?.id, tab).toBe(id);
      expect(first?.label).toBe('Open');
      await first?.run(c.ctx);
      expect(c.ui.focusDetail).toHaveBeenCalledOnce();
    }
  });

  it('Copy session id writes OSC 52 to the terminal sink and toasts; without a sink it toasts the id', async () => {
    const s = context('sessions', { state: 'idle' });
    const sink = vi.fn();
    s.ui.writeRaw = vi.fn((bytes: string) => {
      sink(bytes);
      return true;
    });
    await findAction('sessions.copyId').run(s.ctx);
    expect(sink).toHaveBeenCalledExactlyOnceWith(`\u001b]52;c;${Buffer.from(SESSION_ID).toString('base64')}\u0007`);
    expect(s.ui.toast).toHaveBeenCalledWith('ok', `copied ${SESSION_ID}`);
    // No terminal to write to: the id in a toast, as before.
    const t = context('sessions', { state: 'idle' });
    await findAction('sessions.copyId').run(t.ctx);
    expect(t.ui.writeRaw).toHaveBeenCalledOnce();
    expect(t.ui.toast).toHaveBeenCalledWith('ok', `session ${SESSION_ID}`);
  });

  it('run bodies call the model and the ui', async () => {
    const s = context('sessions', { state: 'running' });
    await findAction('sessions.stop').run(s.ctx);
    expect(s.model.stopSession).toHaveBeenCalledWith(SESSION_ID);
    await findAction('sessions.delete').run(s.ctx);
    expect(s.model.deleteSession).toHaveBeenCalledWith(SESSION_ID);
    await findAction('sessions.interrupt').run(s.ctx);
    expect(s.model.interrupt).toHaveBeenCalled();
    await findAction('sessions.copyId').run(s.ctx);
    expect(s.ui.toast).toHaveBeenCalledWith('ok', `session ${SESSION_ID}`);
    await findAction('sessions.info').run(s.ctx);
    expect(s.ui.focusDetail).toHaveBeenCalledWith({ info: true });

    const i = context('inbox', { pending: 1 });
    expect(i.ctx.selected).toBe(REQUEST_ID);
    await findAction('inbox.openSession').run(i.ctx);
    expect(i.model.select).toHaveBeenCalledWith('sessions', SESSION_ID);
    expect(i.model.setTab).toHaveBeenCalledWith('sessions');

    const a = context('agents');
    await findAction('agents.delete').run(a.ctx);
    expect(a.model.deleteAgent).toHaveBeenCalledWith(AGENT);

    const off = context('server', { disconnected: true });
    await findAction('server.start').run(off.ctx);
    expect(off.model.reconnect).toHaveBeenCalledWith({ autostart: true });
    await findAction('server.reconnect').run(off.ctx);
    expect(off.model.reconnect).toHaveBeenLastCalledWith({ autostart: false });

    const u = context('sessions');
    await findAction('ui.tab.mcp').run(u.ctx);
    expect(u.model.setTab).toHaveBeenCalledWith('mcp');
    await findAction('ui.palette').run(u.ctx);
    expect(u.ui.openPalette).toHaveBeenCalledWith();
    await findAction('ui.help').run(u.ctx);
    expect(u.ui.openPalette).toHaveBeenLastCalledWith({ mode: 'accelerators' });
  });

  it('agents.edit applies the edited definition and toasts what went wrong', async () => {
    const a = context('agents');
    a.ui.editText.mockResolvedValueOnce({ kind: 'error', message: 'set $EDITOR' });
    await findAction('agents.edit').run(a.ctx);
    expect(a.ui.toast).toHaveBeenLastCalledWith('err', 'set $EDITOR');
    a.ui.editText.mockResolvedValueOnce({ kind: 'unchanged' });
    await findAction('agents.edit').run(a.ctx);
    expect(a.ui.toast).toHaveBeenLastCalledWith('ok', 'no changes');
    a.ui.editText.mockResolvedValueOnce({ kind: 'changed', text: 'not: [valid' });
    await findAction('agents.edit').run(a.ctx);
    expect(a.ui.toast).toHaveBeenLastCalledWith('err', expect.stringMatching(/^E_VALIDATION: /));
    expect(a.model.updateAgent).not.toHaveBeenCalled();
    a.ui.editText.mockResolvedValueOnce({ kind: 'changed', text: 'schema_version: 1\nname: librarian\nsystem_prompt: hi\nmodel:\n  default: m\n' });
    await findAction('agents.edit').run(a.ctx);
    expect(a.ui.editText.mock.calls[0]?.[0]).toContain('name: librarian');
    expect(a.model.updateAgent).toHaveBeenCalledWith(AGENT, expect.objectContaining({ name: AGENT, system_prompt: 'hi' }));
  });

  it('agents.new is one action on the Sessions and Agents tabs (alsoOn)', () => {
    const a = findAction('agents.new');
    expect(ACTIONS.filter((x) => x.label === 'New agent')).toHaveLength(1);
    expect(a.group).toBe('agent');
    expect(a.alsoOn).toEqual(['sessions']);
    expect(a.form).toBeDefined();
    for (const tab of TABS) expect(a.applies(context(tab).ctx), `agents.new on ${tab}`).toBe(tab === 'sessions' || tab === 'agents');
    expect(a.applies(context('sessions', { disconnected: true }).ctx)).toBe(false);
  });

  it('acceleratorFor matches alsoOn actions on that tab, only while connected', () => {
    expect(acceleratorFor(context('sessions').ctx, 'N')?.id).toBe('agents.new');
    expect(acceleratorFor(context('agents').ctx, 'N')?.id).toBe('agents.new');
    expect(acceleratorFor(context('inbox').ctx, 'N')).toBeNull();
    expect(acceleratorFor(context('sessions', { disconnected: true }).ctx, 'N')).toBeNull();
    // The rest of the agents group stays on its own tab.
    expect(acceleratorFor(context('sessions').ctx, 'D')).toBeNull();
    expect(acceleratorFor(context('sessions').ctx, 'n')?.id).toBe('sessions.new');
  });

  it('liveActions: the tab group, ui and alsoOn actions while connected; server and ui while disconnected', () => {
    const groups = (list: Action[]): string[] => [...new Set(list.map((a) => a.group))];
    const sessions = liveActions(context('sessions').ctx);
    expect(groups(sessions)).toEqual(['session', 'agent', 'ui']);
    expect(ids(sessions).filter((id) => id.startsWith('agents.'))).toEqual(['agents.new']);
    expect(ids(sessions)).toEqual(ids(actionsFor(context('sessions').ctx)).filter((id) => !id.startsWith('agents.') || id === 'agents.new'));
    expect(groups(liveActions(context('agents').ctx))).toEqual(['agent', 'ui']);
    expect(groups(liveActions(context('mcp').ctx))).toEqual(['mcp', 'ui']);
    const off = liveActions(context('sessions', { disconnected: true }).ctx);
    expect(groups(off)).toEqual(['server', 'ui']);
    expect(ids(off)).not.toContain('agents.new');
    // acceleratorFor is the enabled live action with that key.
    for (const tab of TABS) {
      const { ctx } = context(tab);
      for (const a of liveActions(ctx)) {
        if (a.accelerator === undefined || (a.enabled?.(ctx) ?? true) !== true) continue;
        expect(acceleratorFor(ctx, a.accelerator)?.id, `${tab} ${a.accelerator}`).toBe(a.id);
      }
    }
  });

  it('actionsFor lists alsoOn actions in the menu of the tab they are also on', () => {
    expect(ids(actionsFor(context('sessions').ctx, 'session')).at(-1)).toBe('agents.new');
    // Open is first in the agent menu (final-review ruling E), then the launcher.
    expect(ids(actionsFor(context('agents').ctx, 'agent')).slice(0, 2)).toEqual(['agents.open', 'agents.new']);
    expect(ids(actionsFor(context('inbox', { pending: 1 }).ctx, 'inbox'))).not.toContain('agents.new');
    // An alsoOn action is still listed once per menu.
    expect(ids(actionsFor(context('sessions').ctx, 'session')).filter((id) => id === 'agents.new')).toHaveLength(1);
  });

  it('form-backed actions apply on their tab while connected and carry a form', () => {
    const where: Record<string, Tab> = {
      'sessions.new': 'sessions',
      'agents.newSession': 'agents',
      'agents.clone': 'agents',
      'agents.memoryWrite': 'agents',
      'agents.memorySearch': 'agents',
      'skills.add': 'skills',
      'mcp.add': 'mcp',
    };
    for (const [id, home] of Object.entries(where)) {
      const a = findAction(id);
      expect(a.form, id).toBeDefined();
      for (const tab of TABS) expect(a.applies(context(tab).ctx), `${id} on ${tab}`).toBe(tab === home);
      expect(a.applies(context(home, { disconnected: true }).ctx), `${id} disconnected`).toBe(false);
    }
    // No selection needed for a new session (an empty Sessions tab).
    const empty = context('sessions');
    empty.ctx.selected = null;
    expect(findAction('sessions.new').applies(empty.ctx)).toBe(true);
  });

  it('the new-session form starts on the selected agent', () => {
    const spec = (ctx: ActionContext): FormSpec => {
      const form = findAction('sessions.new').form;
      return typeof form === 'function' ? form(ctx) : (form as FormSpec);
    };
    const s = spec(context('sessions').ctx);
    expect(s.fields.map((f) => f.key)).toEqual(['agent', 'task', 'workspace', 'model']);
    expect(s.submit).toBe('Create');
    expect(s.fields[0]).toMatchObject({ kind: 'select', initial: AGENT });
    expect(s.fields[3] === undefined ? undefined : placeholderOf(s.fields[3], { agent: AGENT })).toBe('claude-sonnet-5-5');
    const fromAgents = findAction('agents.newSession').form;
    expect(typeof fromAgents === 'function' ? fromAgents(context('agents').ctx).fields[0] : undefined).toMatchObject({ initial: AGENT });
  });

  it('the new-session placeholders follow the agent select', () => {
    const withDefaults = (name: string, id: string, workspace: string, model: string) => {
      const a = agentRecord(name, id);
      return { ...a, definition: { ...a.definition, workspace: { default: workspace, allow_shared: false }, model: { default: model, fallback: 'error' as const } } };
    };
    const { ctx } = context('sessions');
    const two: ActionContext = {
      ...ctx,
      snapshot: { ...ctx.snapshot, agents: [withDefaults(AGENT, 'agt_librarian', '/ws/librarian', 'model-a'), withDefaults('scribe', 'agt_scribe', '/ws/scribe', 'model-b')] },
    };
    const form = findAction('sessions.new').form;
    const s = typeof form === 'function' ? form(two) : (form as FormSpec);
    const field = (key: string) => s.fields.find((f) => f.key === key);
    const ws = field('workspace');
    const model = field('model');
    if (ws === undefined || model === undefined) throw new Error('missing workspace or model field');
    expect(placeholderOf(ws, { agent: AGENT })).toBe('/ws/librarian');
    expect(placeholderOf(ws, { agent: 'scribe' })).toBe('/ws/scribe');
    expect(placeholderOf(model, { agent: 'scribe' })).toBe('model-b');
    expect(placeholderOf(ws, { agent: 'nobody' })).toBe('');
  });

  it('form runs call the supervisor through model.request', async () => {
    const a = context('agents');
    await findAction('agents.clone').run(a.ctx, { name: 'scribe' });
    expect(a.model.request).toHaveBeenCalledWith('agent.clone', { ref: AGENT, new_name: 'scribe' });
    expect(a.ui.toast).toHaveBeenLastCalledWith('ok', `cloned ${AGENT} as scribe`);
    await expect(findAction('agents.memoryWrite').run(a.ctx, { key: 'k', content: '' })).rejects.toThrow('content or file is required');
    a.model.request.mockResolvedValueOnce([{ key: 'notes', line: 2, text: 'hello there' }]);
    await findAction('agents.memorySearch').run(a.ctx, { query: 'hello', limit: '5' });
    expect(a.model.request).toHaveBeenLastCalledWith('memory.search', { agent: AGENT, query: 'hello', limit: 5 });
    expect(a.ui.showResult).toHaveBeenCalledWith(['notes:2 · hello there']);
    await expect(findAction('agents.memorySearch').run(a.ctx, { query: 'x', limit: 'many' })).rejects.toThrow('limit must be a positive integer');

    const m = context('mcp');
    await findAction('mcp.add').run(m.ctx, { name: 'gh', type: 'stdio', command: 'gh-mcp', args: ' serve  --stdio ', env: { TOKEN: { from_env: 'GH_TOKEN' } }, replace: false });
    expect(m.model.request).toHaveBeenCalledWith('mcp.add', {
      name: 'gh',
      definition: { schema_version: 1, type: 'stdio', command: 'gh-mcp', args: ['serve', '--stdio'], env: { TOKEN: { from_env: 'GH_TOKEN' } } },
      replace: false,
    });

    const s = context('sessions');
    await findAction('sessions.new').run(s.ctx, { agent: AGENT, task: 'tidy', workspace: '/tmp/ws', model: '' });
    expect(s.model.createSession).toHaveBeenCalledWith({ agent: AGENT, task: 'tidy', workspace: '/tmp/ws' });
    expect(s.ui.focusDetail).toHaveBeenCalled();
  });
});
