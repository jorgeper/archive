import fs from 'node:fs';
import path from 'node:path';
import type { Options, PermissionResult, PermissionUpdate, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { runWorker, type WorkerCommand, type WorkerEvent } from '../src/index.js';
import { userMessage } from '../src/worker-loop.js';
import { makePrepared, makeSessionDir, makeTmpDir } from './fixtures.js';

const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/sdk-messages.json', import.meta.url), 'utf8')) as Record<string, SDKMessage>;
const fx = (name: string): SDKMessage => fixtures[name] as SDKMessage;
const tick = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

type CanUse = NonNullable<Options['canUseTool']>;

function harness(opts: { interruptError?: Error } = {}) {
  const posted: WorkerEvent[] = [];
  const exits: number[] = [];
  let listener: ((cmd: WorkerCommand) => void) | null = null;
  const queue: Array<SDKMessage | Error | 'end'> = [];
  let wake: (() => void) | null = null;
  const sdk = { options: undefined as Options | undefined, prompt: undefined as AsyncIterable<SDKUserMessage> | undefined, interrupts: 0, closed: false };
  const emit = (m: SDKMessage | Error | 'end'): void => {
    queue.push(m);
    wake?.();
  };
  async function* gen(): AsyncGenerator<SDKMessage, void> {
    for (;;) {
      while (queue.length === 0) await new Promise<void>((r) => (wake = r));
      wake = null;
      const m = queue.shift();
      if (m === 'end') return;
      if (m instanceof Error) throw m;
      if (m !== undefined) yield m;
    }
  }
  const query = ((params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    sdk.options = params.options;
    sdk.prompt = params.prompt;
    return Object.assign(gen(), {
      interrupt: async () => {
        sdk.interrupts++;
        if (opts.interruptError) throw opts.interruptError;
      },
      close: () => {
        sdk.closed = true;
        emit('end');
      },
    });
  }) as unknown as Parameters<typeof runWorker>[0]['query'];
  const control = runWorker({
    port: {
      post: (ev) => posted.push(ev),
      onCommand: (fn) => {
        listener = fn;
      },
      exit: (code) => exits.push(code),
    },
    query,
  });
  const command = (cmd: WorkerCommand): void => {
    if (listener === null) throw new Error('no listener');
    listener(cmd);
  };
  const canUseTool = (): CanUse => {
    const fn = sdk.options?.canUseTool;
    if (fn === undefined) throw new Error('no canUseTool');
    return fn;
  };
  return { posted, exits, sdk, emit, command, canUseTool, crash: control.crash };
}

async function startedHarness(
  env: NodeJS.ProcessEnv = { PATH: '/usr/bin' },
  overrides: Parameters<typeof makePrepared>[0] = {},
  opts: Parameters<typeof harness>[0] = {},
) {
  const h = harness(opts);
  const root = makeTmpDir();
  const prep = makePrepared({ session_dir: makeSessionDir(root), ...overrides });
  h.command({ t: 'start', prep, env });
  await tick();
  return { ...h, prep };
}

const toolOpts = (toolUseID: string, suggestions?: PermissionUpdate[], signal = new AbortController().signal) => ({
  signal,
  toolUseID,
  requestId: `req-${toolUseID}`,
  ...(suggestions ? { suggestions } : {}),
});

describe('runWorker', () => {
  it('writes the plugin, builds options, posts warnings and ready', async () => {
    const h = await startedHarness({ PATH: '/usr/bin' }, { definition: { inherit_user_settings: true } });
    expect(fs.existsSync(path.join(h.prep.session_dir, 'plugin', '.claude-plugin', 'plugin.json'))).toBe(true);
    expect(h.sdk.options?.model).toBe('claude-sonnet-5-5');
    expect(typeof h.sdk.options?.canUseTool).toBe('function');
    expect(typeof h.sdk.options?.stderr).toBe('function');
    expect(h.posted.map((e) => e.t)).toEqual(['warning', 'ready']);
  });

  it('sends images as base64 image blocks before the text block; an image alone has no text block', async () => {
    const shot = { kind: 'image' as const, media_type: 'image/png' as const, name: 'shot.png', data: 'iVBORw0KGgo=', path: '/tmp/x/shot.png' };
    expect(userMessage('what is this?', [shot])).toEqual({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }, { type: 'text', text: 'what is this?' }],
      },
      parent_tool_use_id: null,
    });
    expect(userMessage('', [shot]).message.content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }]);
    expect(userMessage('plain', []).message.content).toBe('plain');

    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'look', attachments: [shot] });
    const it = h.sdk.prompt?.[Symbol.asyncIterator]();
    const first = await it?.next();
    expect(first?.value?.message.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      { type: 'text', text: 'look' },
    ]);
  });

  it('pushes sends into the prompt channel and tags events with the current turn', async () => {
    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    const it = h.sdk.prompt?.[Symbol.asyncIterator]();
    await expect(it?.next()).resolves.toEqual({ done: false, value: { type: 'user', message: { role: 'user', content: 'hello' }, parent_tool_use_id: null } });
    h.emit(fx('init'));
    h.emit(fx('init'));
    h.emit(fx('text_delta'));
    h.emit(fx('result_success'));
    await tick();
    const rest = h.posted.slice(1);
    expect(rest.map((e) => (e.t === 'event' ? e.ev.type : e.t))).toEqual(['runtime.initialized', 'message.delta', 'turn_done']);
    const init = rest[0];
    expect(init?.t === 'event' && init.ev.turn_id).toBe('trn_1');
    expect(init?.t === 'event' && 'provider' in init.ev).toBe(false);
    const done = rest[2];
    expect(done?.t === 'turn_done' && done.outcome).toMatchObject({ turn_id: 'trn_1', status: 'success', cost_usd: 0.0123 });
  });

  it('attaches provider detail and surfaces ignored messages under ANDO_DEBUG_PROVIDER=1', async () => {
    const h = await startedHarness({ PATH: '/usr/bin', ANDO_DEBUG_PROVIDER: '1' });
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    h.emit(fx('text_delta'));
    h.emit(fx('status'));
    await tick();
    const events = h.posted.flatMap((e) => (e.t === 'event' ? [e.ev] : []));
    expect(events[0]).toMatchObject({ type: 'message.delta', provider: { runtime: 'claude-code', detail: fx('text_delta') } });
    expect(events[1]).toMatchObject({ type: 'progress.updated', turn_id: 'trn_1', payload: { debug: true }, provider: { runtime: 'claude-code', detail: fx('status') } });
  });

  it('reports interrupted for the result after an interrupt and denies pending inputs', async () => {
    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    const decision = h.canUseTool()('Bash', { command: 'ls' }, toolOpts('toolu_9'));
    await tick();
    h.command({ t: 'interrupt' });
    await expect(decision).resolves.toEqual({ behavior: 'deny', message: 'interrupted' });
    await tick();
    expect(h.sdk.interrupts).toBe(1);
    h.emit(fx('result_error_during_execution'));
    await tick();
    const done = h.posted.find((e) => e.t === 'turn_done');
    expect(done?.t === 'turn_done' && done.outcome.status).toBe('interrupted');
  });

  it('posts permission inputs and maps allow, deny, and remember', async () => {
    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    const session: PermissionUpdate = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], behavior: 'allow', destination: 'session' };
    const project: PermissionUpdate = { ...session, destination: 'projectSettings' };

    const a = h.canUseTool()('Bash', { command: 'ls' }, toolOpts('toolu_a', [session, project]));
    await tick();
    expect(h.posted.at(-1)).toEqual({
      t: 'input',
      native_ref: 'toolu_a',
      kind: 'permission',
      prompt: { tool_name: 'Bash', input: { command: 'ls' }, suggestions: [session, project] },
      turn_id: 'trn_1',
    });
    h.command({ t: 'respond', native_ref: 'toolu_a', response: { kind: 'permission', behavior: 'allow', remember: true } });
    await expect(a).resolves.toEqual({ behavior: 'allow', updatedInput: { command: 'ls' }, updatedPermissions: [session] });

    const b = h.canUseTool()('Bash', { command: 'rm' }, toolOpts('toolu_b', [project]));
    await tick();
    h.command({ t: 'respond', native_ref: 'toolu_b', response: { kind: 'permission', behavior: 'allow', remember: true } });
    await expect(b).resolves.toEqual({ behavior: 'allow', updatedInput: { command: 'rm' } });
    await tick();
    expect(h.posted.at(-1)).toEqual({
      t: 'event',
      ev: { type: 'progress.updated', turn_id: 'trn_1', payload: { note: 'remember ignored: no session-scoped suggestions' } },
    });

    const c = h.canUseTool()('Bash', { command: 'rm -rf' }, toolOpts('toolu_c'));
    await tick();
    h.command({ t: 'respond', native_ref: 'toolu_c', response: { kind: 'permission', behavior: 'deny', remember: false } });
    await expect(c).resolves.toEqual({ behavior: 'deny', message: 'denied by user' });
  });

  it('maps AskUserQuestion to a question input and passes answers back', async () => {
    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    const input = { questions: [{ question: 'Which file?', header: 'File', multiSelect: undefined, options: [{ label: 'a.md' }] }] };
    const d = h.canUseTool()('AskUserQuestion', input, toolOpts('toolu_q'));
    await tick();
    expect(h.posted.at(-1)).toEqual({
      t: 'input',
      native_ref: 'toolu_q',
      kind: 'question',
      prompt: { questions: [{ question: 'Which file?', header: 'File', multiSelect: false, options: [{ label: 'a.md', description: '' }] }] },
      turn_id: 'trn_1',
    });
    h.command({ t: 'respond', native_ref: 'toolu_q', response: { kind: 'question', answers: { 'Which file?': 'a.md' } } });
    await expect(d).resolves.toEqual({ behavior: 'allow', updatedInput: { ...input, answers: { 'Which file?': 'a.md' } } });
  });

  it('denies an input whose signal aborts, and warns on unknown respond refs', async () => {
    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    const ac = new AbortController();
    const d = h.canUseTool()('Bash', { command: 'ls' }, toolOpts('toolu_s', undefined, ac.signal));
    ac.abort();
    await expect(d).resolves.toEqual({ behavior: 'deny', message: 'interrupted' } satisfies PermissionResult);
    h.command({ t: 'respond', native_ref: 'toolu_s', response: { kind: 'permission', behavior: 'allow', remember: false } });
    await tick();
    expect(h.posted.at(-1)).toMatchObject({ t: 'warning' });
  });

  it('fails the active turn and exits 1 when the SDK stream throws', async () => {
    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    h.sdk.options?.stderr?.('Error [claude-code:unrecognized_model] model x not found\n');
    h.emit(new Error('Claude Code process exited with code 1'));
    await tick();
    const tail = h.posted.slice(-2);
    expect(tail[0]).toMatchObject({ t: 'turn_done', outcome: { turn_id: 'trn_1', status: 'error' } });
    const turnError = tail[0]?.t === 'turn_done' ? tail[0].outcome.error : null;
    expect(turnError).toContain('Claude Code process exited with code 1');
    expect(turnError).toContain('unrecognized_model');
    expect(tail[1]).toEqual({ t: 'fatal', error: turnError });
    expect(h.exits).toEqual([1]);
  });

  it('appends the last 5 redacted stderr lines to the fatal error, keeping marker lines', async () => {
    const tools = { name: 't', definition: { schema_version: 1 as const, type: 'stdio' as const, command: 'x', args: [], env: { TOK: { from_env: 'TOOLS_TOKEN' } } } };
    const h = await startedHarness({ PATH: '/usr/bin', TOOLS_TOKEN: 'super-secret-value-123' }, { snapshot: { mcp_servers: [tools] } });
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    h.sdk.options?.stderr?.('Error [claude-code:unrecognized_model] model x\n');
    h.sdk.options?.stderr?.('line 1\nline 2\n\nline 3\n');
    h.sdk.options?.stderr?.('line 4\nline 5 token=super-secret-value-123\nInvalid API key · Please run /login\n');
    h.emit(new Error('Claude Code process exited with code 1'));
    await tick();
    const fatal = h.posted.find((e) => e.t === 'fatal');
    const done = h.posted.find((e) => e.t === 'turn_done');
    const expected =
      'Claude Code process exited with code 1 (stderr: Error [claude-code:unrecognized_model] model x | line 2 | line 3 | line 4 | line 5 token=[redacted] | Invalid API key · Please run /login)';
    expect(fatal?.t === 'fatal' && fatal.error).toBe(expected);
    expect(done?.t === 'turn_done' && done.outcome.error).toBe(expected);
  });

  it('redacts secrets from the turn_done and fatal errors', async () => {
    const tools = { name: 't', definition: { schema_version: 1 as const, type: 'stdio' as const, command: 'x', args: [], env: { TOK: { from_env: 'TOOLS_TOKEN' } } } };
    const h = await startedHarness({ PATH: '/usr/bin', TOOLS_TOKEN: 'super-secret-value-123' }, { snapshot: { mcp_servers: [tools] } });
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    h.emit(new Error('exited. stderr: token=super-secret-value-123'));
    await tick();
    const done = h.posted.find((e) => e.t === 'turn_done');
    const fatal = h.posted.find((e) => e.t === 'fatal');
    expect(done?.t === 'turn_done' && done.outcome.error).toBe('exited. stderr: token=[redacted]');
    expect(fatal?.t === 'fatal' && fatal.error).toBe('exited. stderr: token=[redacted]');
    expect(JSON.stringify(h.posted)).not.toContain('super-secret-value-123');
  });

  it('ends the turn as interrupted when the SDK interrupt fails', async () => {
    const h = await startedHarness({ PATH: '/usr/bin' }, {}, { interruptError: new Error('control channel closed') });
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    h.command({ t: 'interrupt' });
    await tick();
    expect(h.posted.slice(-2)).toEqual([
      { t: 'warning', message: 'interrupt failed: control channel closed' },
      { t: 'turn_done', outcome: { turn_id: 'trn_1', status: 'interrupted', runtime_session_id: null, usage: null, cost_usd: null, error: null } },
    ]);
    h.emit(fx('result_error_during_execution'));
    await tick();
    expect(h.posted.filter((e) => e.t === 'turn_done')).toHaveLength(1);
  });

  it('crash posts a redacted fatal and exits 1', async () => {
    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    h.crash(new Error('boom Bearer abc.def'));
    expect(h.posted.slice(-2).map((e) => e.t)).toEqual(['turn_done', 'fatal']);
    expect(h.posted.at(-1)).toEqual({ t: 'fatal', error: 'worker crashed: boom Bearer [redacted]' });
    expect(h.exits).toEqual([1]);
  });

  it('posts fatal without turn_done when no turn is active', async () => {
    const h = await startedHarness();
    h.emit(new Error('spawn failed'));
    await tick();
    expect(h.posted.map((e) => e.t)).toEqual(['ready', 'fatal']);
    expect(h.exits).toEqual([1]);
  });

  it('stop ends the channel, closes the query and exits 0', async () => {
    const h = await startedHarness();
    const it = h.sdk.prompt?.[Symbol.asyncIterator]();
    h.command({ t: 'stop' });
    await tick();
    await expect(it?.next()).resolves.toEqual({ done: true, value: undefined });
    expect(h.sdk.closed).toBe(true);
    expect(h.exits).toEqual([0]);
    expect(h.posted.some((e) => e.t === 'fatal')).toBe(false);
  });

  it('stop denies a pending input with stopped', async () => {
    const h = await startedHarness();
    h.command({ t: 'send', turn_id: 'trn_1', text: 'hello' });
    const d = h.canUseTool()('Bash', { command: 'ls' }, toolOpts('toolu_p'));
    await tick();
    h.command({ t: 'stop' });
    await expect(d).resolves.toEqual({ behavior: 'deny', message: 'stopped' });
    expect(h.exits).toEqual([0]);
  });

  it('appends redacted stderr to runtime.stderr.log', async () => {
    const tools = { name: 't', definition: { schema_version: 1 as const, type: 'stdio' as const, command: 'x', args: [], env: { TOK: { from_env: 'TOOLS_TOKEN' } } } };
    const h = await startedHarness({ PATH: '/usr/bin', TOOLS_TOKEN: 'super-secret-value' }, { snapshot: { mcp_servers: [tools] } });
    h.sdk.options?.stderr?.('token=super-secret-value key=sk-ant-abc123\n');
    const log = fs.readFileSync(path.join(h.prep.session_dir, 'runtime.stderr.log'), 'utf8');
    expect(log).toBe('token=[redacted] key=[redacted]\n');
  });
});
