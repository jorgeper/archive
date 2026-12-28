import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { unlockTree } from '@ando/core';
import type { AndoEvent, InputRequest, SessionRecord } from '@ando/protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));

type Show = { session: SessionRecord; pending_inputs: InputRequest[]; controller: { client: string } | null };

const QUESTION =
  'fake: question {"questions":[{"question":"Which?","header":"Pick","multiSelect":false,"options":[{"label":"Summary","description":"d"},{"label":"Full","description":"d"}]}]} | delta ok';
const TWO_QUESTIONS =
  'fake: question {"questions":[{"question":"A?","header":"A","multiSelect":false,"options":[{"label":"x","description":"d"}]},{"question":"B?","header":"B","multiSelect":false,"options":[{"label":"y","description":"d"}]}]} | delta ok';

const parseNdjson = (s: string): AndoEvent[] =>
  s
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as AndoEvent);

describe('ando session / input / approval', () => {
  let h: Harness;
  let wsCount = 0;

  const json = async <T>(argv: string[]): Promise<T> => {
    const r = await h.runCli([...argv, '--json']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    return JSON.parse(r.stdout) as T;
  };
  const show = (id: string): Promise<Show> => json<Show>(['session', 'show', id]);
  const waitFor = async <T>(probe: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 5000): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const v = await probe();
      if (ok(v)) return v;
      if (Date.now() > deadline) throw new Error(`waitFor timed out: ${JSON.stringify(v)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const waitState = (id: string, state: string): Promise<Show> => waitFor(() => show(id), (s) => s.session.execution_state === state);
  const newSession = async (): Promise<SessionRecord> => {
    const ws = path.join(h.home.root, `ws-${++wsCount}`);
    mkdirSync(ws, { recursive: true });
    return json<SessionRecord>(['session', 'create', '--agent', 'librarian', '--task', 'file my notes', '--workspace', ws]);
  };
  const pendingInput = (id: string): Promise<InputRequest> =>
    waitFor(() => show(id), (s) => s.pending_inputs.length === 1).then((s) => s.pending_inputs[0] as InputRequest);

  beforeAll(async () => {
    h = await startHarness();
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(0);
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN])).code).toBe(0);
  });
  afterAll(async () => {
    await h.close();
  });

  it('create resolves a relative --workspace against the CLI cwd', async () => {
    const ws = path.join(h.home.root, 'ws-relative');
    mkdirSync(ws, { recursive: true });
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(ws);
    try {
      const s = await json<SessionRecord>(['session', 'create', '--agent', 'librarian', '--task', 't', '--workspace', '.']);
      expect(s.workspace).toBe(ws);
    } finally {
      cwd.mockRestore();
    }
  });

  it("create without --workspace uses the agent's workspace.default, else E_VALIDATION", async () => {
    const ws = path.join(h.home.root, 'ws-default');
    mkdirSync(ws, { recursive: true });
    const file = path.join(h.home.root, 'homed.yaml');
    writeFileSync(
      file,
      `schema_version: 1\nname: homed\nsystem_prompt: You help.\nmodel:\n  default: claude-sonnet-5-5\nworkspace:\n  default: ${JSON.stringify(ws)}\n`,
    );
    expect((await h.runCli(['agent', 'create', 'homed', '--from', file])).code).toBe(0);
    const s = await json<SessionRecord>(['session', 'create', '--agent', 'homed', '--task', 't']);
    expect(s.workspace).toBe(ws);

    const r = await h.runCli(['session', 'create', '--agent', 'librarian', '--task', 't']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('error[E_VALIDATION]: agent has no default workspace; pass --workspace');
  });

  it('create makes a created session with no worker; list and show render it', async () => {
    const ws = path.join(h.home.root, 'ws-create');
    mkdirSync(ws, { recursive: true });
    const r = await h.runCli(['session', 'create', '--agent', 'librarian', '--task', 'file my notes', '--workspace', ws]);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const id = /session (ses_[0-9a-z]+)/.exec(r.stdout)?.[1] ?? '';
    expect(id).not.toBe('');
    expect(r.stdout).toContain(`next: ando session send ${id} "…"`);
    const s = await show(id);
    expect(s.session.execution_state).toBe('created');
    expect(s.pending_inputs).toEqual([]);
    expect((await json<{ live_sessions: number }>(['server', 'status'])).live_sessions).toBe(0);

    const l = await h.runCli(['session', 'list']);
    expect(l.code).toBe(0);
    expect(l.stdout).toMatch(/ID\s+AGENT\s+STATE\s+TASK\s+COST\s+PENDING\s+UPDATED/);
    expect(l.stdout).toContain(id);
    expect(l.stdout).toContain(s.session.updated_at);
    expect(Array.isArray(await json<unknown[]>(['session', 'list']))).toBe(true);

    const hs = await h.runCli(['session', 'show', id]);
    expect(hs.code).toBe(0);
    expect(hs.stdout).toContain('librarian@1');
    expect(hs.stdout).toContain('pending inputs: 0');
    expect(hs.stdout).toContain('controller: none');
    expect(hs.stdout).not.toMatch(/\u001b\[/);
  });

  it('list shows COST and PENDING columns', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: permission Bash {"command":"ls"} | delta done']);
    await pendingInput(s.id);
    const r = await h.runCli(['session', 'list']);
    expect(r.stdout).toMatch(/COST\s+PENDING/);
    const row = r.stdout.split('\n').find((l) => l.includes(s.id)) ?? '';
    expect(row).toMatch(/\$0\.\d+\s+1\s/);
    const j = await json<Array<{ id: string; pending_inputs: number }>>(['session', 'list']);
    expect(j.find((x) => x.id === s.id)?.pending_inputs).toBe(1);
  });

  it('turns prints one row per turn with status and cost; --json returns TurnRecord[]', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: delta one']);
    await waitState(s.id, 'idle');
    await json(['session', 'send', s.id, 'fake: delta two']);
    await waitFor(() => json<Array<{ status: string }>>(['session', 'turns', s.id]), (t) => t.length === 2 && t.every((x) => x.status !== 'active'));
    const r = await h.runCli(['session', 'turns', s.id]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/ID\s+STATUS\s+STARTED\s+DURATION\s+COST\s+ERROR/);
    expect(r.stdout.split('\n').filter((l) => /^trn_/.test(l))).toHaveLength(2);
    expect(r.stdout).toContain('success');
    const t = await json<Array<{ id: string; status: string }>>(['session', 'turns', s.id]);
    expect(t).toHaveLength(2);
    expect(t[0]?.id).toMatch(/^trn_/);
    expect((await h.runCli(['session', 'turns', 'ses_nope'])).code).toBe(3);
  });

  it('send --json prints the turn id; observe --json streams contiguous NDJSON with the message', async () => {
    const s = await newSession();
    const sent = await json<{ turn_id: string }>(['session', 'send', s.id, 'fake: delta hi']);
    expect(sent.turn_id).toMatch(/^trn_/);
    await waitState(s.id, 'idle');
    const o = await h.runCli(['session', 'observe', s.id, '--json']);
    expect(o.code).toBe(0);
    const events = parseNdjson(o.stdout);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.find((e) => e.type === 'message.completed')?.payload['text']).toBe('hi');

    const after = await h.runCli(['session', 'events', s.id, '--after', '2', '--json']);
    expect(parseNdjson(after.stdout)[0]?.seq).toBe(3);

    const human = await h.runCli(['session', 'observe', s.id]);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain('▶ turn started');
    expect(human.stdout).toMatch(/^hi$/m);
    expect(human.stdout).toContain('■ turn success');
  });

  it('send --image attaches images (repeatable), alone or with text; a bad type or a missing file is E_VALIDATION', async () => {
    const s = await newSession();
    const shot = path.join(h.home.root, 'shot.png');
    const two = path.join(h.home.root, 'two.JPG');
    writeFileSync(shot, Buffer.from('89504e470d0a1a0a', 'hex'));
    writeFileSync(two, Buffer.from('ffd8ffe0', 'hex'));
    const a = await h.runCli(['session', 'send', s.id, 'fake: delta seen', '--image', shot, '--image', two]);
    expect(a.code).toBe(0);
    await waitState(s.id, 'idle');
    const evs = parseNdjson((await h.runCli(['session', 'observe', s.id, '--json'])).stdout);
    const started = evs.find((e) => e.type === 'turn.started');
    expect(started?.payload['attachments']).toEqual([
      expect.objectContaining({ kind: 'image', name: 'shot.png', media_type: 'image/png', bytes: 8 }),
      expect.objectContaining({ kind: 'image', name: 'two.JPG', media_type: 'image/jpeg', bytes: 4 }),
    ]);
    expect(evs.find((e) => e.type === 'progress.updated' && e.payload['attachments'] !== undefined)?.payload['note']).toBe('received 2 images');

    // An image alone, with no message on a TTY stdin, sends empty text.
    const tty = Object.assign(new Readable({ read() {} }), { isTTY: true });
    const alone = await h.runCli(['session', 'send', s.id, '--image', shot], { stdin: tty });
    expect(alone.code).toBe(0);
    await waitState(s.id, 'idle');

    const bad = await h.runCli(['session', 'send', s.id, 'hi', '--image', path.join(h.home.root, 'doc.pdf')]);
    expect(bad.code).toBe(5);
    expect(bad.stderr).toContain('images must be .png, .jpg, .jpeg, .gif or .webp');
    const missing = await h.runCli(['session', 'send', s.id, 'hi', '--image', path.join(h.home.root, 'nope.png')]);
    expect(missing.code).toBe(5);
    expect(missing.stderr).toContain('nope.png');
  });

  it('send reads the message from --file and from stdin; none is E_VALIDATION', async () => {
    const s = await newSession();
    const file = path.join(h.home.root, 'msg.txt');
    writeFileSync(file, 'fake: delta from-file');
    const a = await h.runCli(['session', 'send', s.id, '--file', file]);
    expect(a.code).toBe(0);
    expect(a.stdout).toMatch(/▶ turn trn_[0-9a-z]+ started/);
    await waitState(s.id, 'idle');
    const b = await h.runCli(['session', 'send', s.id], { stdin: 'fake: delta from-stdin' });
    expect(b.code).toBe(0);
    await waitState(s.id, 'idle');
    const evs = parseNdjson((await h.runCli(['session', 'observe', s.id, '--json'])).stdout);
    const texts = evs.filter((e) => e.type === 'message.completed').map((e) => e.payload['text']);
    expect(texts).toEqual(['from-file', 'from-stdin']);
    const c = await h.runCli(['session', 'send', s.id], { stdin: '' });
    expect(c.code).toBe(5);
    expect(c.stderr).toContain('message is required');
    const tty = Object.assign(new Readable({ read() {} }), { isTTY: true });
    const d = await h.runCli(['session', 'send', s.id], { stdin: tty });
    expect(d.code).toBe(5);
    expect(d.stderr).toContain('message is required');
  });

  it('show prints the configured snapshot, the runtime inventory once started, and --snapshot the full definition', async () => {
    const s = await newSession();
    const fresh = await h.runCli(['session', 'show', s.id]);
    expect(fresh.code).toBe(0);
    expect(fresh.stdout).toContain('configured (snapshot)');
    expect(fresh.stdout).toMatch(/skills\s+note-taking/);
    expect(fresh.stdout).toContain('not started yet');

    await json<{ turn_id: string }>(['session', 'send', s.id, 'fake: delta hi']);
    await waitState(s.id, 'idle');
    const started = await h.runCli(['session', 'show', s.id]);
    expect(started.code).toBe(0);
    expect(started.stdout).toMatch(/model\s+fake/);
    expect(started.stdout).not.toContain('not started yet');
    const j = await json<{ snapshot: { skills: Array<{ name: string; sha256: string }> }; runtime: { model: string } | null }>([
      'session', 'show', s.id,
    ]);
    expect(j.snapshot.skills.map((k) => k.name)).toEqual(['note-taking']);
    expect(j.runtime?.model).toBe('fake');

    const snap = await h.runCli(['session', 'show', s.id, '--snapshot']);
    expect(snap.code).toBe(0);
    expect(snap.stdout).toContain(`snapshot ${s.id}`);
    expect(snap.stdout).toContain('You are a librarian');
    expect(snap.stdout).toContain(j.snapshot.skills[0]?.sha256.slice(0, 12) ?? 'no-sha');
  });

  it('show flags a pinned skill copy that was modified', async () => {
    const s = await newSession();
    const copy = path.join(h.home.sessions, s.id, 'skills', 'note-taking');
    unlockTree(copy);
    writeFileSync(path.join(copy, 'data.json'), '{}');
    const r = await h.runCli(['session', 'show', s.id]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/skills\s+note-taking \(modified\)/);
    expect(r.stdout).toContain('pinned skill copies differ from the snapshot');
    const j = await json<{ skill_drift: Array<{ name: string }> }>(['session', 'show', s.id]);
    expect(j.skill_drift.map((d) => d.name)).toEqual(['note-taking']);
  });

  it('send --follow (non-TTY) prints the reply and the turn result, then exits 0', async () => {
    const s = await newSession();
    const r = await h.runCli(['session', 'send', s.id, 'fake: delta hi', '--follow']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^hi$/m);
    expect(r.stdout).toContain('■ turn success');
    expect(r.stdout).not.toMatch(/\u001b\[/);
  });

  it('send --follow --json emits one event per line ending with turn.completed', async () => {
    const s = await newSession();
    const r = await h.runCli(['session', 'send', s.id, 'fake: delta hi', '--follow', '--json']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const events = parseNdjson(r.stdout);
    expect(events.length).toBeGreaterThan(1);
    expect(events.at(-1)?.type).toBe('turn.completed');
    expect(events.every((e) => e.session_id === s.id)).toBe(true);
    expect(events.some((e) => e.type === 'message.delta' && e.payload['text'] === 'hi')).toBe(true);
  });

  it('send --follow with a replayed --request-id follows the original turn to its end', async () => {
    const s = await newSession();
    const first = await json<{ turn_id: string }>(['session', 'send', s.id, 'fake: delta hi', '--request-id', 'r1']);
    await waitState(s.id, 'idle');
    const r = await h.runCli(['session', 'send', s.id, 'fake: delta hi', '--request-id', 'r1', '--follow']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^hi$/m);
    expect(r.stdout).toContain('■ turn success');
    expect(r.stdout).not.toContain('session created');
    const j = await h.runCli(['session', 'send', s.id, 'fake: delta hi', '--request-id', 'r1', '--follow', '--json']);
    expect(j.code).toBe(0);
    const events = parseNdjson(j.stdout);
    expect(events.every((e) => e.turn_id === first.turn_id)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'turn.completed', turn_id: first.turn_id });
  });

  it('SIGINT during a non-TTY follow detaches with exit 0 and leaves the turn running', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: wait_ms 3000 | delta late']);
    await waitState(s.id, 'running');
    const before = process.listenerCount('SIGINT');
    const following = h.runCli(['session', 'observe', s.id, '--follow']);
    await waitFor(async () => process.listenerCount('SIGINT'), (n) => n > before);
    const ours = process.listeners('SIGINT').at(-1);
    ours?.('SIGINT');
    const r = await following;
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`still running; ando session observe ${s.id} --follow to continue`);
    expect(process.listenerCount('SIGINT')).toBe(before);
    expect((await show(s.id)).session.execution_state).toBe('running');
    expect((await h.runCli(['session', 'interrupt', s.id])).code).toBe(0);
    await waitFor(() => show(s.id), (x) => x.session.execution_state !== 'running');
  });

  it('observe --follow ends with the running turn', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: wait_ms 300 | delta late']);
    const r = await h.runCli(['session', 'observe', s.id, '--follow']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^late$/m);
    expect(r.stdout).toContain('■ turn success');
  });

  it('approval list / respond: deny once, a second response conflicts', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: permission Bash {"command":"ls"} | delta done']);
    const req = await pendingInput(s.id);
    const list = await json<InputRequest[]>(['approval', 'list', '--session', s.id]);
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe(req.id);
    expect(list[0]?.kind).toBe('permission');

    const table = await h.runCli(['approval', 'list']);
    expect(table.stdout).toContain(req.id);
    expect(table.stdout).toContain('Bash');
    const shown = await h.runCli(['input', 'show', req.id]);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain('Bash');
    expect(shown.stdout).toContain('"command": "ls"');

    const neither = await h.runCli(['approval', 'respond', req.id]);
    expect(neither.code).toBe(5);
    const both = await h.runCli(['approval', 'respond', req.id, '--allow', '--deny']);
    expect(both.code).toBe(5);
    expect(both.stderr).toContain('E_VALIDATION');
    const text = await h.runCli(['input', 'respond', req.id, '--text', 'yes']);
    expect(text.code).toBe(5);
    expect(text.stderr).toContain('ando approval respond');

    const d = await h.runCli(['approval', 'respond', req.id, '--deny', '--message', 'no']);
    expect(d.stderr).toBe('');
    expect(d.code).toBe(0);
    expect(d.stdout).toContain(`request ${req.id} denied`);
    const again = await h.runCli(['approval', 'respond', req.id, '--allow']);
    expect(again.code).toBe(4);
    await waitState(s.id, 'idle');
    const evs = parseNdjson((await h.runCli(['session', 'observe', s.id, '--json'])).stdout);
    expect(evs.find((e) => e.type === 'message.completed')?.payload['text']).toBe('[denied]done');
  });

  it('input respond --text answers a single-question request', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, QUESTION]);
    const req = await pendingInput(s.id);
    const l = await json<InputRequest[]>(['input', 'list', '--session', s.id, '--status', 'pending']);
    expect(l.map((i) => i.id)).toEqual([req.id]);
    const shown = await h.runCli(['input', 'show', req.id]);
    expect(shown.stdout).toContain('Which?');
    expect(shown.stdout).toContain('Summary');
    const r = await h.runCli(['input', 'respond', req.id, '--text', 'Summary']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    await waitState(s.id, 'idle');
    const evs = parseNdjson((await h.runCli(['session', 'observe', s.id, '--json'])).stdout);
    expect(evs.find((e) => e.type === 'message.completed')?.payload['text']).toBe('\n[answered] {"Which?":"Summary"}ok');
  });

  it('a multi-question request needs --answers with known keys', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, TWO_QUESTIONS]);
    const req = await pendingInput(s.id);
    const t = await h.runCli(['input', 'respond', req.id, '--text', 'x']);
    expect(t.code).toBe(5);
    expect(t.stderr).toContain('--answers');
    const notJson = await h.runCli(['input', 'respond', req.id, '--answers', 'not json']);
    expect(notJson.code).toBe(5);
    expect(notJson.stderr).toContain('E_VALIDATION');
    const bad = await h.runCli(['input', 'respond', req.id, '--answers', '{"C?":"z"}']);
    expect(bad.code).toBe(5);
    expect(bad.stderr).toContain('C?');
    const file = path.join(h.home.root, 'answers.json');
    writeFileSync(file, '{"A?":"x","B?":"y"}');
    const ok = await h.runCli(['input', 'respond', req.id, '--file', file]);
    expect(ok.code).toBe(0);
    await waitState(s.id, 'idle');
  });

  it('send on a running session is E_BUSY with the observe hint', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: wait_ms 3000 | delta late']);
    await waitState(s.id, 'running');
    const r = await h.runCli(['session', 'send', s.id, 'fake: delta again']);
    expect(r.code).toBe(4);
    expect(r.stderr).toContain('E_BUSY');
    expect(r.stderr).toContain(`ando session observe ${s.id} --follow`);
    const i = await h.runCli(['session', 'interrupt', s.id]);
    expect(i.code).toBe(0);
    expect(i.stdout).toContain(`session ${s.id} interrupted`);
    await waitFor(() => show(s.id), (x) => x.session.execution_state !== 'running');
  });

  it('stop, complete/reopen, then delete needs --yes and prints what is retained', async () => {
    const s = await newSession();
    await json(['session', 'send', s.id, 'fake: delta hi']);
    await waitState(s.id, 'idle');
    const st = await h.runCli(['session', 'stop', s.id]);
    expect(st.code).toBe(0);
    expect(st.stdout).toContain(`session ${s.id} stopped`);
    await waitState(s.id, 'stopped');
    const c = await h.runCli(['session', 'complete', s.id]);
    expect(c.code).toBe(0);
    expect(c.stdout).toContain('completed');
    expect((await show(s.id)).session.task_status).toBe('completed');
    expect((await h.runCli(['session', 'reopen', s.id])).code).toBe(0);
    expect((await show(s.id)).session.task_status).toBe('open');

    const no = await h.runCli(['session', 'delete', s.id]);
    expect(no.code).toBe(5);
    expect(no.stderr).toContain('E_CONFIRMATION_REQUIRED');
    const yes = await h.runCli(['session', 'delete', s.id, '--yes']);
    expect(yes.code).toBe(0);
    expect(yes.stdout).toContain(`session ${s.id} deleted`);
    expect(yes.stdout).toContain('retained:');
    expect(yes.stdout).toContain('workspace files');
    expect((await h.runCli(['session', 'show', s.id])).code).toBe(3);
  });

  it('session list against a Phase 1 supervisor: E_PROTOCOL_VERSION with the restart hint, no stack trace', async () => {
    /** Answers `method` with a Phase 1 shaped payload (or an unknown-method error) and everything else for real. */
  const asOldSupervisor = (method: string, answer: unknown): void => {
    const original = Client.prototype.call;
    vi.spyOn(Client.prototype, 'call').mockImplementation(async function (this: Client, m: string, params: unknown, opts?: { idempotencyKey?: string }) {
      if (m === method) {
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return original.call(this, m, params, opts);
    } as typeof Client.prototype.call);
  };
    asOldSupervisor('session.list', [{ id: 'ses_old', agent_name: 'a', execution_state: 'idle', task_objective: 't', updated_at: '2026-01-01T00:00:00Z' }]);
    try {
      const r = await h.runCli(['session', 'list']);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain('E_PROTOCOL_VERSION');
      expect(r.stderr).toContain('session cost');
      expect(r.stderr).toContain('ando server stop && ando server start');
      expect(r.stderr).not.toMatch(/\n\s+at /);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
