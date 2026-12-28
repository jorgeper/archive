import type { InputRequest } from '@ando/protocol';
import { connected } from './common.js';
import type { Action, ActionContext } from './registry.js';

/** The selected pending request on the Inbox tab, while connected. */
const request = (ctx: ActionContext): InputRequest | undefined =>
  ctx.tab === 'inbox' && connected(ctx) ? ctx.snapshot.inbox.find((r) => r.id === ctx.selected) : undefined;
const hasRequest = (ctx: ActionContext): boolean => request(ctx) !== undefined;

export const INBOX_ACTIONS: readonly Action[] = [
  { id: 'inbox.answer', label: 'Answer', group: 'inbox', accelerator: 'a', bar: 1, applies: hasRequest, run: async (ctx) => ctx.ui.focusDetail({ card: true }) },
  {
    id: 'inbox.openSession',
    label: 'Open session',
    group: 'inbox',
    accelerator: 'o',
    bar: 2,
    applies: hasRequest,
    run: async (ctx) => {
      const r = request(ctx);
      if (r === undefined) return;
      ctx.model.select('sessions', r.session_id);
      ctx.model.setTab('sessions');
    },
  },
];
