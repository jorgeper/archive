import type * as child_process from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { AuthStatus, RuntimeHandlers, TurnOutcome } from '@ando/core';
import { AndoError, McpDefinitionSchema } from '@ando/protocol';
import { ClaudeRuntime, type WorkerCommand, type WorkerEvent } from '../src/index.js';
import { makePrepared } from './fixtures.js';

class FakeChild extends EventEmitter {
  sent: WorkerCommand[] = [];
  killed: Array<NodeJS.Signals | number | undefined> = [];
  connected = true;
  pid = 4242;
  send(msg: WorkerCommand, cb?: (err: Error | null) => void): boolean {
    this.sent.push(msg);
    cb?.(null);
    return true;
  }
  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed.push(signal);
    return true;
  }
  /** Test control: the worker posts `ev`. */
  post(ev: WorkerEvent): void {
    this.emit('message', ev);
  }
  /** Test control: the worker process exits. */
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.connected = false;
    this.emit('exit', code, signal);
  }
}

const status = (logged_in: boolean): AuthStatus => ({
  runtime: 'claude-code',
  logged_in,
  source: logged_in ? 'claude.ai' : 'none',
  account: null,
  plan: null,
  expires_at: null,
  instructions: logged_in ? '' : 'Run `claude login` to sign in.',
});

function setup(
  opts: { readyTimeoutMs?: number; env?: NodeJS.ProcessEnv; authStatus?: () => Promise<AuthStatus>; authCacheMs?: number } = {},
) {
  const children: FakeChild[] = [];
  const forkCalls: Array<{ path: string; options: unknown }> = [];
  const fork = ((modulePath: string, _args: readonly string[], options: unknown) => {
    const child = new FakeChild();
    children.push(child);
    forkCalls.push({ path: modulePath, options });
    return child as unknown as child_process.ChildProcess;
  }) as unknown as typeof child_process.fork;
  const runtime = new ClaudeRuntime({
    workerPath: '/fake/worker.js',
    fork,
    env: opts.env ?? { PATH: '/usr/bin', ANDO_DEBUG_PROVIDER: '1' },
    readyTimeoutMs: opts.readyTimeoutMs ?? 1000,
    authStatus: opts.authStatus ?? (async () => status(true)),
    ...(opts.authCacheMs === undefined ? {} : { authCacheMs: opts.authCacheMs }),
  });
  const calls = {
    events: [] as Parameters<RuntimeHandlers['onEvent']>[0][],
    inputs: [] as Parameters<RuntimeHandlers['onInputRequested']>[0][],
    outcomes: [] as TurnOutcome[],
    exits: [] as Array<{ code: number | null; reason: string }>,
  };
  const handlers: RuntimeHandlers = {
    onEvent: (ev) => calls.events.push(ev),
    onInputRequested: (req) => calls.inputs.push(req),
    onTurnCompleted: (o) => calls.outcomes.push(o),
    onExit: (info) => calls.exits.push(info),
  };
  const child = (): FakeChild => {
    const c = children[0];
    if (c === undefined) throw new Error('no child forked');
    return c;
  };
  return { runtime, handlers, calls, child, forkCalls };
}

async function started(s: ReturnType<typeof setup>) {
  const prep = makePrepared();
  const pending = s.runtime.start(prep, s.handlers);
  await Promise.resolve();
  s.child().post({ t: 'ready' });
  const handle = await pending;
  return { handle, prep };
}

describe('ClaudeRuntime', () => {
  it('reports its name and full capabilities', () => {
    const { runtime } = setup();
    expect(runtime.name).toBe('claude-code');
    expect(runtime.capabilities()).toEqual({ resume: true, interrupt: true, permissions: true, questions: true, partial_messages: true, images: true });
  });

  it('start forks the worker, sends start, and resolves after ready', async () => {
    const s = setup();
    const prep = makePrepared();
    let resolved = false;
    const pending = s.runtime.start(prep, s.handlers).then((h) => {
      resolved = true;
      return h;
    });
    await new Promise((r) => setImmediate(r));
    expect(resolved).toBe(false);
    expect(s.forkCalls).toEqual([
      {
        path: '/fake/worker.js',
        options: { serialization: 'json', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { PATH: '/usr/bin', ANDO_DEBUG_PROVIDER: '1' } },
      },
    ]);
    expect(s.child().sent).toEqual([{ t: 'start', prep, env: { PATH: '/usr/bin', ANDO_DEBUG_PROVIDER: '1' } }]);
    s.child().post({ t: 'ready' });
    await pending;
    expect(resolved).toBe(true);
  });

  it('send and respondInput post commands', async () => {
    const s = setup();
    const { handle } = await started(s);
    await handle.send({ turn_id: 'trn_1', text: 'hello' });
    await handle.respondInput('toolu_01', { kind: 'permission', behavior: 'allow', remember: false });
    await handle.interrupt();
    expect(s.child().sent.slice(1)).toEqual([
      { t: 'send', turn_id: 'trn_1', text: 'hello', attachments: [] },
      { t: 'respond', native_ref: 'toolu_01', response: { kind: 'permission', behavior: 'allow', remember: false } },
      { t: 'interrupt' },
    ]);
  });

  it('maps worker events to handlers', async () => {
    const s = setup();
    await started(s);
    const c = s.child();
    c.post({ t: 'event', ev: { type: 'message.delta', turn_id: 'trn_1', payload: { text: 'hi' } } });
    c.post({ t: 'warning', message: 'mcp server "x" skipped' });
    c.post({ t: 'input', native_ref: 'toolu_01', kind: 'permission', prompt: { tool_name: 'Bash', input: { command: 'ls' }, suggestions: [] }, turn_id: 'trn_1' });
    const outcome: TurnOutcome = { turn_id: 'trn_1', status: 'success', runtime_session_id: 'abc', usage: null, cost_usd: 0.01, error: null };
    c.post({ t: 'turn_done', outcome });
    expect(s.calls.events).toEqual([
      { type: 'message.delta', turn_id: 'trn_1', payload: { text: 'hi' } },
      { type: 'progress.updated', turn_id: null, payload: { note: 'mcp server "x" skipped' } },
    ]);
    expect(s.calls.inputs).toEqual([
      { native_ref: 'toolu_01', kind: 'permission', prompt: { tool_name: 'Bash', input: { command: 'ls' }, suggestions: [] }, turn_id: 'trn_1' },
    ]);
    expect(s.calls.outcomes).toEqual([outcome]);
  });

  it('child exit calls onExit once', async () => {
    const s = setup();
    await started(s);
    s.child().exit(1);
    s.child().emit('exit', 1, null);
    expect(s.calls.exits).toEqual([{ code: 1, reason: 'exit' }]);
  });

  it('reports a signal exit and a fatal error as the exit reason', async () => {
    const a = setup();
    await started(a);
    a.child().exit(null, 'SIGKILL');
    expect(a.calls.exits).toEqual([{ code: null, reason: 'signal SIGKILL' }]);

    const b = setup();
    await started(b);
    b.child().post({ t: 'fatal', error: 'claude exited' });
    expect(b.calls.exits).toEqual([]);
    b.child().exit(1);
    expect(b.calls.exits).toEqual([{ code: 1, reason: 'fatal: claude exited' }]);
  });

  it('stop posts stop and resolves when the child exits', async () => {
    const s = setup();
    const { handle } = await started(s);
    let stopped = false;
    const pending = handle.stop().then(() => {
      stopped = true;
    });
    await new Promise((r) => setImmediate(r));
    expect(s.child().sent.at(-1)).toEqual({ t: 'stop' });
    expect(stopped).toBe(false);
    s.child().exit(0);
    await pending;
    expect(stopped).toBe(true);
    expect(s.calls.exits).toEqual([{ code: 0, reason: 'exit' }]);
    await handle.stop();
  });

  it('send after the worker exited rejects', async () => {
    const s = setup();
    const { handle } = await started(s);
    s.child().exit(0);
    await expect(handle.send({ turn_id: 'trn_1', text: 'x' })).rejects.toMatchObject({ code: 'E_STATE' });
  });

  it('rejects E_RUNTIME and kills the child when ready does not arrive in time', async () => {
    const s = setup({ readyTimeoutMs: 50 });
    await expect(s.runtime.start(makePrepared(), s.handlers)).rejects.toMatchObject({
      code: 'E_RUNTIME',
      message: 'claude worker did not become ready within 50 ms',
    });
    expect(s.child().killed.length).toBe(1);
  });

  it('ignores worker messages after start was rejected', async () => {
    const s = setup({ readyTimeoutMs: 20 });
    await expect(s.runtime.start(makePrepared(), s.handlers)).rejects.toMatchObject({ code: 'E_RUNTIME' });
    s.child().post({ t: 'event', ev: { type: 'message.delta', turn_id: null, payload: { text: 'late' } } });
    s.child().post({ t: 'warning', message: 'late' });
    s.child().exit(null, 'SIGKILL');
    expect(s.calls.events).toEqual([]);
    expect(s.calls.exits).toEqual([]);
  });

  it('stop SIGKILLs at once when the worker is unreachable', async () => {
    const s = setup();
    const { handle } = await started(s);
    s.child().connected = false;
    await handle.stop();
    expect(s.child().killed).toEqual(['SIGKILL']);
  });

  it('rejects E_RUNTIME when the worker fails before ready', async () => {
    const s = setup();
    const pending = s.runtime.start(makePrepared(), s.handlers);
    await Promise.resolve();
    s.child().post({ t: 'fatal', error: 'boom' });
    await expect(pending).rejects.toMatchObject({ code: 'E_RUNTIME', message: 'claude worker failed to start: boom' });
  });

  it('validate reports MCP servers with missing env', async () => {
    const tools = {
      name: 'project-tools',
      definition: McpDefinitionSchema.parse({ schema_version: 1, type: 'stdio', command: 'tools', env: { TOK: { from_env: 'TOOLS_TOKEN' } } }),
    };
    const { runtime } = setup({ env: { PATH: '/usr/bin' } });
    await expect(runtime.validate(makePrepared({ snapshot: { mcp_servers: [tools] } }))).resolves.toEqual({
      ok: false,
      errors: ['MCP server project-tools needs env TOOLS_TOKEN'],
    });
    await expect(runtime.validate(makePrepared())).resolves.toEqual({ ok: true });
  });

  it('validate throws E_AUTH_REQUIRED with the instructions when not logged in and no API key is set', async () => {
    let probes = 0;
    const { runtime, forkCalls } = setup({
      env: { PATH: '/usr/bin' },
      authStatus: async () => {
        probes++;
        return status(false);
      },
    });
    const err = await runtime.validate(makePrepared()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AndoError);
    expect(err).toMatchObject({
      code: 'E_AUTH_REQUIRED',
      message: 'Claude runtime is not logged in',
      details: { instructions: 'Run `claude login` to sign in.', source: 'none' },
    });
    // A failed probe is not cached: a login made since is seen by the next start.
    await expect(runtime.validate(makePrepared())).rejects.toMatchObject({ code: 'E_AUTH_REQUIRED' });
    expect(probes).toBe(2);
    expect(forkCalls).toHaveLength(0);
  });

  it('validate skips the login probe when ANTHROPIC_API_KEY is set', async () => {
    let probes = 0;
    const { runtime } = setup({
      env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'placeholder' },
      authStatus: async () => {
        probes++;
        return status(false);
      },
    });
    await expect(runtime.validate(makePrepared())).resolves.toEqual({ ok: true });
    expect(probes).toBe(0);
  });

  it('validate caches a logged-in probe for authCacheMs', async () => {
    let probes = 0;
    const probe = async (): Promise<AuthStatus> => {
      probes++;
      return status(true);
    };
    const cached = setup({ env: { PATH: '/usr/bin' }, authStatus: probe });
    await cached.runtime.validate(makePrepared());
    await cached.runtime.validate(makePrepared());
    expect(probes).toBe(1);

    probes = 0;
    const uncached = setup({ env: { PATH: '/usr/bin' }, authStatus: probe, authCacheMs: 0 });
    await uncached.runtime.validate(makePrepared());
    await new Promise((r) => setTimeout(r, 2));
    await uncached.runtime.validate(makePrepared());
    expect(probes).toBe(2);
    // authStatus() uses the same probe, uncached.
    await expect(uncached.runtime.authStatus()).resolves.toMatchObject({ logged_in: true });
    expect(probes).toBe(3);
  });
});
