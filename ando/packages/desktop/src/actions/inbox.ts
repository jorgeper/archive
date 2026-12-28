import type { InputRequest, InputResponse } from '@ando/protocol';
import { requestOf, str } from './common.js';
import type { Action, ActionContext } from './registry.js';

const hasRequest = (ctx: ActionContext): boolean => requestOf(ctx) !== undefined;
const isPermission = (ctx: ActionContext): boolean => requestOf(ctx)?.kind === 'permission';
const isQuestion = (ctx: ActionContext): boolean => requestOf(ctx)?.kind === 'question';

/** Answers the request `ctx` is about with `response` (a no-op when it was resolved meanwhile). */
const respond =
  (response: (values: Record<string, unknown>) => InputResponse) =>
  async (ctx: ActionContext, values: Record<string, unknown> = {}): Promise<void> => {
    const r = requestOf(ctx);
    if (r !== undefined) await ctx.model.respond(r, response(values));
  };

const onRequest =
  (f: (ctx: ActionContext, r: InputRequest) => void) =>
  async (ctx: ActionContext): Promise<void> => {
    const r = requestOf(ctx);
    if (r !== undefined) f(ctx, r);
  };

export const INBOX_ACTIONS: readonly Action[] = [
  {
    id: 'inbox.allow',
    label: 'Allow',
    group: 'inbox',
    key: 'a',
    strip: 0,
    section: 1,
    applies: isPermission,
    run: respond(() => ({ kind: 'permission', behavior: 'allow', remember: false })),
  },
  {
    id: 'inbox.allowAlways',
    label: 'Allow always',
    group: 'inbox',
    key: 'A',
    section: 1,
    applies: isPermission,
    run: respond(() => ({ kind: 'permission', behavior: 'allow', remember: true })),
  },
  {
    id: 'inbox.deny',
    label: 'Deny',
    group: 'inbox',
    key: 'd',
    danger: true,
    strip: 1,
    section: 1,
    applies: isPermission,
    run: respond(() => ({ kind: 'permission', behavior: 'deny', remember: false })),
  },
  {
    id: 'inbox.denyMessage',
    label: 'Deny with message…',
    group: 'inbox',
    key: 'm',
    section: 1,
    applies: isPermission,
    form: {
      title: 'Deny with message',
      submit: 'Deny',
      danger: true,
      fields: [{ kind: 'text', key: 'message', label: 'Message', multiline: true, required: true, placeholder: 'What the agent should do instead' }],
    },
    run: respond((v) => ({ kind: 'permission', behavior: 'deny', message: str(v['message']).trim(), remember: false })),
  },
  {
    id: 'inbox.answer',
    label: 'Answer',
    group: 'inbox',
    key: 'a',
    strip: 0,
    section: 1,
    applies: isQuestion,
    // The Inbox detail shows the question card; from an Overview row the session view shows it.
    run: onRequest((ctx, r) => {
      if (ctx.tab !== 'inbox') ctx.ui.goTo('sessions', r.session_id);
      ctx.ui.focusCard();
    }),
  },
  {
    id: 'inbox.openSession',
    label: 'Open session',
    group: 'inbox',
    key: 'o',
    strip: 2,
    section: 2,
    applies: hasRequest,
    run: onRequest((ctx, r) => ctx.ui.goTo('sessions', r.session_id)),
  },
];
