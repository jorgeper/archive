import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AndoEvent, AndoError, type InputRequest, type SessionRecord } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import { acquireAttach } from '../src/commands/attach.js';
import { AttachApp } from '../src/ui/attach/AttachApp.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));

const PERMISSION = 'fake: permission Bash {"command":"ls"} | delta done';
const QUESTIONS =
  'fake: question {"questions":[' +
  '{"question":"Which?","header":"Pick","multiSelect":false,"options":[{"label":"Summary","description":"short"},{"label":"Full","description":"long"}]},' +
  '{"question":"Tags?","header":"Tags","multiSelect":true,"options":[{"label":"alpha","description":""},{"label":"beta","description":""},{"label":"gamma","description":""}]}' +
  ']} | delta ok';
const DOWN = '\u001b[B';

type Show = { session: SessionRecord; pending_inputs: InputRequest[]; controller: { client: string } | null };

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');

const WAIT = { timeout: 5000, interval: 20 };

describe('ando session attach', () => {
  let h: Harness;
  let wsCount = 0;
  const clients: Client[] = [];

  const json = async <T,>(argv: string[]): Promise<T> => {
    const r = await h.runCli([...argv, '--json']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    return JSON.parse(r.stdout) as T;
  };
  const show = (id: string): Promise<Show> => json<Show>(['session', 'show', id]);
  const newSession = async (): Promise<SessionRecord> => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return json<SessionRecord>(['session', 'create', '--agent', 'librarian', '--task', 'file my notes', '--workspace', ws]);
  };
  const connect = async (): Promise<Client> => {
    const c = await Client.connect(h.home, { autostart: false, clientName: 'test' });
    clients.push(c);
    return c;
  };
  /** A session paused on the first input request of `script`. */
  const waitingSession = async (script: string): Promise<SessionRecord> => {
    const s = await newSession();
    await json(['session', 'send', s.id, script]);
    await vi.waitFor(async () => {
      const cur = await show(s.id);
      expect(cur.session.execution_state).toBe('waiting_for_input');
      expect(cur.pending_inputs).toHaveLength(1);
    }, WAIT);
    return s;
  };

  beforeAll(async () => {
    h = await startHarness();
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(0);
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN])).code).toBe(0);
  });
  afterAll(async () => {
    for (const c of clients) c.close();
    await h.close();
  });

  it('shows a pending permission at once, answers it by key, sends a message and detaches releasing the lease', async () => {
    const s = await waitingSession(PERMISSION);
    const client = await connect();
    const { lease_id, session, pending } = await acquireAttach(client, s.id);
    expect(pending).toHaveLength(1);
    expect((await show(s.id)).controller).not.toBeNull();
    const onExit = vi.fn();
    const app = render(
      <AttachApp
        client={client}
        sessionId={s.id}
        leaseId={lease_id}
        clientName="cli"
        onExit={onExit}
        initialPending={pending}
        initialSession={session}
        after={Math.max(0, session.last_event_seq - 50)}
        color={false}
      />,
    );
    try {
      // Shown from initialPending, before any poll or event arrives.
      expect(plain(app.lastFrame())).toContain('Bash');
      expect(plain(app.lastFrame())).toContain('[a]llow');
      expect(plain(app.lastFrame())).toContain('"command": "ls"');
      expect(plain(app.lastFrame())).toMatch(/waiting_for_input · claude-sonnet-5-5 · 1 pending · \/help/);

      app.stdin.write('d');
      const req = pending[0] as InputRequest;
      await vi.waitFor(async () => {
        const rows = await json<InputRequest[]>(['input', 'list', '--session', s.id]);
        const r = rows.find((x) => x.id === req.id);
        expect(r?.status).toBe('resolved');
        expect(r?.response).toMatchObject({ kind: 'permission', behavior: 'deny' });
      }, WAIT);
      await vi.waitFor(() => {
        const f = plain(app.lastFrame());
        expect(f).not.toContain('[a]llow');
        expect(f).toMatch(/idle · \S+ · 0 pending · \/help/);
      }, WAIT);

      app.stdin.write('hello');
      await vi.waitFor(() => expect(plain(app.lastFrame())).toContain('› hello'), WAIT);
      app.stdin.write('\r');
      await vi.waitFor(async () => {
        const events = await client.call<AndoEvent[]>('session.events', { id: s.id, after: 0 });
        const started = events.filter((e) => e.type === 'turn.started');
        expect(started.map((e) => e.payload['text'])).toEqual([PERMISSION, 'hello']);
        expect(events.at(-1)?.type).toBe('turn.completed');
      }, WAIT);
      // The echo lands in the log on a line of its own; the composer is cleared.
      await vi.waitFor(() => {
        const f = plain(app.lastFrame());
        expect(f).toMatch(/^hello$/m);
        expect(f).not.toContain('› hello');
      }, WAIT);

      app.stdin.write('/detach');
      await vi.waitFor(() => expect(plain(app.lastFrame())).toContain('› /detach'), WAIT);
      app.stdin.write('\r');
      await vi.waitFor(() => expect(onExit).toHaveBeenCalledWith('detached'), WAIT);
      expect(onExit).toHaveBeenCalledTimes(1);
      await vi.waitFor(async () => {
        const cur = await show(s.id);
        expect(cur.controller).toBeNull();
        expect(cur.session.execution_state).toBe('idle');
      }, WAIT);
    } finally {
      app.unmount();
      client.close();
    }
  });

  it('answers questions with arrow keys, space toggles and enter', async () => {
    const s = await waitingSession(QUESTIONS);
    const client = await connect();
    const { lease_id, pending } = await acquireAttach(client, s.id);
    const onExit = vi.fn();
    const app = render(
      <AttachApp client={client} sessionId={s.id} leaseId={lease_id} clientName="cli" onExit={onExit} initialPending={pending} color={false} />,
    );
    const frame = (): string => plain(app.lastFrame());
    try {
      expect(frame()).toContain('Which?');
      expect(frame()).toMatch(/› Summary/);
      app.stdin.write(DOWN);
      await vi.waitFor(() => expect(frame()).toMatch(/› Full/), WAIT);
      app.stdin.write('\r');
      await vi.waitFor(() => expect(frame()).toContain('Tags?'), WAIT);
      app.stdin.write('\r');
      await vi.waitFor(() => expect(frame()).toContain('select at least one'), WAIT);
      app.stdin.write(' ');
      await vi.waitFor(() => expect(frame()).toMatch(/\[x\] alpha/), WAIT);
      app.stdin.write(DOWN);
      await vi.waitFor(() => expect(frame()).toMatch(/› \[ \] beta/), WAIT);
      app.stdin.write(DOWN);
      await vi.waitFor(() => expect(frame()).toMatch(/› \[ \] gamma/), WAIT);
      app.stdin.write(' ');
      await vi.waitFor(() => expect(frame()).toMatch(/\[x\] gamma/), WAIT);
      app.stdin.write('\r');
      const req = pending[0] as InputRequest;
      await vi.waitFor(async () => {
        const r = await client.call<InputRequest>('input.show', { id: req.id });
        expect(r.status).toBe('resolved');
        expect(r.response).toEqual({ kind: 'question', answers: { 'Which?': 'Full', 'Tags?': ['alpha', 'gamma'] } });
      }, WAIT);
      await vi.waitFor(() => expect(frame()).not.toContain('Tags?'), WAIT);
      app.stdin.write('\u0003');
      await vi.waitFor(() => expect(onExit).toHaveBeenCalledWith('detached'), WAIT);
      await vi.waitFor(async () => expect((await show(s.id)).controller).toBeNull(), WAIT);
    } finally {
      app.unmount();
      client.close();
    }
  });

  it('Tab moves the keyboard to the composer and back; m denies with a message; an aborted signal detaches', async () => {
    const s = await waitingSession(PERMISSION);
    const client = await connect();
    const { lease_id, pending } = await acquireAttach(client, s.id);
    const req = pending[0] as InputRequest;
    const onExit = vi.fn();
    const eof = new AbortController();
    const app = render(
      <AttachApp
        client={client}
        sessionId={s.id}
        leaseId={lease_id}
        clientName="cli"
        onExit={onExit}
        initialPending={pending}
        color={false}
        signal={eof.signal}
      />,
    );
    const frame = (): string => plain(app.lastFrame());
    try {
      await vi.waitFor(() => expect(frame()).toMatch(/waiting_for_input · \S+ · 1 pending/), WAIT);
      app.stdin.write('\t');
      await vi.waitFor(() => expect(frame()).toContain('(Tab to answer)'), WAIT);
      app.stdin.write('a');
      await vi.waitFor(() => expect(frame()).toContain('› a'), WAIT);
      // The composer took the key: the request is still pending, and a message is refused while the turn runs.
      expect((await client.call<InputRequest>('input.show', { id: req.id })).status).toBe('pending');
      app.stdin.write('\r');
      await vi.waitFor(() => expect(frame()).toContain('busy; /interrupt to cancel'), WAIT);
      expect(frame()).toContain('› a');
      app.stdin.write('\t');
      await vi.waitFor(() => expect(frame()).toContain('Tab: composer'), WAIT);
      app.stdin.write('m');
      await vi.waitFor(() => expect(frame()).toContain('deny with message (enter sends'), WAIT);
      app.stdin.write('not now');
      await vi.waitFor(() => expect(frame()).toContain('not now'), WAIT);
      app.stdin.write('\r');
      await vi.waitFor(async () => {
        const r = await client.call<InputRequest>('input.show', { id: req.id });
        expect(r.status).toBe('resolved');
        expect(r.response).toMatchObject({ kind: 'permission', behavior: 'deny', message: 'not now' });
      }, WAIT);
      // The refused message was kept, never sent.
      expect(frame()).toContain('› a');
      const events = await client.call<AndoEvent[]>('session.events', { id: s.id, after: 0 });
      expect(events.filter((e) => e.type === 'turn.started')).toHaveLength(1);
      eof.abort();
      await vi.waitFor(() => expect(onExit).toHaveBeenCalledWith('detached'), WAIT);
      await vi.waitFor(async () => expect((await show(s.id)).controller).toBeNull(), WAIT);
    } finally {
      app.unmount();
      client.close();
    }
  });

  it('a second client cannot acquire a session another client controls', async () => {
    const s = await newSession();
    const first = await connect();
    const second = await connect();
    const { lease_id } = await acquireAttach(first, s.id);
    const err = await acquireAttach(second, s.id).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AndoError);
    expect((err as AndoError).code).toBe('E_CONTROLLER_HELD');
    expect((err as AndoError).exitCode).toBe(4);
    expect((err as AndoError).message).toMatch(/controlled by test#\d+ since \d{4}-/);
    await first.call('control.release', { lease_id });
    first.close();
    second.close();
  });

  it('refuses to attach without an interactive terminal (exit 5)', async () => {
    const s = await newSession();
    const r = await h.runCli(['session', 'attach', s.id]);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('attach needs an interactive terminal');
    expect(r.stderr).toContain(`ando session observe ${s.id} --follow`);
    const alias = await h.runCli(['attach', s.id, '--json']);
    expect(alias.code).toBe(5);
    expect(JSON.parse(alias.stderr)).toMatchObject({ error: { code: 'E_VALIDATION' } });
    expect((await show(s.id)).controller).toBeNull();
  });
});
