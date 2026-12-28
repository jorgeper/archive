import { ProtocolClient } from '@ando/client';
import type { SessionRecord } from '@ando/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from '../src/model/snapshot.js';
import { type DesktopModelOptions, DesktopModel } from '../src/model/model.js';
import { nodeTransport } from './helpers/node-transport.js';
import { type StubNative, stubNative } from './helpers/stub-native.js';
import { type FakeSupervisor, startFakeSupervisor } from './helpers/supervisor.js';

const AGENT = { schema_version: 1, name: 'a1', system_prompt: 'You help.', model: { default: 'claude-sonnet-5-5' } };
const WAIT = { timeout: 5000, interval: 10 };

describe('DesktopModel recovery', () => {
  let f: FakeSupervisor;
  let native: StubNative;
  let model: DesktopModel | undefined;
  let statuses: Connection[];
  const raws: ProtocolClient[] = [];
  const snap = () => (model as DesktopModel).getSnapshot();

  const raw = async (): Promise<ProtocolClient> => {
    const c = await ProtocolClient.open(await nodeTransport(f.home.socketPath()), { clientName: 'admin' });
    raws.push(c);
    return c;
  };
  const build = (restart: (() => Promise<void>) | undefined, extra: Partial<DesktopModelOptions> = {}): DesktopModel => {
    native = stubNative({ home: f.home.root, socketPath: f.home.socketPath(), ...(restart === undefined ? {} : { restart }) });
    const m = new DesktopModel({ native, home: f.home.root, reloadDebounceMs: 20, selectDebounceMs: 20, pollMs: 60_000, reconnectDelaysMs: [20, 40, 80], ...extra });
    statuses = [];
    m.subscribe(() => {
      const c = m.getSnapshot().connection;
      if (statuses.at(-1) !== c) statuses.push(c);
    });
    model = m;
    return m;
  };
  const kinds = (): string[] => statuses.map((c) => c.status).filter((s, i, all) => s !== all[i - 1]);

  beforeEach(async () => {
    f = await startFakeSupervisor();
  });
  afterEach(async () => {
    await model?.stop();
    model = undefined;
    for (const c of raws.splice(0)) c.close();
    await f.close();
  });

  it('a dropped connection with the supervisor still running reconnects with backoff and resubscribes (feed keeps flowing)', async () => {
    await build(() => f.restart()).start();
    expect(snap().connection.status).toBe('connected');
    native.transports[0]?.destroy();
    await vi.waitFor(() => expect(native.transports).toHaveLength(2), WAIT);
    await vi.waitFor(() => expect(snap().connection.status).toBe('connected'), WAIT);
    expect(statuses).toContainEqual({ status: 'reconnecting', attempt: 1 });
    expect(native.calls['startSupervisor']).toBeUndefined();
    const admin = await raw();
    await admin.call('agent.create', { definition: AGENT });
    const s = await admin.call<SessionRecord>('session.create', { agent: 'a1', task: 't', workspace: f.ws, allow_shared_workspace: true, harness: 'fake' });
    await vi.waitFor(() => {
      expect(snap().feed.some((e) => e.ev.type === 'session.created' && e.ev.session_id === s.id)).toBe(true);
      expect(snap().sessions.some((r) => r.id === s.id)).toBe(true);
    }, WAIT);
  });

  it('a stopped supervisor ends in disconnected with reason supervisor not running; reconnect() does not start one', async () => {
    await build(() => f.restart()).start();
    await f.sup.close();
    await vi.waitFor(() => expect(snap().connection).toEqual({ status: 'disconnected', reason: 'supervisor not running' }), WAIT);
    expect(kinds()).toContain('reconnecting');
    await model?.reconnect();
    expect(snap().connection).toEqual({ status: 'disconnected', reason: 'supervisor not running' });
    expect(native.calls['startSupervisor']).toBeUndefined();
  });

  it('start() with no supervisor goes starting → calls native.startSupervisor → connected', async () => {
    await f.sup.close();
    await build(() => f.restart()).start();
    expect(snap().connection.status).toBe('connected');
    expect(kinds()).toEqual(['connecting', 'starting', 'connecting', 'connected']);
    expect(native.calls['startSupervisor']).toEqual([[f.home.root]]);
    expect(snap().server.status?.version).toBe('test');
  });

  it('a failed startSupervisor ({ok:false, error}) ends disconnected with that error', async () => {
    await f.sup.close();
    await build(async () => {
      throw new Error('ando: command not found');
    }).start();
    expect(snap().connection).toEqual({ status: 'disconnected', reason: 'ando: command not found' });
    expect(native.calls['startSupervisor']).toHaveLength(1);
  });

  it('stopServer() marks the following disconnect as expected (no reconnect attempts)', async () => {
    await build(() => f.restart()).start();
    await model?.stopServer();
    await vi.waitFor(() => expect(snap().connection).toEqual({ status: 'disconnected', reason: 'supervisor stopped' }), WAIT);
    expect(kinds()).not.toContain('reconnecting');
    expect(snap().toasts.map((t) => t.text)).toContain('supervisor stopping');
    expect(native.transports).toHaveLength(1);
  });

  it('restartServer() stops then starts; E_BUSY toasts and keeps the connection', async () => {
    await build(() => f.restart()).start();
    await model?.restartServer();
    expect(snap().connection.status).toBe('connected');
    expect(native.calls['startSupervisor']).toHaveLength(1);
    expect(native.transports).toHaveLength(2);
    expect(kinds()).not.toContain('reconnecting');
    expect(kinds().slice(-3)).toEqual(['starting', 'connecting', 'connected']);

    // A live worker refuses a graceful stop.
    const admin = await raw();
    await admin.call('agent.create', { definition: AGENT });
    const s = await admin.call<SessionRecord>('session.create', { agent: 'a1', task: 't', workspace: f.ws, allow_shared_workspace: true, harness: 'fake' });
    await admin.call('session.send', { id: s.id, text: 'fake: delta hi' });
    await model?.restartServer();
    expect(snap().toasts.at(-1)).toMatchObject({ kind: 'err', text: expect.stringMatching(/^E_BUSY: 1 session worker/) });
    expect(snap().connection.status).toBe('connected');
    expect(native.calls['startSupervisor']).toHaveLength(1);
  });
});
