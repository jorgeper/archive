import fs from 'node:fs/promises';
import path from 'node:path';
import { cancel, confirm, isCancel } from '@clack/prompts';
import {
  type AndoEvent,
  AndoError,
  type ExecutionState,
  type ImageMediaType,
  type InputRequest,
  MAX_ATTACHMENT_BYTES,
  type SessionListItem,
  type TurnAttachment,
  type TurnRecord,
  type SessionRecord,
  type SessionRuntimeInfo,
  type SessionSnapshot,
} from '@ando/protocol';
import type { SkillDrift } from '@ando/core';
import type { Command } from 'commander';
import type { Client } from '../client/connection.js';
import type { Ctx, Runner } from '../context.js';
import { withSessionHint } from '../errors.js';
import { type DoneReason, EventText, type FollowStop, followEvents } from '../ui/follow.js';
import { keyValues, list, panel, success } from '../ui/format.js';
import { formatCost, formatMs, renderEvent, truncate } from '../ui/render-event.js';
import { table } from '../ui/table.js';
import { requireField } from '../util/protocol-guard.js';
import { readContent } from '../util/read-content.js';

/** Commander accumulator for a repeatable option. */
const collect = (value: string, prev: string[]): string[] => [...prev, value];

const stdinIsTty = (ctx: Ctx): boolean => ((ctx.streams.stdin ?? process.stdin) as { isTTY?: boolean }).isTTY === true;

const IMAGE_TYPES: Record<string, ImageMediaType> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** `--image <path>` as a wire attachment: the type from the extension, the bytes as base64, the size checked. */
async function readImage(file: string): Promise<TurnAttachment> {
  const media_type = IMAGE_TYPES[path.extname(file).slice(1).toLowerCase()];
  if (media_type === undefined) throw new AndoError('E_VALIDATION', `${file}: images must be .png, .jpg, .jpeg, .gif or .webp`);
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(file);
  } catch (err) {
    throw new AndoError('E_VALIDATION', `${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new AndoError('E_VALIDATION', `${file} is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB; images may be at most 5 MB`);
  }
  return { kind: 'image', media_type, name: path.basename(file), data: bytes.toString('base64') };
}
import { registerAttach } from './attach.js';
import { promptSummary } from './input.js';

export type SessionShow = {
  session: SessionRecord;
  snapshot: SessionSnapshot;
  runtime: SessionRuntimeInfo | null;
  skill_drift: SkillDrift[];
  pending_inputs: InputRequest[];
  controller: { lease_id: string; client: string; acquired_at: string } | null;
};

type DeleteResult = { deleted: string; retained: string[] };

/** Sessions with no worker: following them after the replay would wait forever. */
const ENDED: ReadonlySet<ExecutionState> = new Set<ExecutionState>(['stopped', 'failed', 'recovery_required']);
const DEFAULT_WIDTH = 120;
const EVENT_PAGE = 1000;

/** Runs `fn`, attaching the session-scoped hint (E_BUSY → observe) to any error. */
export async function onSession<T>(id: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw withSessionHint(err, id);
  }
}

export function outputWidth(ctx: Ctx): number {
  const cols = (ctx.streams.stdout as { columns?: unknown }).columns;
  return typeof cols === 'number' && cols > 0 ? cols : DEFAULT_WIDTH;
}

const nonNegativeInt = (flag: string) => (v: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new AndoError('E_VALIDATION', `${flag} must be a non-negative integer, got ${v}`);
  return n;
};

/** ISO → local `HH:MM:SS` when colored (a person is reading); the raw ISO otherwise (stable for scripts and tests). */
function when(ctx: Ctx, iso: string): string {
  if (!ctx.color) return iso;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toTimeString().slice(0, 8);
}

/** Live Ink view; loaded only when a TTY will show it. */
async function followInk(ctx: Ctx, client: Client, id: string, after: number, stop: FollowStop): Promise<DoneReason> {
  const [{ render }, { createElement }, { FollowView }] = await Promise.all([import('ink'), import('react'), import('../ui/events.js')]);
  let reason: DoneReason = 'disconnected';
  const app = render(
    createElement(FollowView, { client, sessionId: id, after, stop, color: ctx.color, onDone: (r: DoneReason) => (reason = r) }),
    { stdout: ctx.streams.stdout, stderr: ctx.streams.stderr, stdin: ctx.streams.stdin ?? process.stdin, exitOnCtrlC: false, patchConsole: false },
  );
  await app.waitUntilExit();
  return reason;
}

/**
 * Follows `id` until `stop`: NDJSON events under `--json`, plain rendered lines without a TTY, the Ink view
 * otherwise. Exits normally on every end but a lost connection; never interrupts the turn.
 */
async function follow(ctx: Ctx, client: Client, id: string, after: number, stop: FollowStop): Promise<void> {
  let reason: DoneReason;
  if (ctx.interactive) reason = await followInk(ctx, client, id, after, stop);
  else {
    // Ctrl-C without Ink: stop following (exit 0), never interrupt the turn — same as the Ink view.
    const detach = new AbortController();
    const onSigint = (): void => detach.abort();
    process.once('SIGINT', onSigint);
    try {
      if (ctx.json) {
        reason = await followEvents(client, id, after, stop, (ev) => ctx.out.line(ev, () => ''), detach.signal);
      } else {
        const text = new EventText({ color: ctx.color, width: outputWidth(ctx) });
        const write = (s: string): void => {
          if (s !== '') ctx.streams.stdout.write(s);
        };
        reason = await followEvents(client, id, after, stop, (ev) => write(text.next(ev)), detach.signal);
        write(text.end());
      }
    } finally {
      process.removeListener('SIGINT', onSigint);
    }
    if (reason === 'detached') ctx.streams.stderr.write(`still running; ando session observe ${id} --follow to continue\n`);
  }
  if (reason === 'disconnected') {
    throw new AndoError('E_SERVER_UNAVAILABLE', 'lost the connection to the supervisor while following', {
      hint: `ando session observe ${id} --follow`,
    });
  }
}

/** All events after `after`, page by page. */
async function allEvents(client: Client, id: string, after: number): Promise<AndoEvent[]> {
  const out: AndoEvent[] = [];
  let cursor = after;
  for (;;) {
    const page = await client.call<AndoEvent[]>('session.events', { id, after: cursor, limit: EVENT_PAGE });
    out.push(...page);
    const last = page.at(-1);
    if (last === undefined || page.length < EVENT_PAGE) return out;
    cursor = last.seq;
  }
}

/** What `session show` prints. Only the theme is read, so the TUI's info view reuses it. */
export function renderShow(ctx: Pick<Ctx, 'theme'>, res: SessionShow, width?: number): string {
  const t = ctx.theme;
  const s = res.session;
  const state = s.state_reason === null ? t.state(s.execution_state) : `${t.state(s.execution_state)} ${t.dim(`(${s.state_reason})`)}`;
  const pairs: Array<[string, string]> = [
    ['id', t.bold(s.id)],
    ['agent', `${s.agent_name}@${s.agent_version}`],
    ['state', state],
    ['task status', s.task_status],
    ['task', s.task_objective],
    ['workspace', s.workspace],
    ['model', s.effort === null ? s.model : `${s.model} (effort ${s.effort})`],
    ['mode', s.permission_mode],
    ['harness', s.harness],
    ['runtime session', s.runtime_session_id ?? t.dim('none')],
    ['active turn', s.active_turn_id ?? t.dim('none')],
    ['last seq', String(s.last_event_seq)],
    ['created', s.created_at],
    ['updated', s.updated_at],
  ];
  const lines = [panel(t, keyValues(t, pairs), `session ${s.agent_name}`, width), renderConfigured(ctx, res, width), renderRuntime(ctx, res, width)];
  const pendingLabel = `pending inputs: ${res.pending_inputs.length}`;
  lines.push(res.pending_inputs.length > 0 ? t.warn(pendingLabel) : pendingLabel);
  for (const i of res.pending_inputs) lines.push(`  ${i.id}  ${i.kind}  ${promptSummary(i)}`);
  lines.push(`controller: ${res.controller === null ? 'none' : res.controller.client}`);
  return lines.join('\n');
}

/** What the session was created with: the agent definition frozen in its snapshot. */
function renderConfigured(ctx: Pick<Ctx, 'theme'>, res: SessionShow, width?: number): string {
  const t = ctx.theme;
  const d = res.snapshot.agent.definition;
  const drifted = new Map(res.skill_drift.map((x) => [x.name, x]));
  const skillLabel = (name: string): string => {
    const x = drifted.get(name);
    if (x === undefined) return name;
    return `${name} ${t.warn(x.actual === null ? '(missing)' : '(modified)')}`;
  };
  const pairs: Array<[string, string]> = [
    ['agent', `${d.name}@${res.snapshot.agent.version}`],
    ['skills', list(res.snapshot.skills.map((k) => skillLabel(k.name)))],
    ['mcp servers', list(res.snapshot.mcp_servers.map((m) => m.name))],
    ['disallowed tools', list(d.permissions.disallowed_tools)],
    ['memory access', d.memory.access],
  ];
  const warn = res.skill_drift.length === 0 ? '' : `\n${t.warn('pinned skill copies differ from the snapshot; skills are read-only by design, state belongs in the workspace or agent memory')}`;
  return panel(t, `${keyValues(t, pairs)}${warn}`, 'configured (snapshot)', width);
}

/** What the runtime actually loaded, from its latest `runtime.initialized` report. */
function renderRuntime(ctx: Pick<Ctx, 'theme'>, res: SessionShow, width?: number): string {
  const t = ctx.theme;
  const r = res.runtime;
  if (r === null) return panel(t, t.dim('not started yet: tools and skills are known once the first turn runs'), 'runtime', width);
  const pairs: Array<[string, string]> = [
    ['model', r.model],
    ['tools', `${r.tools.length}`],
    ['skills', list(r.skills)],
    ['mcp servers', list(r.mcp_servers.map((m) => `${m.name} (${m.status})`))],
    ['plugins', list(r.plugins.map((p) => p.name))],
    ['reported', r.inherited_settings ? `${r.at} ${t.dim('· inherited user settings')}` : r.at],
  ];
  const tools = r.tools.length === 0 ? '' : `\n\n${t.dim('tools')}\n${wrapList(r.tools, 100)}`;
  return panel(t, `${keyValues(t, pairs)}${tools}`, 'runtime', width);
}

function wrapList(items: readonly string[], width: number): string {
  const lines: string[] = [];
  let cur = '';
  for (const it of items) {
    const next = cur === '' ? it : `${cur}, ${it}`;
    if (next.length > width && cur !== '') {
      lines.push(cur);
      cur = it;
    } else cur = next;
  }
  if (cur !== '') lines.push(cur);
  return lines.join('\n');
}

/** The full snapshot: definition with system prompt, skill checksums and MCP definitions as frozen at create. */
function renderSnapshot(ctx: Ctx, res: SessionShow): string {
  const t = ctx.theme;
  const snap = res.snapshot;
  const d = snap.agent.definition;
  const head: Array<[string, string]> = [
    ['agent', `${d.name}@${snap.agent.version} ${t.dim(snap.agent.id)}`],
    ['created', snap.created_at],
    ['workspace', snap.workspace],
    ['model', snap.effort === null ? snap.model : `${snap.model} (effort ${snap.effort})`],
    ['permission mode', d.permissions.mode],
    ['disallowed tools', list(d.permissions.disallowed_tools)],
    ['memory access', d.memory.access],
    ['memory dir', snap.memory_dir],
  ];
  const parts = [keyValues(t, head)];
  parts.push(`\n${t.dim('skills')}`);
  if (snap.skills.length === 0) parts.push('none');
  for (const k of snap.skills) parts.push(`  ${k.name}  ${t.dim(`${k.sha256.slice(0, 12)}  ${k.dir}`)}`);
  parts.push(`\n${t.dim('mcp servers')}`);
  if (snap.mcp_servers.length === 0) parts.push('none');
  for (const m of snap.mcp_servers) {
    const def = m.definition;
    const where = def.type === 'stdio' ? `${def.command} ${def.args.join(' ')}`.trim() : def.url;
    parts.push(`  ${m.name}  ${t.dim(`${def.type}  ${where}`)}`);
  }
  parts.push(`\n${t.dim('system prompt')}\n${d.system_prompt.trimEnd()}`);
  return panel(t, parts.join('\n'), `snapshot ${res.session.id}`);
}

async function confirmDelete(ctx: Ctx, id: string): Promise<boolean> {
  const answer = await confirm({
    message: `Delete session ${id}? Its events, turns and inputs are removed; workspace files are kept.`,
    initialValue: false,
    output: ctx.streams.stdout,
  });
  if (isCancel(answer)) {
    cancel('cancelled', { output: ctx.streams.stdout });
    return false;
  }
  return answer;
}

type Lifecycle = { name: 'interrupt' | 'stop' | 'resume' | 'complete' | 'reopen'; verb: string; description: string };
const LIFECYCLE: Lifecycle[] = [
  { name: 'interrupt', verb: 'interrupted', description: 'interrupt the running turn (the session stays live)' },
  { name: 'stop', verb: 'stopped', description: "stop the session's worker (resume it later)" },
  { name: 'resume', verb: 'resumed', description: 'start a worker for a stopped or recovered session' },
  { name: 'complete', verb: 'completed', description: "mark the session's task completed" },
  { name: 'reopen', verb: 'reopened', description: "mark the session's task open again" },
];

const isSession = (v: unknown): v is SessionRecord =>
  typeof v === 'object' && v !== null && typeof (v as { execution_state?: unknown }).execution_state === 'string';

export function registerSession(program: Command, run: Runner): void {
  const session = program.command('session').description('create, drive and observe agent sessions');

  session
    .command('create')
    .description('create a session of an agent on a task in a workspace (no worker starts until the first send)')
    .requiredOption('--agent <ref>', 'agent name or id')
    .requiredOption('--task <text>', 'the task objective')
    .option('--workspace <path>', "working directory for the agent (default: the agent's workspace.default)")
    .option('--harness <h>', 'agent runtime (claude-code or fake)')
    .option('--model <m>', "override the agent's model")
    .option('--effort <e>', "override the agent's effort")
    .option('--allow-shared-workspace', 'allow other writing sessions on the same workspace')
    .action(
      (
        opts: { agent: string; task: string; workspace?: string; harness?: string; model?: string; effort?: string; allowSharedWorkspace?: boolean },
        cmd: Command,
      ) =>
        run(cmd, async (ctx) => {
          const params: Record<string, unknown> = { agent: opts.agent, task: opts.task };
          // Resolve here: the supervisor's cwd is ANDO_HOME, not the user's.
          if (opts.workspace !== undefined) params['workspace'] = path.resolve(process.cwd(), opts.workspace);
          if (opts.harness !== undefined) params['harness'] = opts.harness;
          if (opts.model !== undefined) params['model'] = opts.model;
          if (opts.effort !== undefined) params['effort'] = opts.effort;
          if (opts.allowSharedWorkspace === true) params['allow_shared_workspace'] = true;
          const s = await (await ctx.client()).call<SessionRecord>('session.create', params, ctx.mutation());
          const t = ctx.theme;
          ctx.out.result(s, () =>
            [
              success(t, `created session ${t.bold(s.id)} ${t.dim(`${s.agent_name}@${s.agent_version} · ${s.model} · ${s.harness}`)}`),
              `  ${t.dim('next:')} ando session send ${s.id} "…"`,
            ].join('\n'),
          );
        }),
    );

  session
    .command('list')
    .description('list sessions')
    .action((_opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const sessions = await (await ctx.client()).call<SessionListItem[]>('session.list', {});
        if (sessions[0] !== undefined) requireField(sessions[0], 'cost_usd', 'session cost');
        ctx.out.result(sessions, () => {
          if (sessions.length === 0) return ctx.theme.dim('no sessions yet — create one with: ando session create --agent A --task T --workspace W');
          return table(
            sessions.map((s) => ({
              id: s.id,
              agent: s.agent_name,
              state: ctx.theme.state(s.execution_state),
              task: truncate(s.task_objective.replace(/\s+/g, ' '), 40),
              cost: s.cost_usd === 0 ? ctx.theme.dim('$0.00') : formatCost(s.cost_usd),
              pending: s.pending_inputs === 0 ? ctx.theme.dim('0') : String(s.pending_inputs),
              updated: when(ctx, s.updated_at),
            })),
            [
              { key: 'id', header: 'ID' },
              { key: 'agent', header: 'AGENT' },
              { key: 'state', header: 'STATE' },
              { key: 'task', header: 'TASK' },
              { key: 'cost', header: 'COST', align: 'right' },
              { key: 'pending', header: 'PENDING', align: 'right' },
              { key: 'updated', header: 'UPDATED' },
            ],
            { theme: ctx.theme },
          );
        });
      }),
    );

  session
    .command('turns')
    .description("list a session's turns: status, start, duration, cost and error")
    .argument('<id>', 'session id')
    .action((id: string, _opts: unknown, cmd: Command) =>
      run(cmd, (ctx) =>
        onSession(id, async () => {
          const turns = await (await ctx.client()).call<TurnRecord[]>('session.turns', { id });
          ctx.out.result(turns, () => {
            if (turns.length === 0) return ctx.theme.dim('no turns yet');
            return table(
              turns.map((t) => ({
                id: t.id,
                status: t.status,
                started: when(ctx, t.started_at),
                duration: t.ended_at === null ? '…' : formatMs(Date.parse(t.ended_at) - Date.parse(t.started_at)),
                cost: t.cost_usd === null ? '' : formatCost(t.cost_usd),
                error: t.error === null ? '' : truncate(t.error.replace(/\s+/g, ' '), 40),
              })),
              [
                { key: 'id', header: 'ID' },
                { key: 'status', header: 'STATUS' },
                { key: 'started', header: 'STARTED' },
                { key: 'duration', header: 'DURATION', align: 'right' },
                { key: 'cost', header: 'COST', align: 'right' },
                { key: 'error', header: 'ERROR' },
              ],
              { theme: ctx.theme },
            );
          });
        }),
      ),
    );

  session
    .command('show')
    .description('show a session: its state, the agent configuration it was created with, what the runtime loaded, pending inputs and controller')
    .argument('<id>', 'session id')
    .option('--snapshot', 'print the full frozen snapshot instead (system prompt, skill checksums, MCP definitions)')
    .action((id: string, opts: { snapshot?: boolean }, cmd: Command) =>
      run(cmd, (ctx) =>
        onSession(id, async () => {
          const res = await (await ctx.client()).call<SessionShow>('session.show', { id });
          // A supervisor started from an older build answers without these fields; say so instead of crashing.
          if ((res as Partial<SessionShow>).snapshot === undefined || (res as Partial<SessionShow>).skill_drift === undefined) {
            throw new AndoError(
              'E_PROTOCOL_VERSION',
              'the running supervisor predates this CLI build and does not report session snapshots; run `ando server stop` and retry',
              { missing: ['snapshot', 'runtime', 'skill_drift'] },
            );
          }
          ctx.out.result(res, () => (opts.snapshot === true ? renderSnapshot(ctx, res) : renderShow(ctx, res)));
        }),
      ),
    );

  session
    .command('send')
    .description('send a message to a session (from MESSAGE, --file or stdin), starting a turn')
    .argument('<id>', 'session id')
    .argument('[message]', 'the message text')
    .option('--file <file>', 'read the message from FILE')
    .option('--image <path>', 'attach an image (PNG, JPEG, GIF or WebP, at most 5 MB); repeatable', collect, [])
    .option('--follow', 'follow the turn until it ends (NDJSON events under --json)')
    .action((id: string, message: string | undefined, opts: { file?: string; image: string[]; follow?: boolean }, cmd: Command) =>
      run(cmd, (ctx) =>
        onSession(id, async () => {
          if (message !== undefined && opts.file !== undefined) {
            throw new AndoError('E_VALIDATION', 'pass the message as an argument or with --file, not both');
          }
          const attachments = await Promise.all(opts.image.map(readImage));
          // With images the text may be empty (the image goes alone); without them a message is required.
          const text =
            message !== undefined
              ? message
              : attachments.length > 0 && opts.file === undefined && stdinIsTty(ctx)
                ? ''
                : await readContent(ctx, opts.file, 'message is required (pass it as an argument, with --file, or on stdin)');
          if (text.trim() === '' && attachments.length === 0) throw new AndoError('E_VALIDATION', 'message is required (it is empty)');
          const client = await ctx.client();
          // Events after this seq belong to the new turn (or happened while it ran).
          const baseline = opts.follow === true ? (await client.call<SessionShow>('session.show', { id })).session.last_event_seq : 0;
          const params = attachments.length === 0 ? { id, text, client: 'cli' } : { id, text, attachments, client: 'cli' };
          const res = await client.call<{ turn_id: string }>('session.send', params, ctx.mutation());
          if (opts.follow !== true) {
            ctx.out.result(res, () => `${ctx.theme.brand('▶')} turn ${ctx.theme.bold(res.turn_id)} started`);
            return;
          }
          if (ctx.requestId === undefined) {
            await follow(ctx, client, id, baseline, { afterSeq: baseline, turnId: res.turn_id });
            return;
          }
          // A replayed send may name a turn that started (or ended) before `baseline`: replay the history and
          // show only that turn.
          await follow(ctx, client, id, 0, { afterSeq: baseline, turnId: res.turn_id, onlyTurn: true });
        }),
      ),
    );

  session
    .command('observe')
    .alias('events')
    .description("print a session's events (NDJSON under --json); --follow keeps watching until the turn ends")
    .argument('<id>', 'session id')
    .option('--follow', 'keep following live events until the current or next turn ends (Ctrl-C detaches)')
    .option('--after <n>', 'only events after this seq', nonNegativeInt('--after'), 0)
    .action((id: string, opts: { follow?: boolean; after: number }, cmd: Command) =>
      run(cmd, (ctx) =>
        onSession(id, async () => {
          const client = await ctx.client();
          if (opts.follow === true) {
            const s = (await client.call<SessionShow>('session.show', { id })).session;
            await follow(ctx, client, id, opts.after, { afterSeq: s.last_event_seq, endAfterReplay: ENDED.has(s.execution_state) });
            return;
          }
          const events = await allEvents(client, id, opts.after);
          if (ctx.json) {
            for (const ev of events) ctx.out.line(ev, () => '');
            return;
          }
          const width = outputWidth(ctx);
          const lines = events.flatMap((ev) => {
            const line = renderEvent(ev, { color: ctx.color, width, deltas: 'skip' });
            return line === null ? [] : [line];
          });
          ctx.streams.stdout.write(lines.length === 0 ? `${ctx.theme.dim('no events')}\n` : `${lines.join('\n')}\n`);
        }),
      ),
    );

  registerAttach(session, run);

  for (const lc of LIFECYCLE) {
    session
      .command(lc.name)
      .description(lc.description)
      .argument('<id>', 'session id')
      .action((id: string, _opts: unknown, cmd: Command) =>
        run(cmd, (ctx) =>
          onSession(id, async () => {
            const res = await (await ctx.client()).call<unknown>(`session.${lc.name}`, { id }, ctx.mutation());
            const t = ctx.theme;
            ctx.out.result(res, () => {
              const head = success(t, `session ${t.bold(id)} ${lc.verb}`);
              if (!isSession(res)) return head;
              return `${head} ${t.dim('→')} ${t.state(res.execution_state)} ${t.dim(`· task ${res.task_status}`)}`;
            });
          }),
        ),
      );
  }

  session
    .command('delete')
    .description('delete a session record (workspace files and provider transcripts are kept)')
    .argument('<id>', 'session id')
    .option('-y, --yes', 'do not ask for confirmation')
    .action((id: string, opts: { yes?: boolean }, cmd: Command) =>
      run(cmd, (ctx) =>
        onSession(id, async () => {
          if (opts.yes !== true) {
            if (!ctx.interactive) {
              throw new AndoError('E_CONFIRMATION_REQUIRED', `deleting session ${id} requires confirmation`, { session_id: id, hint: 're-run with --yes' });
            }
            if (!(await confirmDelete(ctx, id))) {
              throw new AndoError('E_CONFIRMATION_REQUIRED', `not deleting session ${id}`, { session_id: id, hint: 're-run with --yes' });
            }
          }
          const res = await (await ctx.client()).call<DeleteResult>('session.delete', { id, confirmed: true }, ctx.mutation());
          const t = ctx.theme;
          ctx.out.result(res, () => [success(t, `session ${t.bold(id)} deleted`), 'retained:', ...res.retained.map((r) => `  ${t.dim('-')} ${r}`)].join('\n'));
        }),
      ),
    );
}
