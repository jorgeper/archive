import {
  AndoError,
  type AuthPrompt,
  type InputRequest,
  type InputResponse,
  type PermissionPrompt,
  type QuestionPrompt,
} from '@ando/protocol';
import type { Command } from 'commander';
import type { Ctx, Runner } from '../context.js';
import { withSessionHint } from '../errors.js';
import { keyValues, panel, success } from '../ui/format.js';
import { table } from '../ui/table.js';
import { readTextFile } from '../util/read-content.js';

type Status = InputRequest['status'];
const STATUSES: readonly Status[] = ['pending', 'resolved', 'invalidated'];

const asPermission = (r: InputRequest): PermissionPrompt => r.prompt as PermissionPrompt;
const asQuestion = (r: InputRequest): QuestionPrompt => r.prompt as QuestionPrompt;
const asAuth = (r: InputRequest): AuthPrompt => r.prompt as AuthPrompt;
const questionsOf = (r: InputRequest): QuestionPrompt['questions'] => (Array.isArray(asQuestion(r).questions) ? asQuestion(r).questions : []);

/** One short label for a request: the tool for a permission, the (first) question's header, the auth message. */
export function promptSummary(r: InputRequest): string {
  if (r.kind === 'permission') return asPermission(r).tool_name;
  if (r.kind === 'question') {
    const qs = questionsOf(r);
    const first = qs[0];
    if (first === undefined) return '';
    const label = first.header !== '' ? first.header : first.question;
    return qs.length > 1 ? `${label} (+${qs.length - 1})` : label;
  }
  return asAuth(r).message;
}

const parseStatus = (v: string): Status => {
  const s = STATUSES.find((x) => x === v);
  if (s === undefined) throw new AndoError('E_VALIDATION', `--status must be one of ${STATUSES.join(', ')}, got ${v}`);
  return s;
};

function inputTable(ctx: Ctx, rows: InputRequest[], empty: string): string {
  if (rows.length === 0) return ctx.theme.dim(empty);
  return table(
    rows.map((r) => ({
      id: r.id,
      session: r.session_id.slice(0, 12),
      kind: r.kind,
      what: promptSummary(r),
      status: r.status === 'pending' ? ctx.theme.warn(r.status) : r.status,
      created: r.created_at,
    })),
    [
      { key: 'id', header: 'ID' },
      { key: 'session', header: 'SESSION' },
      { key: 'kind', header: 'KIND' },
      { key: 'what', header: 'TOOL/QUESTION' },
      { key: 'status', header: 'STATUS' },
      { key: 'created', header: 'CREATED' },
    ],
    { theme: ctx.theme },
  );
}

function renderRequest(ctx: Ctx, r: InputRequest): string {
  const t = ctx.theme;
  const pairs: Array<[string, string]> = [
    ['id', t.bold(r.id)],
    ['session', r.session_id],
    ['turn', r.turn_id],
    ['kind', r.kind],
    ['status', r.status === 'pending' ? t.warn(r.status) : r.status],
    ['created', r.created_at],
  ];
  if (r.resolved_by !== null) pairs.push(['resolved by', r.resolved_by]);
  if (r.invalidated_reason !== null) pairs.push(['invalidated', r.invalidated_reason]);
  const body: string[] = [keyValues(t, pairs), ''];
  if (r.kind === 'permission') {
    const p = asPermission(r);
    body.push(`${t.dim('tool')} ${t.bold(p.tool_name)}`);
    if (p.description !== undefined && p.description !== '') body.push(p.description);
    body.push(t.dim('input'), JSON.stringify(p.input ?? {}, null, 2));
  } else if (r.kind === 'question') {
    questionsOf(r).forEach((q, i) => {
      if (i > 0) body.push('');
      const header = q.header === '' ? '' : `${t.dim(`[${q.header}]`)} `;
      body.push(`${header}${t.bold(q.question)}${q.multiSelect ? t.dim(' (multi-select)') : ''}`);
      for (const o of q.options) body.push(`  ${t.symbol.bullet} ${o.label}${o.description === '' ? '' : t.dim(` — ${o.description}`)}`);
    });
  } else {
    const a = asAuth(r);
    body.push(a.message, t.dim(a.instructions));
  }
  if (r.status === 'pending') {
    body.push('');
    body.push(
      t.dim(
        r.kind === 'permission'
          ? `respond: ando approval respond ${r.id} --allow|--deny`
          : r.kind === 'question'
            ? `respond: ando input respond ${r.id} ${questionsOf(r).length === 1 ? '--text …' : "--answers '{…}'"}`
            : 'respond: ando auth status',
      ),
    );
  }
  return panel(t, body.join('\n'), `input ${r.kind}`);
}

const isAnswer = (v: unknown): v is string | string[] =>
  typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'));

/** `--answers` / `--file` JSON → answers keyed by question text, every key a question of `req`. */
function parseAnswers(req: InputRequest, raw: string, source: string): Record<string, string | string[]> {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch (err) {
    throw new AndoError('E_VALIDATION', `${source} is not valid JSON: ${(err as Error).message}`);
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new AndoError('E_VALIDATION', `${source} must be a JSON object keyed by question text`);
  }
  const known = new Set(questionsOf(req).map((q) => q.question));
  const answers: Record<string, string | string[]> = {};
  const unknown: string[] = [];
  for (const [k, a] of Object.entries(v)) {
    if (!known.has(k)) unknown.push(k);
    else if (!isAnswer(a)) throw new AndoError('E_VALIDATION', `answer to "${k}" must be a string or an array of strings`);
    else answers[k] = a;
  }
  if (unknown.length > 0) {
    throw new AndoError('E_VALIDATION', `unknown question(s): ${unknown.join(', ')}; expected: ${[...known].join(', ')}`, {
      unknown,
      questions: [...known],
    });
  }
  if (Object.keys(answers).length === 0) throw new AndoError('E_VALIDATION', `${source} answers no question`);
  return answers;
}

/** `--text T` for a single question: an option label (matched case-insensitively) or free text. */
function textAnswer(req: InputRequest, text: string): Record<string, string> {
  const qs = questionsOf(req);
  const q = qs[0];
  if (qs.length !== 1 || q === undefined) {
    throw new AndoError('E_VALIDATION', `request ${req.id} asks ${qs.length} questions; answer them with --answers '{"question": "answer", …}'`, {
      questions: qs.map((x) => x.question),
    });
  }
  const label = q.options.find((o) => o.label.toLowerCase() === text.toLowerCase())?.label ?? text;
  return { [q.question]: label };
}

async function respond(ctx: Ctx, req: InputRequest, response: InputResponse): Promise<InputRequest> {
  try {
    return await (await ctx.client()).call<InputRequest>('input.respond', { id: req.id, response, client: 'cli' }, ctx.mutation());
  } catch (err) {
    throw withSessionHint(err, req.session_id);
  }
}

const showRequest = async (ctx: Ctx, id: string): Promise<InputRequest> => (await ctx.client()).call<InputRequest>('input.show', { id });

export function registerInput(program: Command, run: Runner): void {
  const input = program.command('input').description('list and answer input requests (questions) from sessions');

  input
    .command('list')
    .description('list input requests')
    .option('--session <id>', 'only requests of this session')
    .option('--status <status>', 'pending, resolved or invalidated', parseStatus)
    .action((opts: { session?: string; status?: Status }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const params: Record<string, unknown> = {};
        if (opts.session !== undefined) params['session'] = opts.session;
        if (opts.status !== undefined) params['status'] = opts.status;
        const rows = await (await ctx.client()).call<InputRequest[]>('input.list', params);
        ctx.out.result(rows, () => inputTable(ctx, rows, 'no input requests'));
      }),
    );

  input
    .command('show')
    .description('show an input request and its full prompt')
    .argument('<req>', 'request id')
    .action((id: string, _opts: unknown, cmd: Command) =>
      run(cmd, async (ctx) => {
        const req = await showRequest(ctx, id);
        ctx.out.result(req, () => renderRequest(ctx, req));
      }),
    );

  input
    .command('respond')
    .description('answer a question request (--text for one question, --answers or --file JSON for several)')
    .argument('<req>', 'request id')
    .option('--text <text>', 'the answer to a single-question request: an option label or free text')
    .option('--answers <json>', 'JSON object of answers keyed by question text')
    .option('--file <file>', 'read the answers JSON from FILE')
    .action((id: string, opts: { text?: string; answers?: string; file?: string }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const given = [opts.text, opts.answers, opts.file].filter((v) => v !== undefined).length;
        if (given !== 1) throw new AndoError('E_VALIDATION', 'pass exactly one of --text, --answers or --file');
        const req = await showRequest(ctx, id);
        if (req.kind === 'permission') {
          throw new AndoError('E_VALIDATION', `request ${id} is a permission request`, { hint: `ando approval respond ${id} --allow|--deny` });
        }
        if (req.kind !== 'question') {
          throw new AndoError('E_VALIDATION', `request ${id} is an ${req.kind} request and cannot be answered here`, { hint: 'ando auth status' });
        }
        let answers: Record<string, string | string[]>;
        if (opts.text !== undefined) answers = textAnswer(req, opts.text);
        else if (opts.answers !== undefined) answers = parseAnswers(req, opts.answers, '--answers');
        else answers = parseAnswers(req, readTextFile(opts.file ?? ''), opts.file ?? '--file');
        const res = await respond(ctx, req, { kind: 'question', answers });
        ctx.out.result(res, () => success(ctx.theme, `request ${ctx.theme.bold(id)} answered`));
      }),
    );
}

export function registerApproval(program: Command, run: Runner): void {
  const approval = program.command('approval').description('list and answer tool permission requests from sessions');

  approval
    .command('list')
    .description('list permission requests (pending by default)')
    .option('--session <id>', 'only requests of this session')
    .option('--status <status>', 'pending (default), resolved or invalidated', parseStatus)
    .action((opts: { session?: string; status?: Status }, cmd: Command) =>
      run(cmd, async (ctx) => {
        const params: Record<string, unknown> = { status: opts.status ?? 'pending' };
        if (opts.session !== undefined) params['session'] = opts.session;
        const rows = (await (await ctx.client()).call<InputRequest[]>('input.list', params)).filter((r) => r.kind === 'permission');
        ctx.out.result(rows, () => inputTable(ctx, rows, 'no permission requests'));
      }),
    );

  approval
    .command('respond')
    .description('allow or deny a permission request')
    .argument('<req>', 'request id')
    .option('--allow', 'let the tool run')
    .option('--deny', 'refuse the tool call')
    .option('--message <text>', 'a note for the agent (why it was denied)')
    .option('--remember', 'apply the decision to matching future requests')
    .action((id: string, opts: { allow?: boolean; deny?: boolean; message?: string; remember?: boolean }, cmd: Command) =>
      run(cmd, async (ctx) => {
        if ((opts.allow === true) === (opts.deny === true)) throw new AndoError('E_VALIDATION', 'pass exactly one of --allow or --deny');
        const req = await showRequest(ctx, id);
        if (req.kind !== 'permission') {
          throw new AndoError('E_VALIDATION', `request ${id} is a ${req.kind} request, not a permission request`, {
            hint: `ando input respond ${id} --text …`,
          });
        }
        const behavior = opts.allow === true ? 'allow' : 'deny';
        const response: InputResponse = { kind: 'permission', behavior, remember: opts.remember === true };
        if (opts.message !== undefined) response.message = opts.message;
        const res = await respond(ctx, req, response);
        ctx.out.result(res, () => success(ctx.theme, `request ${ctx.theme.bold(id)} ${behavior === 'allow' ? 'allowed' : 'denied'}`));
      }),
    );
}
