import { appendFileSync } from 'node:fs';
import path from 'node:path';
import type { PreparedSession, RuntimeAttachment } from '@ando/core';
import { type InputKind, type InputResponse, newId, type PermissionPrompt, type QuestionPrompt, type RuntimeEvent } from '@ando/protocol';
import {
  type CanUseTool,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  query as sdkQuery,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { InputChannel } from './input-channel.js';
import { normalize, outcomeFromResult } from './normalize.js';
import { buildSdkOptions, filterPermissionSuggestions } from './options.js';
import { writeSessionPlugin } from './plugin.js';
import { redact, secretsFromEnv } from './redact.js';
import type { WorkerCommand, WorkerEvent } from './worker-protocol.js';

/** The worker's link to its parent: the IPC channel in production, an in-memory fake in tests. */
export interface WorkerPort {
  post(ev: WorkerEvent): void;
  onCommand(listener: (cmd: WorkerCommand) => void): void;
  /** Exits the process once every posted message has been flushed. */
  exit(code: number): void;
}

export type WorkerDeps = { port: WorkerPort; query?: typeof sdkQuery };

/** Handed back to the entry point for failures outside the loop (uncaught exceptions). */
export type WorkerControl = { crash(err: unknown): void };

/** Stderr lines carrying these markers are kept (even when older than the tail) and appended to the fatal message. */
const ERROR_MARKERS = ['[claude-code:unrecognized_model]'];
/** The last lines of the Claude child's stderr appended to the fatal message, so any start failure explains itself. */
const STDERR_TAIL_LINES = 5;

type Pending = {
  kind: Exclude<InputKind, 'auth'>;
  input: Record<string, unknown>;
  suggestions: PermissionUpdate[] | undefined;
  settle: (r: PermissionResult) => void;
};

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const records = (v: unknown): Array<Record<string, unknown>> =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : [];

/**
 * The user message for a turn: plain text when there are no images; otherwise one `image` block per attachment
 * (base64 source) followed by the text block (left out when the text is empty, so an image can go alone).
 */
export function userMessage(text: string, attachments: RuntimeAttachment[]): SDKUserMessage {
  if (attachments.length === 0) return { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
  const content: SDKUserMessage['message']['content'] = attachments.map((a) => ({
    type: 'image' as const,
    source: { type: 'base64' as const, media_type: a.media_type, data: a.data },
  }));
  if (text !== '') content.push({ type: 'text', text });
  return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
}

/** The SDK's AskUserQuestion input as an Ando question prompt (`multiSelect` and descriptions coerced). */
function questionPrompt(input: Record<string, unknown>): QuestionPrompt {
  return {
    questions: records(input['questions']).map((q) => ({
      question: str(q['question']),
      header: str(q['header']),
      multiSelect: Boolean(q['multiSelect']),
      options: records(q['options']).map((o) => ({ label: str(o['label']), description: str(o['description']) })),
    })),
  };
}

/**
 * The Claude worker: owns one SDK `query()` in streaming-input mode and speaks the worker protocol with the
 * parent. It exits only on `stop` (0) or after posting `fatal` (1); the parent treats any other exit as a crash.
 */
export function runWorker({ port, query = sdkQuery }: WorkerDeps): WorkerControl {
  let q: Query | null = null;
  let channel: InputChannel | null = null;
  let prep: PreparedSession | null = null;
  let debug = false;
  let inheritedSettings = false;
  let initialized = false;
  let currentTurn: string | null = null;
  let interrupted = false;
  let turnDone = true;
  let stopping = false;
  let exiting = false;
  /** MCP env values to scrub from every string that leaves the worker; set on `start`. */
  let secrets: string[] = [];
  /** Redacted stderr: marker lines, and the last STDERR_TAIL_LINES non-empty lines. */
  const markerLines: string[] = [];
  const stderrTail: string[] = [];
  const pending = new Map<string, Pending>();

  const warn = (message: string): void => port.post({ t: 'warning', message });
  const emit = (ev: RuntimeEvent): void => port.post({ t: 'event', ev });

  const exit = (code: number): void => {
    if (exiting) return;
    exiting = true;
    port.exit(code);
  };

  /** Ends the current turn (if it is still open) with `status`, so the runner never keeps a stuck turn. */
  const endTurn = (status: 'error' | 'interrupted', error: string | null): void => {
    if (currentTurn === null || turnDone) return;
    port.post({ t: 'turn_done', outcome: { turn_id: currentTurn, status, runtime_session_id: null, usage: null, cost_usd: null, error } });
    turnDone = true;
    currentTurn = null;
  };

  /**
   * Fails the open turn and exits 1. The same message (the error plus kept stderr detail, redacted: SDK errors
   * embed the child's stderr tail) goes into both `turn_done` and `fatal`, since the runner stores only the former.
   */
  const fatal = (error: string): void => {
    if (exiting) return;
    const kept = [...markerLines.filter((l) => !stderrTail.includes(l)), ...stderrTail];
    const detail = kept.length > 0 ? ` (stderr: ${kept.join(' | ')})` : '';
    const message = redact(`${error}${detail}`, secrets);
    endTurn('error', message);
    port.post({ t: 'fatal', error: message });
    exit(1);
  };

  const denyAll = (message: string): void => {
    for (const p of [...pending.values()]) p.settle({ behavior: 'deny', message });
  };

  const canUseTool: CanUseTool = (toolName, input, opts) => {
    if (opts.signal.aborted) return Promise.resolve({ behavior: 'deny', message: 'interrupted' });
    const turn_id = currentTurn;
    if (turn_id === null || stopping) return Promise.resolve({ behavior: 'deny', message: 'no active turn' });
    const native_ref = opts.toolUseID && !pending.has(opts.toolUseID) ? opts.toolUseID : newId('req');
    const kind = toolName === 'AskUserQuestion' ? 'question' : 'permission';
    const prompt: PermissionPrompt | QuestionPrompt =
      kind === 'question'
        ? questionPrompt(input)
        : { tool_name: toolName, input, ...(typeof opts.title === 'string' ? { description: opts.title } : {}), suggestions: opts.suggestions ?? [] };
    return new Promise<PermissionResult>((resolve) => {
      const onAbort = (): void => settle({ behavior: 'deny', message: 'interrupted' });
      const settle = (r: PermissionResult): void => {
        if (pending.get(native_ref)?.settle !== settle) return;
        pending.delete(native_ref);
        opts.signal.removeEventListener('abort', onAbort);
        resolve(r);
      };
      pending.set(native_ref, { kind, input, suggestions: opts.suggestions, settle });
      opts.signal.addEventListener('abort', onAbort, { once: true });
      port.post({ t: 'input', native_ref, kind, prompt, turn_id });
    });
  };

  const respond = (native_ref: string, response: InputResponse): void => {
    const p = pending.get(native_ref);
    if (p === undefined) return warn(`respond for unknown input ${native_ref} ignored`);
    if (response.kind === 'question') {
      if (p.kind !== 'question') {
        warn(`question response for permission input ${native_ref}; denying`);
        return p.settle({ behavior: 'deny', message: 'invalid response' });
      }
      return p.settle({
        behavior: 'allow',
        updatedInput: { ...p.input, answers: response.answers, ...(response.response !== undefined ? { response: response.response } : {}) },
      });
    }
    if (response.behavior === 'deny') return p.settle({ behavior: 'deny', message: response.message ?? 'denied by user' });
    if (p.kind === 'question') {
      warn(`permission response for question input ${native_ref}; denying`);
      return p.settle({ behavior: 'deny', message: 'question was not answered' });
    }
    if (!response.remember) return p.settle({ behavior: 'allow', updatedInput: p.input });
    const updatedPermissions = filterPermissionSuggestions(p.suggestions, inheritedSettings);
    if (updatedPermissions.length > 0) return p.settle({ behavior: 'allow', updatedInput: p.input, updatedPermissions });
    p.settle({ behavior: 'allow', updatedInput: p.input });
    emit({ type: 'progress.updated', turn_id: currentTurn, payload: { note: 'remember ignored: no session-scoped suggestions' } });
  };

  const handle = (msg: SDKMessage): void => {
    if (msg.type === 'result') {
      if (currentTurn !== null && !turnDone) port.post({ t: 'turn_done', outcome: outcomeFromResult(msg, currentTurn, interrupted) });
      turnDone = true;
      currentTurn = null;
      return;
    }
    let events = normalize(msg, { turn_id: currentTurn, initialized, inherited_settings: inheritedSettings });
    if (msg.type === 'system' && msg.subtype === 'init') initialized = true;
    if (debug) {
      const provider = { runtime: 'claude-code' as const, detail: msg };
      const [first, ...rest] = events;
      events =
        first === undefined
          ? [{ type: 'progress.updated', turn_id: currentTurn, payload: { debug: true }, provider }]
          : [{ ...first, provider }, ...rest];
    }
    for (const ev of events) emit(ev);
  };

  const consume = async (stream: Query): Promise<void> => {
    try {
      for await (const msg of stream) handle(msg);
      if (!stopping) fatal('claude runtime ended unexpectedly');
    } catch (err) {
      if (!stopping) fatal(errorText(err));
    }
  };

  const start = (p: PreparedSession, env: NodeJS.ProcessEnv): void => {
    prep = p;
    debug = env['ANDO_DEBUG_PROVIDER'] === '1';
    secrets = secretsFromEnv(p.snapshot.mcp_servers, env);
    try {
      writeSessionPlugin(p);
      const { options, warnings } = buildSdkOptions(p, env);
      for (const w of warnings) warn(w);
      const logPath = path.join(p.session_dir, 'runtime.stderr.log');
      options.stderr = (data) => {
        const clean = redact(data, secrets);
        for (const raw of clean.split('\n')) {
          const line = raw.trim();
          if (line === '') continue;
          if (ERROR_MARKERS.some((m) => line.includes(m)) && markerLines.push(line) > STDERR_TAIL_LINES) markerLines.shift();
          stderrTail.push(line);
          if (stderrTail.length > STDERR_TAIL_LINES) stderrTail.shift();
        }
        try {
          appendFileSync(logPath, clean);
        } catch {
          // The log is best effort; a full disk must not kill the session.
        }
      };
      options.canUseTool = canUseTool;
      inheritedSettings = options.settingSources?.includes('user') ?? false;
      channel = new InputChannel();
      q = query({ prompt: channel, options });
    } catch (err) {
      fatal(errorText(err));
      return;
    }
    port.post({ t: 'ready' });
    void consume(q);
  };

  const interrupt = async (): Promise<void> => {
    if (q === null || currentTurn === null || turnDone) return;
    const turn = currentTurn;
    interrupted = true;
    denyAll('interrupted');
    try {
      await q.interrupt();
    } catch (err) {
      warn(redact(`interrupt failed: ${errorText(err)}`, secrets));
      // No result will follow a failed interrupt; end the turn here (a late result for it is then ignored).
      if (currentTurn === turn) endTurn('interrupted', null);
    }
  };

  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    denyAll('stopped');
    channel?.end();
    try {
      q?.close();
    } catch {
      // Closing an already-finished query is harmless.
    }
    exit(0);
  };

  port.onCommand((cmd) => {
    if (exiting) return;
    switch (cmd.t) {
      case 'start':
        if (prep !== null) return warn('worker already started; start ignored');
        return start(cmd.prep, cmd.env);
      case 'send':
        if (channel === null || stopping) return warn('send before start ignored');
        currentTurn = cmd.turn_id;
        interrupted = false;
        turnDone = false;
        return channel.push(userMessage(cmd.text, cmd.attachments ?? []));
      case 'interrupt':
        void interrupt();
        return;
      case 'respond':
        return respond(cmd.native_ref, cmd.response);
      case 'stop':
        return stop();
    }
  });

  return { crash: (err) => fatal(`worker crashed: ${errorText(err)}`) };
}
