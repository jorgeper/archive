/**
 * Real-runtime smoke test (manual): drives a real Claude session through the supervisor's socket protocol.
 *
 *   pnpm build && pnpm smoke:claude
 *
 * Uses the Claude login of this machine (or ANTHROPIC_API_KEY). Everything Ando writes goes to a fresh temp
 * ANDO_HOME and a temp workspace under the OS temp dir; both are deleted on success and kept (paths printed)
 * on failure. Only the Write of the expected file inside the temp workspace is ever approved.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AndoHome, removeTree } from '@ando/core';
import {
  type AndoEvent,
  type Frame,
  type InputResponse,
  type PermissionPrompt,
  type Push,
  type QuestionPrompt,
  type SessionRecord,
  PROTOCOL_VERSION,
} from '@ando/protocol';

type SupervisorModule = typeof import('../../supervisor/dist/index.js');

const MODEL = process.env['ANDO_SMOKE_MODEL'] || 'claude-sonnet-5-5';
const OVERALL_TIMEOUT_MS = 6 * 60_000;
const TURN_TIMEOUT_MS = 150_000;
const SUPERVISOR_DIST = fileURLToPath(new URL('../../supervisor/dist/index.js', import.meta.url));

// ---- checklist -------------------------------------------------------------------------------------------------

type Check = { step: string; ok: boolean; detail: string };
const checks: Check[] = [];
const notes: string[] = [];
let current = 'setup';

function check(step: string, ok: boolean, detail = ''): boolean {
  checks.push({ step, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${step}${detail ? ` — ${detail}` : ''}`);
  return ok;
}
function note(line: string): void {
  notes.push(line);
  console.log(`  · ${line}`);
}
function printChecklist(): void {
  const passed = checks.filter((c) => c.ok).length;
  console.log('\n==== smoke checklist ====');
  for (const c of checks) console.log(`${c.ok ? '✓' : '✗'} ${c.step}${c.detail ? ` — ${c.detail}` : ''}`);
  console.log(`---- ${passed}/${checks.length} steps ✓`);
  if (notes.length > 0) {
    console.log('==== observations ====');
    for (const n of notes) console.log(`· ${n}`);
  }
}
const clip = (s: string, n = 80): string => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
};

// ---- minimal NDJSON client -------------------------------------------------------------------------------------

class SmokeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

class SmokeClient {
  private readonly pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  private next = 1;
  private pushListener: (p: Push) => void = () => {};

  private constructor(
    private readonly socket: net.Socket,
    private readonly sup: SupervisorModule,
  ) {}

  static connect(socketPath: string, sup: SupervisorModule): Promise<SmokeClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPath);
      const c = new SmokeClient(socket, sup);
      const parser = new sup.FrameParser();
      let greeted = false;
      socket.once('error', reject);
      socket.on('close', () => {
        for (const p of c.pending.values()) p.reject(new SmokeError('E_SERVER_UNAVAILABLE', 'connection closed'));
        c.pending.clear();
      });
      socket.on('data', (chunk: Buffer) => {
        for (const f of parser.push(chunk) as Frame[]) {
          const o = f as Record<string, unknown>;
          if (!greeted) {
            greeted = true;
            if ('hello_ok' in o) resolve(c);
            else reject(new Error(`unexpected first frame ${JSON.stringify(f)}`));
            continue;
          }
          if ('push' in o) c.pushListener(f as Push);
          else if ('ok' in o && 'id' in o) {
            const p = c.pending.get(String(o['id']));
            if (p === undefined) continue;
            c.pending.delete(String(o['id']));
            if (o['ok'] === true) p.resolve(o['result']);
            else {
              const e = o['error'] as { code: string; message: string };
              p.reject(new SmokeError(e.code, e.message));
            }
          }
        }
      });
      socket.once('connect', () => socket.write(sup.encodeFrame({ hello: 1, protocol: PROTOCOL_VERSION, client: 'smoke' })));
    });
  }

  onPush(fn: (p: Push) => void): void {
    this.pushListener = fn;
  }

  call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
    const id = String(this.next++);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.socket.write(this.sup.encodeFrame({ id, method, params }));
    });
  }

  end(): void {
    this.socket.end();
  }
}

// ---- event stream ----------------------------------------------------------------------------------------------

const events: AndoEvent[] = [];
let subscriptionEnded: string | null = null;

async function waitForEvent(pred: (e: AndoEvent) => boolean, fromIdx: number, ms: number): Promise<AndoEvent | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    for (let i = fromIdx; i < events.length; i++) if (pred(events[i]!)) return events[i]!;
    if (Date.now() > deadline || subscriptionEnded !== null) return null;
    await new Promise((r) => setTimeout(r, 25));
  }
}

// ---- turns -----------------------------------------------------------------------------------------------------

type Decision = { response: InputResponse; label: string; ok: boolean };
type InputPolicy = (kind: string, prompt: unknown) => Decision;
type TurnResult = {
  turn_id: string;
  status: string; // success | error | interrupted | timeout | failed
  error: string | null;
  text: string;
  inputs: Array<{ kind: string; label: string; ok: boolean }>;
};

const deny = (why: string): InputResponse => ({ kind: 'permission', behavior: 'deny', message: why, remember: false });

/** Approves only `Write` of `<workspace>/<file>`; anything else is denied and flagged. Questions get option 1. */
function policyFor(ws: string, file: string | null): InputPolicy {
  const wsDirs = new Set([ws, fs.realpathSync(ws)]);
  return (kind, prompt) => {
    if (kind === 'question') {
      const q = prompt as QuestionPrompt;
      const answers: Record<string, string> = {};
      for (const item of q.questions ?? []) answers[item.question] = item.options[0]?.label ?? '';
      return { response: { kind: 'question', answers }, label: `question answered: ${JSON.stringify(Object.values(answers))}`, ok: true };
    }
    if (kind === 'permission') {
      const p = prompt as PermissionPrompt;
      const fp = typeof p.input?.['file_path'] === 'string' ? (p.input['file_path'] as string) : null;
      const resolved = fp === null ? null : path.resolve(ws, fp);
      const allowed = file !== null && p.tool_name === 'Write' && resolved !== null && wsDirs.has(path.dirname(resolved)) && path.basename(resolved) === file;
      if (allowed) {
        return { response: { kind: 'permission', behavior: 'allow', remember: false }, label: `approved ${p.tool_name} ${path.basename(resolved!)}`, ok: true };
      }
      return { response: deny('not allowed by the smoke test'), label: `denied ${p.tool_name}${fp ? ` ${path.basename(fp)}` : ''}`, ok: false };
    }
    return { response: deny('unexpected input kind'), label: `denied unexpected ${kind} input`, ok: false };
  };
}

async function runTurn(
  client: SmokeClient,
  sessionId: string,
  text: string,
  policy: InputPolicy,
  opts: { onFirstDelta?: () => Promise<void> } = {},
): Promise<TurnResult> {
  const from = events.length;
  const { turn_id } = await client.call<{ turn_id: string }>('session.send', { id: sessionId, text });
  const result: TurnResult = { turn_id, status: 'timeout', error: null, text: '', inputs: [] };
  const handled = new Set<string>();
  let sawDelta = false;
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  let idx = from;
  while (Date.now() < deadline && subscriptionEnded === null) {
    if (idx >= events.length) {
      await new Promise((r) => setTimeout(r, 25));
      continue;
    }
    const ev = events[idx++]!;
    if (ev.session_id !== sessionId) continue;
    if (ev.type === 'session.failed') {
      result.status = 'failed';
      result.error = clip(JSON.stringify(ev.payload), 300);
      return result;
    }
    if (ev.turn_id !== turn_id) continue;
    if (ev.type === 'message.delta' && !sawDelta) {
      sawDelta = true;
      if (opts.onFirstDelta) await opts.onFirstDelta();
    } else if (ev.type === 'message.completed') {
      result.text += String(ev.payload['text'] ?? '');
    } else if (ev.type === 'input.requested') {
      const reqId = String(ev.payload['request_id']);
      if (handled.has(reqId)) continue;
      handled.add(reqId);
      const d = policy(String(ev.payload['kind']), ev.payload['prompt']);
      result.inputs.push({ kind: String(ev.payload['kind']), label: d.label, ok: d.ok });
      console.log(`  · input ${ev.payload['kind']}: ${d.label}`);
      try {
        await client.call('input.respond', { id: reqId, response: d.response });
      } catch (err) {
        result.inputs.push({ kind: 'respond', label: `input.respond failed: ${(err as Error).message}`, ok: false });
      }
    } else if (ev.type === 'turn.completed' || ev.type === 'turn.interrupted') {
      result.status = String(ev.payload['status'] ?? ev.type);
      result.error = ev.payload['error'] == null ? null : clip(String(ev.payload['error']), 300);
      return result;
    }
  }
  return result;
}

const show = (client: SmokeClient, id: string): Promise<{ session: SessionRecord }> => client.call('session.show', { id });

// ---- main ------------------------------------------------------------------------------------------------------

async function main(): Promise<number> {
  if (!fs.existsSync(SUPERVISOR_DIST)) {
    console.error('packages/supervisor/dist is missing: run `pnpm build` first.');
    return 1;
  }
  const sup = (await import(SUPERVISOR_DIST)) as SupervisorModule;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ando-smoke-'));
  const homeDir = path.join(root, 'home');
  const ws = path.join(root, 'ws');
  fs.mkdirSync(ws);
  process.env['ANDO_HOME'] = homeDir; // anything resolving the home from env lands in the temp home too
  const home = new AndoHome(homeDir);
  home.init();
  const supLog = sup.logPath(home);
  console.log(`model:          ${MODEL}`);
  console.log(`temp ANDO_HOME: ${homeDir}`);
  console.log(`temp workspace: ${ws}`);
  console.log(`supervisor log: ${supLog}`);

  let running: Awaited<ReturnType<SupervisorModule['runSupervisor']>> | null = null;
  let client: SmokeClient | null = null;
  let finished = false;

  const finish = async (code: number): Promise<number> => {
    if (finished) return code;
    finished = true;
    printChecklist();
    client?.end();
    if (running !== null) {
      await Promise.race([running.close(), new Promise((r) => setTimeout(r, 15_000))]);
    }
    const failed = code !== 0 || checks.some((c) => !c.ok);
    if (failed) {
      console.log(`\nkept for inspection:\n  ANDO_HOME  ${homeDir}\n  workspace  ${ws}\n  log        ${supLog}`);
      return 1;
    }
    removeTree(root);
    console.log(`\nremoved ${root}`);
    return 0;
  };

  const timer = setTimeout(() => {
    check(`${current} (overall timeout)`, false, `run exceeded ${OVERALL_TIMEOUT_MS / 1000} s`);
    void finish(1).then((code) => process.exit(code));
  }, OVERALL_TIMEOUT_MS);

  try {
    running = await sup.runSupervisor({ home, version: 'smoke', runtimes: sup.defaultRuntimes(process.env), exit: () => {} });
    client = await SmokeClient.connect(home.socketPath(), sup);
    const c = client;

    // -- auth --------------------------------------------------------------------------------------------------
    current = 'auth';
    const auth = await c.call<{ logged_in: boolean; plan: string | null; source: string; instructions: string | null }>('auth.status', {
      harness: 'claude-code',
    });
    console.log(`auth: logged_in=${auth.logged_in} plan=${auth.plan ?? 'n/a'}`);
    const hasKey = (process.env['ANTHROPIC_API_KEY'] ?? '') !== '';
    if (!check('auth: Claude login available', auth.logged_in || hasKey, auth.logged_in ? `plan ${auth.plan ?? 'n/a'}` : hasKey ? 'ANTHROPIC_API_KEY set' : clip(auth.instructions ?? auth.source, 200))) {
      return await finish(1);
    }

    // -- agent + session + subscription -------------------------------------------------------------------------
    current = 'setup';
    await c.call('agent.create', {
      definition: {
        schema_version: 1,
        name: 'smoke',
        description: 'Ando real-runtime smoke test agent',
        system_prompt: 'You are a terse test assistant. Do exactly what is asked, using the tools named, and keep replies short.',
        runtime: 'claude-code',
        model: { default: MODEL },
        skills: [],
        mcp_servers: [],
        memory: { access: 'off' },
        permissions: { mode: 'ask' },
        workspace: {},
        inherit_user_settings: false,
      },
    });
    const session = await c.call<SessionRecord>('session.create', { agent: 'smoke', task: 'smoke test', workspace: ws, harness: 'claude-code' });
    const sid = session.id;
    c.onPush((p) => {
      if (p.push === 'event') events.push(p.event);
      else subscriptionEnded = p.reason;
    });
    await c.call('observe.subscribe', { id: sid, after: 0 });
    check('setup: agent "smoke", session and subscription created', true, `session ${sid}`);

    // -- 1. hello.txt with an approved permission -------------------------------------------------------------
    current = 'hello.txt';
    const hello = await runTurn(c, sid, 'Create a file hello.txt containing hi', policyFor(ws, 'hello.txt'));
    const helloPerm = hello.inputs.filter((i) => i.kind === 'permission');
    check('hello.txt: permission requested for Write', helloPerm.length > 0 && helloPerm.every((i) => i.ok), helloPerm.map((i) => i.label).join('; ') || 'no permission request');
    const helloPath = path.join(ws, 'hello.txt');
    const helloText = fs.existsSync(helloPath) ? fs.readFileSync(helloPath, 'utf8') : null;
    check(
      'hello.txt: turn completed and file contains "hi"',
      hello.status === 'success' && helloText !== null && /\bhi\b/i.test(helloText),
      `turn ${hello.status}${hello.error ? ` (${hello.error})` : ''}, file ${helloText === null ? 'missing' : JSON.stringify(clip(helloText, 40))}`,
    );

    // -- 2. AskUserQuestion, then greeting.txt ------------------------------------------------------------------
    current = 'greeting.txt';
    const greet = await runTurn(
      c,
      sid,
      'Ask me one question with AskUserQuestion about which greeting to use, then write it to greeting.txt',
      policyFor(ws, 'greeting.txt'),
    );
    const q = greet.inputs.filter((i) => i.kind === 'question');
    check('greeting.txt: AskUserQuestion asked and answered (first option)', q.length > 0 && q.every((i) => i.ok), q.map((i) => i.label).join('; ') || 'no question asked');
    const greetPath = path.join(ws, 'greeting.txt');
    const greetText = fs.existsSync(greetPath) ? fs.readFileSync(greetPath, 'utf8') : null;
    const greetBad = greet.inputs.filter((i) => !i.ok);
    check(
      'greeting.txt: Write approved, turn completed, file exists',
      greet.status === 'success' && greetText !== null && greetText.trim() !== '' && greetBad.length === 0,
      `turn ${greet.status}${greet.error ? ` (${greet.error})` : ''}, file ${greetText === null ? 'missing' : JSON.stringify(clip(greetText, 40))}` +
        (greetBad.length > 0 ? `, ${greetBad.map((i) => i.label).join('; ')}` : ''),
    );

    // -- 3. interrupt after the first delta ---------------------------------------------------------------------
    current = 'interrupt';
    let interruptError: string | null = null;
    let interruptedAt = 0;
    const count = await runTurn(c, sid, 'Count to 100 slowly', policyFor(ws, null), {
      onFirstDelta: async () => {
        interruptedAt = Date.now();
        try {
          await c.call('session.interrupt', { id: sid });
        } catch (err) {
          interruptError = (err as Error).message;
        }
      },
    });
    const afterInterrupt = (await show(c, sid)).session;
    const countEnd = events.find((e) => e.turn_id === count.turn_id && (e.type === 'turn.interrupted' || e.type === 'turn.completed'));
    check(
      'interrupt: after first delta → turn ended, state interrupted, no active turn',
      interruptedAt > 0 && interruptError === null && count.status === 'interrupted' && afterInterrupt.execution_state === 'interrupted' && afterInterrupt.active_turn_id === null,
      `${interruptedAt === 0 ? 'no delta seen; ' : ''}${interruptError ? `interrupt failed: ${interruptError}; ` : ''}event ${countEnd?.type ?? 'none'} (${count.status}), state ${afterInterrupt.execution_state}, active_turn ${afterInterrupt.active_turn_id ?? 'null'}` +
        (countEnd && interruptedAt > 0 ? `, ended ${Date.parse(countEnd.ts) - interruptedAt} ms after interrupt` : ''),
    );
    note(`interrupt: q.interrupt() produced ${countEnd?.type ?? 'no turn-terminal event'} with status ${count.status}; session ${afterInterrupt.execution_state}, active_turn_id ${afterInterrupt.active_turn_id ?? 'null'}`);

    // -- 4. stop ------------------------------------------------------------------------------------------------
    current = 'stop';
    const beforeStop = (await show(c, sid)).session;
    const stopFrom = events.length;
    await c.call('session.stop', { id: sid });
    const stoppedEv = await waitForEvent((e) => e.type === 'session.stopped', stopFrom, 15_000);
    const afterStop = (await show(c, sid)).session;
    check('stop: session.stopped event, state stopped', stoppedEv !== null && afterStop.execution_state === 'stopped', `state ${afterStop.execution_state}`);

    // -- 5. resume ----------------------------------------------------------------------------------------------
    current = 'resume';
    const resumeFrom = events.length;
    const resumed = await c.call<SessionRecord>('session.resume', { id: sid });
    const resumedEv = await waitForEvent((e) => e.type === 'session.resumed', resumeFrom, 15_000);
    const afterResume = (await show(c, sid)).session;
    check('resume: session.resumed event, state idle', resumedEv !== null && resumed.execution_state === 'idle' && afterResume.execution_state === 'idle', `state ${afterResume.execution_state}`);

    // -- 6. the resumed SDK session remembers hello.txt -----------------------------------------------------------
    current = 'resumed turn';
    const recall = await runTurn(c, sid, 'What did you write in hello.txt?', policyFor(ws, null));
    const recallBad = recall.inputs.filter((i) => !i.ok);
    check(
      'resumed turn: answer mentions "hi"',
      recall.status === 'success' && /\bhi\b/i.test(recall.text) && recallBad.length === 0,
      `turn ${recall.status}${recall.error ? ` (${recall.error})` : ''}, answer ${JSON.stringify(clip(recall.text, 80))}` +
        (recallBad.length > 0 ? `, ${recallBad.map((i) => i.label).join('; ')}` : ''),
    );
    const afterRecall = (await show(c, sid)).session;
    note(
      `runtime_session_id before stop ${beforeStop.runtime_session_id ?? 'null'}, after resumed turn ${afterRecall.runtime_session_id ?? 'null'}: ${beforeStop.runtime_session_id === afterRecall.runtime_session_id ? 'match' : 'DIFFER'}`,
    );

    // -- observations -------------------------------------------------------------------------------------------
    current = 'observations';
    const inits = events.filter((e) => e.type === 'runtime.initialized');
    for (const [i, e] of inits.entries()) {
      const skills = e.payload['skills'];
      note(`runtime.initialized #${i + 1}: api_key_source ${String(e.payload['api_key_source'])}, model ${String(e.payload['model'])}, skills ${JSON.stringify(skills)}`);
    }
    const withProvider = events.filter((e) => e.provider !== undefined).length;
    note(`events with a provider field: ${withProvider} of ${events.length}`);
    const toolStarts = events.filter((e) => e.type === 'tool.started');
    const toolNames = toolStarts.map((e) => String(e.payload['tool_name']));
    const unexpected = toolNames.filter((n) => n !== 'Write' && n !== 'AskUserQuestion');
    note(`tool.started: ${toolNames.join(', ') || 'none'}; tool.completed: ${events.filter((e) => e.type === 'tool.completed').length}; unexpected tools: ${unexpected.join(', ') || 'none'}`);
    const types = new Map<string, number>();
    for (const e of events) types.set(e.type, (types.get(e.type) ?? 0) + 1);
    note(`event counts: ${[...types].map(([t, n]) => `${t}=${n}`).join(', ')}`);
    const stderrLog = path.join(home.sessions, sid, 'runtime.stderr.log');
    const stderrFiles = fs.existsSync(stderrLog) ? [stderrLog] : findFiles(home.root, 'runtime.stderr.log');
    note(`runtime.stderr.log: ${stderrFiles.length === 0 ? 'not created' : stderrFiles.map((f) => `${fs.statSync(f).size} bytes`).join(', ')}`);
    if (subscriptionEnded !== null) note(`subscription ended early: ${subscriptionEnded}`);
  } catch (err) {
    check(`${current} (error)`, false, clip((err as Error).message, 300));
  } finally {
    clearTimeout(timer);
  }
  return finish(0);
}

function findFiles(dir: string, name: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findFiles(p, name));
    else if (entry.name === name) out.push(p);
  }
  return out;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
