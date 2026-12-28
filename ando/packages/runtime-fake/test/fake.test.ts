import { AndoError } from '@ando/protocol';
import { describe, expect, it, vi } from 'vitest';
import { FakeRuntime, parseScript } from '../src/index.js';
import { makeHandlers, makePrepared } from './helpers.js';

const types = (h: ReturnType<typeof makeHandlers>) => h.handlers.onEvent.mock.calls.map((c) => c[0].type);

describe('parseScript', () => {
  it('parses every step kind', () => {
    expect(
      parseScript(
        'fake: delta hi | tool Bash {"command":"ls"} | permission Bash {"a":1} | wait_ms 5 | fail boom | exit 3',
      ),
    ).toEqual([
      { kind: 'delta', text: 'hi' },
      { kind: 'tool', name: 'Bash', input: { command: 'ls' } },
      { kind: 'permission', tool_name: 'Bash', input: { a: 1 } },
      { kind: 'wait_ms', ms: 5 },
      { kind: 'fail', error: 'boom' },
      { kind: 'exit', code: 3 },
    ]);
  });
  it('echoes non-script text', () => {
    expect(parseScript('hello | there')).toEqual([{ kind: 'delta', text: 'hello | there' }]);
  });
  it('rejects malformed segments', () => {
    for (const bad of ['fake: bogus x', 'fake: tool Bash notjson', 'fake: wait_ms abc', 'fake: exit']) {
      try {
        parseScript(bad);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(AndoError);
        expect((e as AndoError).code).toBe('E_VALIDATION');
        expect((e as AndoError).details).toHaveProperty('segment');
      }
    }
  });
});

describe('FakeRuntime', () => {
  it('reports capabilities and auth', async () => {
    const rt = new FakeRuntime({ resumeSupported: false });
    expect(rt.capabilities()).toEqual({ resume: false, interrupt: true, permissions: true, questions: true, partial_messages: true, images: true });
    expect((await rt.authStatus()).logged_in).toBe(true);
    expect(await rt.validate(makePrepared())).toEqual({ ok: true });
  });

  it('acknowledges images with a progress note before the script runs', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared('s9'), h.handlers);
    const shot = { kind: 'image' as const, media_type: 'image/png' as const, name: 'shot.png', data: 'iVBORw0KGgo=', path: '/tmp/x/shot.png' };
    await handle.send({ turn_id: 't1', text: 'fake: delta a', attachments: [shot] });
    await h.completed();
    expect(types(h)).toEqual(['runtime.initialized', 'progress.updated', 'message.delta', 'message.completed']);
    expect(h.handlers.onEvent.mock.calls[1]?.[0]).toMatchObject({ turn_id: 't1', payload: { note: 'received 1 image', attachments: ['shot.png'] } });
  });

  it('emits events in order and completes', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared('s9'), h.handlers);
    expect(h.handlers.onEvent.mock.calls[0]?.[0]).not.toHaveProperty('provider');
    expect(h.handlers.onEvent.mock.calls[0]?.[0]).toMatchObject({
      type: 'runtime.initialized',
      turn_id: null,
      payload: { runtime_session_id: 'fake-s9', model: 'fake' },
    });
    await handle.send({ turn_id: 't1', text: 'fake: delta a | delta b' });
    expect(h.handlers.onEvent).toHaveBeenCalledTimes(1); // only runtime.initialized: send() resolves before the walk starts
    const out = await h.completed();
    expect(out).toMatchObject({ turn_id: 't1', status: 'success', runtime_session_id: 'fake-s9', error: null });
    expect(types(h)).toEqual(['runtime.initialized', 'message.delta', 'message.delta', 'message.completed']); // turn.started is the runner's
    expect(h.handlers.onEvent.mock.calls.at(-1)?.[0].payload).toEqual({ text: 'ab' });
  });

  it('allows back-to-back turns, even from inside onTurnCompleted', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    await handle.send({ turn_id: 't1', text: 'fake: delta one' });
    expect((await h.completed()).turn_id).toBe('t1');
    h.reset();
    await handle.send({ turn_id: 't2', text: 'fake: delta two' });
    expect((await h.completed()).turn_id).toBe('t2');
    const texts = h.handlers.onEvent.mock.calls.map((c) => c[0]).filter((e) => e.type === 'message.completed').map((e) => e.payload.text);
    expect(texts).toEqual(['one', 'two']);
  });

  it('reports a throwing handler as a single error outcome', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const h = makeHandlers();
      h.handlers.onEvent.mockImplementation((ev) => {
        if (ev.type === 'message.delta') throw new Error('handler boom');
      });
      const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
      await handle.send({ turn_id: 't1', text: 'fake: delta a | delta b' });
      expect(await h.completed()).toMatchObject({ status: 'error', error: 'handler boom' });
      await new Promise((r) => setTimeout(r, 20));
      expect(h.handlers.onTurnCompleted).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('emits tool pairs', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    await handle.send({ turn_id: 't1', text: 'fake: tool Bash {"command":"ls"}' });
    await h.completed();
    const evs = h.handlers.onEvent.mock.calls.map((c) => c[0]);
    expect(evs.find((e) => e.type === 'tool.started').payload).toEqual({ tool_name: 'Bash', input: { command: 'ls' } });
    expect(evs.find((e) => e.type === 'tool.completed').payload).toEqual({ tool_name: 'Bash', is_error: false });
  });

  it('pauses on permission until respondInput; deny appends [denied]', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    await handle.send({ turn_id: 't1', text: 'fake: delta x | permission Bash {"command":"ls"}' });
    await vi.waitFor(() => expect(h.handlers.onInputRequested).toHaveBeenCalledTimes(1));
    expect(h.handlers.onInputRequested.mock.calls[0]?.[0]).toEqual({
      native_ref: 'fake-t1-1',
      kind: 'permission',
      prompt: { tool_name: 'Bash', input: { command: 'ls' }, suggestions: [] },
      turn_id: 't1',
    });
    expect(h.handlers.onTurnCompleted).not.toHaveBeenCalled();
    await expect(handle.respondInput('nope', { kind: 'permission', behavior: 'allow', remember: false })).rejects.toMatchObject({ code: 'E_NOT_FOUND' });
    await handle.respondInput('fake-t1-1', { kind: 'permission', behavior: 'deny', remember: false });
    expect((await h.completed()).status).toBe('success');
    expect(h.handlers.onEvent.mock.calls.at(-1)?.[0].payload).toEqual({ text: 'x[denied]' });
  });

  it('question answers are appended', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    const q = { questions: [{ question: 'Q?', header: 'H', multiSelect: false, options: [{ label: 'a', description: 'A' }] }] };
    await handle.send({ turn_id: 't1', text: `fake: delta x | question ${JSON.stringify(q)}` });
    await vi.waitFor(() => expect(h.handlers.onInputRequested).toHaveBeenCalled());
    expect(h.handlers.onInputRequested.mock.calls[0]?.[0]).toMatchObject({ kind: 'question', prompt: q });
    await handle.respondInput('fake-t1-1', { kind: 'question', answers: { 'Q?': 'a' } });
    await h.completed();
    expect(h.handlers.onEvent.mock.calls.at(-1)?.[0].payload.text).toBe('x\n[answered] {"Q?":"a"}');
  });

  it('interrupt cancels wait_ms quickly', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    await handle.send({ turn_id: 't1', text: 'fake: wait_ms 5000' });
    const t0 = Date.now();
    await handle.interrupt();
    expect((await h.completed()).status).toBe('interrupted');
    expect(Date.now() - t0).toBeLessThan(100);
    expect(types(h)).toContain('turn.interrupted');
  });

  it('interrupt drops a pending permission; no-op when idle', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    await handle.interrupt();
    await handle.send({ turn_id: 't1', text: 'fake: permission Bash {}' });
    await vi.waitFor(() => expect(h.handlers.onInputRequested).toHaveBeenCalled());
    await handle.interrupt();
    expect((await h.completed()).status).toBe('interrupted');
    await expect(handle.respondInput('fake-t1-1', { kind: 'permission', behavior: 'allow', remember: false })).rejects.toMatchObject({ code: 'E_NOT_FOUND' });
  });

  it('fail yields error outcome', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    await handle.send({ turn_id: 't1', text: 'fake: fail kaput' });
    expect(await h.completed()).toMatchObject({ status: 'error', error: 'kaput' });
  });

  it('exit calls onExit without completing the turn', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    await handle.send({ turn_id: 't1', text: 'fake: exit 3' });
    await vi.waitFor(() => expect(h.handlers.onExit).toHaveBeenCalledWith({ code: 3, reason: 'exited' }));
    expect(h.handlers.onTurnCompleted).not.toHaveBeenCalled();
  });

  it('send while active rejects E_BUSY; stop exits once', async () => {
    const h = makeHandlers();
    const handle = await new FakeRuntime().start(makePrepared(), h.handlers);
    await handle.send({ turn_id: 't1', text: 'fake: wait_ms 5000' });
    await expect(handle.send({ turn_id: 't2', text: 'x' })).rejects.toMatchObject({ code: 'E_BUSY' });
    await handle.stop();
    await handle.stop();
    expect((await h.completed()).status).toBe('interrupted');
    expect(h.handlers.onExit).toHaveBeenCalledTimes(1);
    expect(h.handlers.onExit).toHaveBeenCalledWith({ code: 0, reason: 'stopped' });
  });
});
