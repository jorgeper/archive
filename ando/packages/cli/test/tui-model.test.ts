import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AndoHome, ConfigSchema, removeTree, writeYamlAtomic } from '@ando/core';
import { AndoError, type InputRequest, type SessionRecord, type TurnRecord } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { readPid, runSupervisor } from '@ando/supervisor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probeSocket } from '../src/client/autostart.js';
import { Client } from '../src/client/connection.js';
import type { SessionShow } from '../src/commands/session.js';
import { type TuiModelOptions, TuiModel } from '../src/ui/tui/model.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));

const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const WAIT = { timeout: 5000, interval: 10 };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const OPTS = { autostart: false, selectDebounceMs: 30, reloadDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80] } as const;

/** Methods of `call` spied on `Client.prototype`. */
const methodsCalled = (spy: { mock: { calls: unknown[][] } }): string[] => spy.mock.calls.map((c) => c[0] as string);

describe('TuiModel', () => {
  let h: Harness;
  let model: TuiModel;
  let wsCount = 0;
  const others: Client[] = [];
  const snap = () => model.getSnapshot();

  const json = async <T>(argv: string[]): Promise<T> => {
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
  /** A session that ran one turn to completion. */
  const idleSession = async (script = 'fake: delta a | delta b'): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, script]);
    await untilState(s.id, 'idle');
    return s;
  };
  const waitingSession = async (): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, PERMISSION]);
    await untilState(s.id, 'waiting_for_input');
    return s;
  };
  const startModel = async (extra: Partial<TuiModelOptions> = {}): Promise<TuiModel> => {
    model = new TuiModel({ home: h.home, ...OPTS, ...extra });
    await model.start();
    return model;
  };
  const other = async (): Promise<Client> => {
    const c = await Client.connect(h.home, { autostart: false, clientName: 'test' });
    others.push(c);
    return c;
  };

  beforeEach(async () => {
    h = await startHarness();
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(0);
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN])).code).toBe(0);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await model?.stop();
    for (const c of others.splice(0)) c.close();
    await h.close();
  });

  it("activity keeps each session's latest turn start, tool start or message, seeded and live, out of the ticker", async () => {
    const seeded = await idleSession('fake: tool Read {"path":"a.md"} | delta a');
    await startModel();
    const latest = (id: string) => snap().activity.filter((t) => t.ev.session_id === id).map((t) => t.ev.type);
    expect(latest(seeded.id)).toEqual(['message.completed']);
    const live = await newSession();
    await json(['session', 'send', live.id, 'fake: tool Read {"path":"notes.md"} | wait_ms 1000 | delta done']);
    await vi.waitFor(() => expect(latest(live.id)).toEqual(['tool.started']), WAIT);
    expect(snap().activity.find((t) => t.ev.session_id === live.id)?.ev.payload).toMatchObject({ tool_name: 'Read' });
    expect(snap().ticker.some((t) => t.ev.type === 'tool.started' || t.ev.type === 'message.completed')).toBe(false);
  });

  it('start loads lists, seeds the ticker and reports totals', async () => {
    await idleSession();
    await waitingSession();
    await startModel();
    expect(snap().sessions).toHaveLength(2);
    expect(snap().inbox).toHaveLength(1);
    expect(snap().agents).toHaveLength(1);
    expect(snap().skills.map((s) => s.name)).toEqual(['note-taking']);
    expect(snap().server.status?.version).toBe('test');
    expect(snap().totals).toMatchObject({ pending: 1, running: 1 });
    expect(snap().ticker.some((t) => t.ev.type === 'turn.completed' && t.agent === 'librarian')).toBe(true);
    expect(snap().ticker.every((t) => t.ev.type !== 'message.delta')).toBe(true);
    expect(snap().connection.status).toBe('connected');
    expect(snap().serverVersion).toBe('test');
    expect(snap().tab).toBe('sessions');
  });

  it('notifies listeners with a new snapshot object on every change', async () => {
    await startModel();
    const before = snap();
    const seen: unknown[] = [];
    const off = model.subscribe(() => seen.push(model.getSnapshot()));
    model.setTab('agents');
    off();
    model.setTab('skills');
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(before);
    expect(before.tab).toBe('sessions');
  });

  it('a settled selection subscribes once; moving through rows does not', async () => {
    await idleSession();
    await idleSession();
    await idleSession();
    const spy = vi.spyOn(Client.prototype, 'call');
    await startModel();
    model.move('sessions', 1);
    model.move('sessions', 1);
    model.move('sessions', 1);
    const last = snap().sessions[2] as SessionRecord;
    expect(snap().selected.sessions).toBe(last.id);
    await sleep(100);
    await vi.waitFor(() => {
      expect(snap().focused?.sessionId).toBe(last.id);
      expect(snap().focused?.events.some((e) => e.type === 'session.created')).toBe(true);
      expect(snap().focused?.show?.session.id).toBe(last.id);
    }, WAIT);
    const methods = methodsCalled(spy);
    expect(methods.filter((m) => m === 'observe.subscribe')).toHaveLength(1);
    expect(methods.filter((m) => m === 'observe.subscribe_all')).toHaveLength(1);
  });

  it('send acquires the lease on demand and a selection change releases it', async () => {
    const a = await idleSession();
    const b = await idleSession();
    await startModel();
    model.select('sessions', a.id);
    await vi.waitFor(() => expect(snap().focused?.sessionId).toBe(a.id), WAIT);
    expect((await show(a.id)).controller).toBeNull();
    await model.send('hello');
    expect(snap().message?.kind).not.toBe('err');
    expect((await show(a.id)).controller?.client).toMatch(/^ui#/);
    expect(snap().lease?.sessionId).toBe(a.id);
    expect(snap().focused?.readOnly).toBeNull();
    model.select('sessions', b.id);
    await vi.waitFor(async () => {
      expect(snap().lease).toBeNull();
      expect((await show(a.id)).controller).toBeNull();
    }, WAIT);
    await vi.waitFor(() => expect(snap().focused?.sessionId).toBe(b.id), WAIT);
  });

  it('a lease acquired after the selection moved away is released at once and nothing is sent', async () => {
    const a = await idleSession();
    const b = await idleSession();
    await startModel();
    model.select('sessions', a.id);
    await vi.waitFor(() => expect(snap().focused?.sessionId).toBe(a.id), WAIT);
    // Hold control.acquire in flight long enough for the selection to move and settle on B.
    const original = Client.prototype.call;
    vi.spyOn(Client.prototype, 'call').mockImplementation(async function (this: Client, method: string, params: unknown, opts?: { idempotencyKey?: string }) {
      if (method === 'control.acquire') await sleep(150);
      return original.call(this, method, params, opts);
    } as typeof Client.prototype.call);
    const sending = model.send('hello');
    model.select('sessions', b.id);
    await vi.waitFor(() => expect(snap().focused?.sessionId).toBe(b.id), WAIT);
    await sending;
    expect(snap().message?.kind).toBe('err');
    expect(snap().lease === null || snap().lease?.sessionId === b.id).toBe(true);
    await vi.waitFor(async () => expect((await show(a.id)).controller).toBeNull(), WAIT);
    expect(await json<TurnRecord[]>(['session', 'turns', a.id])).toHaveLength(1);
  });

  it('a session controlled by another client is read-only', async () => {
    const a = await idleSession();
    const c = await other();
    await c.call('control.acquire', { session: a.id });
    await startModel();
    model.select('sessions', a.id);
    await vi.waitFor(() => expect(snap().focused?.readOnly?.client).toMatch(/^test#/), WAIT);
    await model.send('x');
    expect(snap().message?.kind).toBe('err');
    expect(snap().message?.text).toContain('E_CONTROLLER_HELD');
    expect(snap().lease).toBeNull();
    expect(snap().focused?.readOnly?.client).toMatch(/^test#/);
    expect(await c.call<TurnRecord[]>('session.turns', { id: a.id })).toHaveLength(1);
  });

  it('respond answers through input.respond and the inbox empties', async () => {
    const s = await waitingSession();
    await startModel();
    model.setTab('inbox');
    const req = snap().inbox[0] as InputRequest;
    expect(snap().selected.inbox).toBe(req.id);
    await vi.waitFor(() => expect(snap().focused?.sessionId).toBe(s.id), WAIT);
    await model.respond(req, { kind: 'permission', behavior: 'deny', remember: false });
    expect(snap().message?.kind).not.toBe('err');
    await vi.waitFor(() => expect(snap().inbox).toHaveLength(0), WAIT);
    const rows = await json<InputRequest[]>(['input', 'list', '--session', s.id]);
    expect(rows.find((r) => r.id === req.id)?.status).toBe('resolved');
    // On the inbox the lease goes as soon as the answer is sent.
    expect(snap().lease).toBeNull();
    expect((await show(s.id)).controller).toBeNull();
  });

  it('events trigger debounced reloads', async () => {
    const s = await newSession();
    const answerer = await other();
    // A window wide enough that the whole turn's reload triggers land in one or two of them.
    await startModel({ reloadDebounceMs: 300 });
    const spy = vi.spyOn(Client.prototype, 'call');
    const ask = (cmd: string): string => `permission Bash {"command":"${cmd}"}`;
    await json(['session', 'send', s.id, `fake: ${ask('a')} | ${ask('b')} | ${ask('c')} | ${ask('d')} | delta done`]);
    // Answer each permission the moment it appears, so the input.* events arrive in a burst.
    const answered = new Set<string>();
    await vi.waitFor(async () => {
      for (const r of await answerer.call<InputRequest[]>('input.list', { session: s.id, status: 'pending' })) {
        if (answered.has(r.id)) continue;
        answered.add(r.id);
        await answerer.call('input.respond', { id: r.id, response: { kind: 'permission', behavior: 'allow', remember: false } });
      }
      expect(answered.size).toBe(4);
      expect((await show(s.id)).session.execution_state).toBe('idle');
    }, { timeout: 5000, interval: 2 });
    await vi.waitFor(() => expect(snap().sessions.find((r) => r.id === s.id)?.execution_state).toBe('idle'), WAIT);
    await sleep(350);
    const reloading = /^(turn|session|input)\.|^runtime\.initialized$/;
    const triggers = snap().ticker.filter((t) => t.ev.session_id === s.id && t.ev.type !== 'session.created' && reloading.test(t.ev.type)).length;
    const lists = methodsCalled(spy).filter((m) => m === 'session.list').length;
    // turn.started, 4 × input.requested, 4 × input.resolved, turn.completed at least.
    expect(triggers).toBeGreaterThanOrEqual(10);
    expect(lists).toBeGreaterThan(0);
    expect(lists).toBeLessThanOrEqual(4);
    expect(lists).toBeLessThan(triggers / 2);
  });

  it('change pushes reload the list of that kind', async () => {
    await startModel();
    expect((await h.runCli(['agent', 'clone', 'librarian', 'librarian-2'])).code).toBe(0);
    await vi.waitFor(() => expect(snap().agents.map((a) => a.definition.name).sort()).toEqual(['librarian', 'librarian-2']), WAIT);
  });

  it('lifecycle actions', async () => {
    const s = await idleSession();
    await startModel();
    model.select('sessions', s.id);
    await json(['session', 'send', s.id, 'fake: wait_ms 5000']);
    await vi.waitFor(() => expect(snap().sessions.find((r) => r.id === s.id)?.execution_state).toBe('running'), WAIT);
    expect(snap().totals.running).toBe(1);

    await model.interrupt();
    await vi.waitFor(() => expect(snap().sessions.find((r) => r.id === s.id)?.execution_state).toBe('interrupted'), WAIT);

    await model.stopSession();
    expect(snap().message?.kind).toBe('ok');
    await vi.waitFor(() => expect(snap().sessions.find((r) => r.id === s.id)?.execution_state).toBe('stopped'), WAIT);

    await model.resume();
    expect(snap().message?.kind).toBe('ok');
    await vi.waitFor(() => expect(snap().sessions.find((r) => r.id === s.id)?.execution_state).toBe('idle'), WAIT);

    await model.complete();
    expect(snap().message?.kind).toBe('ok');
    // Completed sessions are hidden by default (§4.11); toggling shows them.
    expect(snap().hideCompleted).toBe(true);
    expect(snap().sessions.find((r) => r.id === s.id)).toBeUndefined();
    model.toggleHideCompleted();
    expect(snap().hideCompleted).toBe(false);
    expect(snap().sessions.find((r) => r.id === s.id)?.task_status).toBe('completed');
    model.select('sessions', s.id);

    await model.reopen();
    expect(snap().message?.kind).toBe('ok');
    expect(snap().sessions.find((r) => r.id === s.id)?.task_status).toBe('open');

    await model.deleteSession();
    expect(snap().message?.kind).toBe('ok');
    expect(snap().sessions.find((r) => r.id === s.id)).toBeUndefined();

    model.setTab('agents');
    const ws = path.join(h.home.root, 'ws-new');
    mkdirSync(ws, { recursive: true });
    const created = await model.createSession({ agent: 'librarian', task: 'new task', workspace: ws });
    expect(created.task_objective).toBe('new task');
    expect(snap().tab).toBe('sessions');
    expect(snap().selected.sessions).toBe(created.id);
    expect(snap().sessions.some((r) => r.id === created.id)).toBe(true);
  });

  it('a supervisor error becomes an err message instead of a throw', async () => {
    const s = await idleSession();
    await startModel();
    model.select('sessions', s.id);
    await model.interrupt();
    expect(snap().message?.kind).toBe('err');
    expect(snap().message?.text).toMatch(/^E_[A-Z_]+: /);
  });

  it('start reports an older supervisor as E_PROTOCOL_VERSION', async () => {
    const original = Client.prototype.call;
    vi.spyOn(Client.prototype, 'call').mockImplementation(function (this: Client, method: string, params: unknown, opts?: { idempotencyKey?: string }) {
      if (method === 'observe.subscribe_all') return Promise.reject(new AndoError('E_NOT_FOUND', 'unknown method observe.subscribe_all'));
      return original.call(this, method, params, opts);
    } as typeof Client.prototype.call);
    model = new TuiModel({ home: h.home, ...OPTS });
    const err = await model.start().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AndoError);
    expect((err as AndoError).code).toBe('E_PROTOCOL_VERSION');
    expect((err as AndoError).details?.['hint']).toBe('ando server stop && ando server start');
    expect(model.client).toBeNull();
  });

  it('connection loss with the supervisor up reconnects automatically', async () => {
    const s = await idleSession();
    const clients: Client[] = [];
    await startModel({
      connect: async (home, o) => {
        const c = await Client.connect(home, o);
        clients.push(c);
        return c;
      },
    });
    model.select('sessions', s.id);
    await vi.waitFor(() => expect(snap().focused?.show?.session.id).toBe(s.id), WAIT);
    const statuses: string[] = [];
    model.subscribe(() => statuses.push(model.getSnapshot().connection.status));
    clients[0]?.destroySocket();
    await vi.waitFor(() => {
      expect(statuses).toContain('reconnecting');
      expect(snap().connection.status).toBe('connected');
    }, WAIT);
    expect(clients).toHaveLength(2);
    expect(model.client).toBe(clients[1]);

    // Lists reloaded and the global stream re-established: a new session reaches both.
    const fresh = await newSession();
    await vi.waitFor(() => {
      expect(snap().sessions.some((r) => r.id === fresh.id)).toBe(true);
      expect(snap().ticker.some((t) => t.ev.type === 'session.created' && t.ev.session_id === fresh.id)).toBe(true);
    }, WAIT);
    // The focused session's stream is resubscribed from the last seen seq.
    await json(['session', 'send', s.id, 'fake: delta again']);
    await vi.waitFor(() => expect(snap().focused?.events.filter((e) => e.type === 'turn.started')).toHaveLength(2), WAIT);
    const seqs = snap().focused?.events.map((e) => e.seq) ?? [];
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('connection loss with the supervisor down shows disconnected and does not autostart', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ando-tui-'));
    const home = new AndoHome(path.join(dir, 'home'));
    home.init();
    writeYamlAtomic(home.configPath, ConfigSchema.parse({ schema_version: 1, default_harness: 'fake' }));
    const sup = await runSupervisor({ home, version: 'test', runtimes: [new FakeRuntime()], exit: () => {} });
    const m = new TuiModel({ home, ...OPTS });
    try {
      await m.start();
      expect(m.getSnapshot().connection.status).toBe('connected');
      await sup.close();
      await vi.waitFor(() => expect(m.getSnapshot().connection).toMatchObject({ status: 'disconnected' }), WAIT);
      expect(await probeSocket(home.socketPath())).not.toBe('ok');
      expect(readPid(home)).toBeNull();

      await m.reconnect({ autostart: false });
      expect(m.getSnapshot().connection.status).toBe('disconnected');
      expect(m.getSnapshot().message?.kind).toBe('err');
      expect(m.getSnapshot().message?.text).toContain('E_SERVER_UNAVAILABLE');
      expect(readPid(home)).toBeNull();
    } finally {
      await m.stop();
      await sup.close();
      removeTree(dir);
    }
  });

  it('runCommand reloads lists on success', async () => {
    // The definition's name must match the one on the command line.
    const def = path.join(h.home.root, 'b1.yaml');
    writeFileSync(def, readFileSync(LIBRARIAN, 'utf8').replace(/^name: librarian$/m, 'name: b1'));
    await startModel();
    const res = await model.runCommand(`agent create b1 --from ${def}`);
    expect(res.stderr).toBe('');
    expect(res.code).toBe(0);
    expect(snap().agents).toHaveLength(2);
    const refused = await model.runCommand('ui');
    expect(refused.refused).toEqual(expect.any(String));
  });

  it('stop is idempotent and releases the lease', async () => {
    const a = await idleSession();
    await startModel();
    model.select('sessions', a.id);
    await model.send('hello');
    expect((await show(a.id)).controller?.client).toMatch(/^ui#/);
    await model.stop();
    await model.stop();
    await vi.waitFor(async () => expect((await show(a.id)).controller).toBeNull(), WAIT);
    expect(model.client).toBeNull();
  });

  it('a non-Ando error in a fire-and-forget load becomes the footer message, not an unhandled rejection', async () => {
    await startModel();
    const rejections: unknown[] = [];
    const onRejection = (r: unknown): void => void rejections.push(r);
    process.on('unhandledRejection', onRejection);
    try {
      const original = Client.prototype.call;
      vi.spyOn(Client.prototype, 'call').mockImplementation(async function (this: Client, method: string, params: unknown, opts?: { idempotencyKey?: string }) {
        if (method === 'server.status') throw new TypeError('boom from a plain error');
        return original.call(this, method, params, opts);
      } as typeof Client.prototype.call);
      model.setTab('server');
      await vi.waitFor(() => expect(snap().message).toEqual({ kind: 'err', text: expect.stringContaining('boom from a plain error') }), WAIT);
      await sleep(50);
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });
});
