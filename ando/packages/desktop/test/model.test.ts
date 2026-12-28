import { ProtocolClient } from '@ando/client';
import { AndoError, type CostSummary, type InputRequest, type SessionRecord, type SessionShowResult } from '@ando/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gated } from '../src/model/gate.js';
import { type DesktopModelOptions, DesktopModel } from '../src/model/model.js';
import { nodeTransport } from './helpers/node-transport.js';
import { type StubNative, stubNative } from './helpers/stub-native.js';
import { type FakeSupervisor, startFakeSupervisor } from './helpers/supervisor.js';

const AGENT = { schema_version: 1, name: 'a1', system_prompt: 'You help.', model: { default: 'claude-sonnet-5-5' } };
const NOTE_TAKING = new URL('../../../examples/skills/note-taking', import.meta.url).pathname;
const PERMISSION = 'fake: permission Bash {"command":"ls"}';
const WAIT = { timeout: 5000, interval: 10 };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('DesktopModel', () => {
  let f: FakeSupervisor;
  let native: StubNative;
  let model: DesktopModel | undefined;
  let admin: ProtocolClient;
  const raws: ProtocolClient[] = [];
  const snap = () => (model as DesktopModel).getSnapshot();

  const raw = async (name: string): Promise<ProtocolClient> => {
    const c = await ProtocolClient.open(await nodeTransport(f.home.socketPath()), { clientName: name });
    raws.push(c);
    return c;
  };
  const setup = async (opts: { legacy?: boolean } = {}): Promise<void> => {
    f = await startFakeSupervisor(opts);
    admin = await raw('admin');
    await admin.call('agent.create', { definition: AGENT });
  };
  const newSession = (task = 'test'): Promise<SessionRecord> =>
    admin.call<SessionRecord>('session.create', { agent: 'a1', task, workspace: f.ws, allow_shared_workspace: true, harness: 'fake' });
  const show = (id: string): Promise<SessionShowResult> => admin.call<SessionShowResult>('session.show', { id });
  const untilState = (id: string, state: string): Promise<void> =>
    vi.waitFor(async () => expect((await show(id)).session.execution_state).toBe(state), WAIT);
  const ranSession = async (script = 'fake: delta hello'): Promise<SessionRecord> => {
    const s = await newSession();
    await admin.call('session.send', { id: s.id, text: script });
    await untilState(s.id, 'idle');
    return s;
  };
  const waitingSession = async (): Promise<SessionRecord> => {
    const s = await newSession();
    await admin.call('session.send', { id: s.id, text: PERMISSION });
    await untilState(s.id, 'waiting_for_input');
    return s;
  };
  const startModel = async (extra: Partial<DesktopModelOptions> = {}): Promise<DesktopModel> => {
    native = stubNative({ home: f.home.root, socketPath: f.home.socketPath(), restart: () => f.restart() });
    model = new DesktopModel({ native, home: f.home.root, reloadDebounceMs: 20, selectDebounceMs: 20, pollMs: 60_000, ...extra });
    await model.start();
    return model;
  };
  const focusOn = async (id: string): Promise<void> => {
    model?.setTab('sessions');
    model?.select('sessions', id);
    await vi.waitFor(() => expect(snap().focused?.show?.session.id).toBe(id), WAIT);
  };

  beforeEach(async () => {
    await setup();
  });
  afterEach(async () => {
    await model?.stop();
    model = undefined;
    for (const c of raws.splice(0)) c.close();
    await f.close();
  });

  it('connects, loads every list, seeds the feed and reports connected with the server version', async () => {
    await admin.call('skill.add', { name: 'note-taking', path: NOTE_TAKING });
    await admin.call('mcp.add', { name: 'gh', definition: { schema_version: 1, type: 'stdio', command: 'gh-mcp' } });
    const s = await ranSession();
    await startModel();
    expect(snap().connection).toEqual({ status: 'connected' });
    expect(snap().serverVersion).toBe('test');
    expect(snap().home).toBe(f.home.root);
    expect(snap().socketPath).toBe(f.home.socketPath());
    expect(snap().sessions.map((r) => r.id)).toEqual([s.id]);
    expect(snap().agents.map((a) => a.definition.name)).toEqual(['a1']);
    expect(snap().skills.map((k) => k.name)).toEqual(['note-taking']);
    expect(snap().mcp.map((m) => m.name)).toEqual(['gh']);
    expect(snap().inbox).toEqual([]);
    expect(snap().server.status?.clients).toBe(2);
    expect(snap().costs?.total_usd).toBe(0);
    expect(snap().unavailable).toEqual({});
    const types = snap().feed.map((e) => e.ev.type);
    expect(types).toContain('session.created');
    expect(types).toContain('turn.completed');
    expect(types.some((t) => t.startsWith('message.') || t.startsWith('tool.'))).toBe(false);
    expect(snap().feed.every((e) => e.agent === 'a1')).toBe(true);
    expect(snap().activity.map((e) => e.ev.type)).toEqual(['message.completed']);
    expect(snap().toasts).toEqual([]);
  });

  it('totals: running counts running+waiting, needsYou counts pending inputs, agents counts agents, todayUsd comes from cost.summary', async () => {
    const running = await newSession();
    await admin.call('session.send', { id: running.id, text: 'fake: wait_ms 30000' });
    await untilState(running.id, 'running');
    await waitingSession();
    await ranSession();
    await startModel();
    const today = (await admin.call<CostSummary>('cost.summary', {})).today_usd;
    expect(snap().totals).toEqual({ running: 2, needsYou: 1, agents: 1, todayUsd: today });
    expect(snap().totals.todayUsd).toBe(0);
  });

  it('allSessions keeps every session whatever the filter; sessions follows the filter', async () => {
    const open = await ranSession();
    const done = await ranSession();
    await admin.call('session.complete', { id: done.id });
    await startModel();
    const ids = (list: Array<{ id: string }>): string[] => list.map((r) => r.id).sort();
    expect(snap().sessions.map((r) => r.id)).toEqual([open.id]);
    expect(ids(snap().allSessions)).toEqual(ids([open, done]));
    model?.setSessionFilter('done');
    expect(snap().sessions.map((r) => r.id)).toEqual([done.id]);
    expect(ids(snap().allSessions)).toEqual(ids([open, done]));
  });

  it('a session created elsewhere appears after the change push (debounced reload)', async () => {
    await startModel();
    expect(snap().sessions).toEqual([]);
    const s = await newSession('from the cli');
    await vi.waitFor(() => expect(snap().sessions.map((r) => r.id)).toEqual([s.id]), WAIT);
    expect(snap().sessions[0]?.task_objective).toBe('from the cli');
  });

  it('send takes the controller lease for the selected session and reloads the focus', async () => {
    const s = await ranSession();
    await startModel();
    await focusOn(s.id);
    expect(snap().lease).toBeNull();
    expect(await model?.send('fake: delta again')).toBe(true);
    expect(snap().toasts).toEqual([]);
    expect(snap().lease?.sessionId).toBe(s.id);
    const controller = (await show(s.id)).controller;
    expect(controller?.client.startsWith('desktop')).toBe(true);
    expect(snap().focused?.show?.controller?.lease_id).toBe(snap().lease?.leaseId);
    expect(snap().focused?.readOnly).toBeNull();
    await vi.waitFor(() => expect(snap().focused?.events.filter((e) => e.type === 'turn.started')).toHaveLength(2), WAIT);
  });

  it('moving the selection to another session releases the lease', async () => {
    const a = await ranSession();
    const b = await ranSession();
    await startModel();
    await focusOn(a.id);
    await model?.send('fake: delta x');
    expect(snap().lease?.sessionId).toBe(a.id);
    model?.select('sessions', b.id);
    await vi.waitFor(async () => {
      expect(snap().lease).toBeNull();
      expect((await show(a.id)).controller).toBeNull();
      expect(snap().focused?.sessionId).toBe(b.id);
    }, WAIT);
  });

  it('leaving the Sessions and Inbox tabs releases the lease', async () => {
    const a = await ranSession();
    await startModel();
    await focusOn(a.id);
    await model?.send('fake: delta x');
    expect(snap().lease).not.toBeNull();
    model?.setTab('agents');
    expect(snap().lease).toBeNull();
    await vi.waitFor(async () => expect((await show(a.id)).controller).toBeNull(), WAIT);
    await vi.waitFor(() => expect(snap().focused).toBeNull(), WAIT);
  });

  it('respond answers a pending permission and the needs-you count drops to zero', async () => {
    const s = await waitingSession();
    await startModel();
    expect(snap().tab).toBe('overview');
    expect(snap().totals.needsYou).toBe(1);
    const req = snap().inbox[0] as InputRequest;
    expect(req.session_id).toBe(s.id);
    await model?.respond(req, { kind: 'permission', behavior: 'allow', remember: false });
    expect(snap().toasts.filter((t) => t.kind === 'err')).toEqual([]);
    await vi.waitFor(() => expect(snap().totals.needsYou).toBe(0), WAIT);
    expect(snap().inbox).toEqual([]);
    // Answered from the overview: the lease was only borrowed for the answer.
    expect(snap().lease).toBeNull();
    expect((await show(s.id)).controller).toBeNull();
    await untilState(s.id, 'idle');
  });

  it('a running turn streams focused events in seq order and caps them at 2000 without duplicates', async () => {
    const s = await ranSession();
    await startModel();
    await focusOn(s.id);
    // The runner coalesces adjacent deltas (2048 bytes / 50 ms), so each delta is closed by a tool call: 3 events
    // per step. A pause every 100 steps keeps each burst under the supervisor's 2000-frame slow-consumer limit.
    const steps: string[] = [];
    for (let i = 0; i < 1000; i++) {
      steps.push(`delta d${i}`, `tool Read {"file_path":"f${i}.md"}`);
      if (i % 100 === 99) steps.push('wait_ms 5');
    }
    let patches = 0;
    let last = snap().focused?.events;
    const off = model?.subscribe(() => {
      const events = snap().focused?.events;
      if (events !== last) patches += 1;
      last = events;
    });
    const before = (await show(s.id)).session.last_event_seq;
    await model?.send(`fake: ${steps.join(' | ')}`);
    await vi.waitFor(() => expect(snap().focused?.events.at(-1)?.type).toBe('turn.completed'), { timeout: 15_000, interval: 20 });
    off?.();
    const events = snap().focused?.events ?? [];
    const delivered = (events.at(-1)?.seq ?? 0) - before;
    expect(delivered).toBeGreaterThan(3000);
    expect(events).toHaveLength(2000);
    for (let i = 1; i < events.length; i++) expect((events[i]?.seq ?? 0) - (events[i - 1]?.seq ?? 0)).toBe(1);
    // Events arrive in batches (one socket read, many frames): one patch per batch, not one per event.
    expect(patches).toBeLessThan(delivered / 10);
    expect(snap().connection.status).toBe('connected');
  }, 20_000);

  it('another client holding the lease makes the focused session read-only', async () => {
    const s = await ranSession();
    const other = await raw('other');
    await other.call('control.acquire', { session: s.id });
    await startModel();
    await focusOn(s.id);
    expect(snap().focused?.readOnly?.client.startsWith('other')).toBe(true);
    // The failure is a toast and `send` says so (the composer keeps the text).
    expect(await model?.send('fake: delta x')).toBe(false);
    expect(snap().toasts.at(-1)).toMatchObject({ kind: 'err', text: expect.stringMatching(/^E_CONTROLLER_HELD: /) });
    expect(snap().lease).toBeNull();
    expect(snap().focused?.readOnly?.client.startsWith('other')).toBe(true);
  });

  it('request() throws the supervisor error and reloads lists on success', async () => {
    await startModel();
    const err = await model?.request('agent.show', { ref: 'nope' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AndoError);
    expect((err as AndoError).code).toBe('E_NOT_FOUND');
    expect(snap().toasts).toEqual([]);
    await model?.request('agent.create', { definition: { ...AGENT, name: 'b2' } });
    expect(snap().agents.map((a) => a.definition.name).sort()).toEqual(['a1', 'b2']);
    expect(snap().totals.agents).toBe(2);
  });

  it('loadAgentCosts fills agentCosts with one agent’s summary and leaves the global costs (every agent) untouched', async () => {
    const b2 = await admin.call<{ id: string }>('agent.create', { definition: { ...AGENT, name: 'b2' } });
    const a1 = await ranSession();
    const b = await admin.call<SessionRecord>('session.create', { agent: 'b2', task: 't', workspace: f.ws, allow_shared_workspace: true, harness: 'fake' });
    await admin.call('session.send', { id: b.id, text: 'fake: delta hi' });
    await untilState(b.id, 'idle');
    // The fake runtime prices nothing: price the turns in the database.
    const price = f.sup.app.db.raw.prepare('UPDATE turns SET cost_usd = ? WHERE session_id = ?');
    price.run(0.5, a1.id);
    price.run(0.25, b.id);
    await startModel();
    const everyAgent = (): string[] => (snap().costs?.by_agent ?? []).map((c) => c.agent_name).sort();
    expect(everyAgent()).toEqual(['a1', 'b2']);
    expect(snap().agentCosts).toBeNull();

    await model?.loadAgentCosts(a1.agent_id);
    expect(snap().agentCosts?.agentId).toBe(a1.agent_id);
    expect(snap().agentCosts?.summary.total_usd).toBe(0.5);
    expect(snap().agentCosts?.summary.by_session.map((x) => x.session_id)).toEqual([a1.id]);
    expect(everyAgent()).toEqual(['a1', 'b2']);
    expect(snap().costs?.total_usd).toBe(0.75);
    expect(snap().costsAgent).toBeNull();

    // A cost reload (a turn completed) refreshes both; another agent replaces the slot.
    await model?.loadAgentCosts(b2.id);
    expect(snap().agentCosts).toEqual({ agentId: b2.id, summary: expect.objectContaining({ total_usd: 0.25 }) });
    expect(everyAgent()).toEqual(['a1', 'b2']);
    expect(snap().toasts).toEqual([]);
  });

  it('an older supervisor: cost.summary E_NOT_FOUND → unavailable.cost is the E_PROTOCOL_VERSION reason, lists still load', async () => {
    for (const c of raws.splice(0)) c.close();
    await f.close();
    await setup({ legacy: true });
    const s = await ranSession();
    await startModel();
    expect(snap().connection.status).toBe('connected');
    expect(snap().unavailable.cost).toMatch(/^E_PROTOCOL_VERSION: the running supervisor is older than this app/);
    expect(snap().costs).toBeNull();
    expect(snap().totals.todayUsd).toBeNull();
    expect(snap().sessions.map((r) => r.id)).toEqual([s.id]);
    expect(snap().agents).toHaveLength(1);
    await model?.loadAgentCosts(snap().agents[0]!.id);
    expect(snap().agentCosts).toBeNull();
    await model?.loadConfig();
    await model?.loadLog();
    expect(snap().unavailable.config).toMatch(/^E_PROTOCOL_VERSION: /);
    expect(snap().unavailable.log).toMatch(/^E_PROTOCOL_VERSION: /);
    expect(snap().server.config).toBeNull();
    expect(snap().toasts).toEqual([]);
    const err = await model?.request('config.update', { config: {} }).catch((e: unknown) => e);
    expect((err as AndoError).code).toBe('E_PROTOCOL_VERSION');
    expect((err as AndoError).details?.['hint']).toBe('restart the supervisor');
    // Actions still work.
    await focusOn(s.id);
    await model?.send('fake: delta again');
    expect(snap().toasts).toEqual([]);
  });

  it('notifications: an input.requested while unfocused calls native.notify once with the agent and kind; focused does not', async () => {
    const a = await newSession();
    const b = await newSession();
    await startModel();
    native.focused = false;
    await admin.call('session.send', { id: a.id, text: PERMISSION });
    await vi.waitFor(() => expect(native.calls['notify']).toHaveLength(1), WAIT);
    const [title, body] = native.calls['notify']?.[0] as [string, string];
    expect(title).toContain('a1');
    expect(body).toContain('permission');
    native.focused = true;
    await admin.call('session.send', { id: b.id, text: PERMISSION });
    await vi.waitFor(() => expect(snap().inbox).toHaveLength(2), WAIT);
    await sleep(50);
    expect(native.calls['notify']).toHaveLength(1);
  });

  it('setHome forgets the previous home: B shows only its own lists, feed and totals, and the badge gets B’s count', async () => {
    await ranSession();
    const g = await startFakeSupervisor();
    try {
      const b =await ProtocolClient.open(await nodeTransport(g.home.socketPath()), { clientName: 'admin-b' });
      raws.push(b);
      await b.call('agent.create', { definition: { ...AGENT, name: 'b1' } });
      const s = await b.call<SessionRecord>('session.create', { agent: 'b1', task: 'b task', workspace: g.ws, allow_shared_workspace: true, harness: 'fake' });
      await b.call('session.send', { id: s.id, text: PERMISSION });
      await vi.waitFor(async () => expect((await b.call<SessionShowResult>('session.show', { id: s.id })).session.execution_state).toBe('waiting_for_input'), WAIT);
      await startModel();
      expect(snap().agents.map((a) => a.definition.name)).toEqual(['a1']);
      expect(native.calls['setBadge']).toEqual([[0]]);
      // No snapshot labelled with home B may show home A's data, not even while connecting.
      const leaked: string[] = [];
      const off = model?.subscribe(() => {
        const sn = snap();
        if (sn.home === g.home.root && sn.agents.some((a) => a.definition.name === 'a1')) leaked.push(sn.connection.status);
      });
      await model?.setHome(g.home.root);
      off?.();
      expect(leaked).toEqual([]);
      expect(snap().connection.status).toBe('connected');
      expect(snap().home).toBe(g.home.root);
      expect(snap().agents.map((a) => a.definition.name)).toEqual(['b1']);
      expect(snap().sessions.map((r) => r.id)).toEqual([s.id]);
      expect(snap().feed.every((e) => e.ev.session_id === s.id)).toBe(true);
      expect(snap().totals).toMatchObject({ agents: 1, needsYou: 1, running: 1 });
      expect(native.calls['setBadge']).toEqual([[0], [1]]);
    } finally {
      await model?.stop();
      await g.close();
    }
  });

  it('inbox count changes call native.setBadge with the count', async () => {
    const s = await newSession();
    await startModel();
    expect(native.calls['setBadge']).toEqual([[0]]);
    await admin.call('session.send', { id: s.id, text: PERMISSION });
    await vi.waitFor(() => expect(native.calls['setBadge']).toEqual([[0], [1]]), WAIT);
    const req = snap().inbox[0] as InputRequest;
    await model?.respond(req, { kind: 'permission', behavior: 'deny', remember: false });
    await vi.waitFor(() => expect(native.calls['setBadge']).toEqual([[0], [1], [0]]), WAIT);
  });
});

describe('gated', () => {
  const unknownMethod = (method: string) => new AndoError('E_NOT_FOUND', `Unknown method: ${method}`, { method });

  it("translates only the router's unknown-method error for the feature's own methods", async () => {
    for (const [feature, method] of [
      ['cost', 'cost.summary'],
      ['config', 'config.show'],
      ['config', 'config.update'],
      ['log', 'server.log'],
    ] as const) {
      const err = await gated(feature, Promise.reject(unknownMethod(method))).catch((e: unknown) => e);
      expect((err as AndoError).code, method).toBe('E_PROTOCOL_VERSION');
      expect((err as AndoError).details?.['hint']).toBe('restart the supervisor');
    }
  });

  it('an E_NOT_FOUND without details.method (a missing config.yaml, a deleted agent) propagates unchanged', async () => {
    const missing = new AndoError('E_NOT_FOUND', 'config.yaml not found');
    await expect(gated('config', Promise.reject(missing))).rejects.toBe(missing);
    const agent = new AndoError('E_NOT_FOUND', 'agent agt_x not found', { agent: 'agt_x' });
    await expect(gated('cost', Promise.reject(agent))).rejects.toBe(agent);
    // Another method's unknown-method error is not this feature's.
    const other = unknownMethod('server.log');
    await expect(gated('config', Promise.reject(other))).rejects.toBe(other);
    await expect(gated('log', Promise.resolve(3))).resolves.toBe(3);
  });
});
