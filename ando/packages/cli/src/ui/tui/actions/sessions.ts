import { type SessionAction, TRANSITIONS } from '@ando/core';
import type { SessionListItem } from '@ando/protocol';
import { shortId } from '../../notable.js';
import type { FormSpec, FormValues } from '../form/spec.js';
import { connected, str } from './common.js';
import type { Action, ActionContext } from './registry.js';

/** The selected session on the Sessions tab, while connected. */
const session = (ctx: ActionContext): SessionListItem | undefined =>
  ctx.tab === 'sessions' && connected(ctx) ? ctx.snapshot.sessions.find((s) => s.id === ctx.selected) : undefined;
const hasSession = (ctx: ActionContext): boolean => session(ctx) !== undefined;
/** Whether the core state machine allows `action` from the selected session's state. */
const allows = (ctx: ActionContext, action: SessionAction): boolean => {
  const s = session(ctx);
  return s !== undefined && TRANSITIONS[s.execution_state][action] !== undefined;
};

/**
 * The new-session form (§6.6): the agent starts on the selected session's agent (Sessions tab) or the selected agent
 * (Agents tab); workspace and model show the defaults of the agent the select is on as placeholders.
 */
function newSessionForm(ctx: ActionContext): FormSpec {
  const agents = ctx.snapshot.agents;
  const preselect =
    ctx.tab === 'agents' ? agents.find((a) => a.id === ctx.selected)?.definition.name : ctx.tab === 'sessions' ? session(ctx)?.agent_name : undefined;
  const initial = agents.find((a) => a.definition.name === preselect) ?? agents[0];
  const chosen = (values: FormValues) => agents.find((a) => a.definition.name === values['agent']);
  return {
    title: 'New session',
    submit: 'Create',
    fields: [
      {
        key: 'agent',
        label: 'agent',
        kind: 'select',
        options: agents.map((a) => ({ value: a.definition.name, label: a.definition.name })),
        ...(initial === undefined ? {} : { initial: initial.definition.name }),
      },
      { key: 'task', label: 'task', kind: 'text', multiline: true, required: true },
      { key: 'workspace', label: 'workspace', kind: 'path', mustExist: true, placeholder: (v) => chosen(v)?.definition.workspace.default ?? '' },
      { key: 'model', label: 'model', kind: 'text', placeholder: (v) => chosen(v)?.definition.model.default ?? '' },
    ],
  };
}

export const SESSION_ACTIONS: readonly Action[] = [
  {
    id: 'sessions.answer',
    label: 'Answer pending input',
    group: 'session',
    accelerator: 'a',
    bar: 0,
    applies: (ctx) => (session(ctx)?.pending_inputs ?? 0) > 0,
    run: async (ctx) => ctx.ui.focusDetail({ card: true }),
  },
  { id: 'sessions.open', label: 'Open', group: 'session', accelerator: 'o', bar: 1, applies: hasSession, run: async (ctx) => ctx.ui.focusDetail() },
  {
    id: 'sessions.send',
    label: 'Send a message',
    group: 'session',
    accelerator: 's',
    bar: 2,
    applies: hasSession,
    run: async (ctx) => ctx.ui.focusDetail({ composer: true }),
  },
  {
    id: 'sessions.interrupt',
    label: 'Interrupt turn',
    group: 'session',
    accelerator: 'i',
    bar: 3,
    applies: hasSession,
    enabled: (ctx) => (allows(ctx, 'interrupt') ? true : 'no turn is running'),
    run: (ctx) => ctx.model.interrupt(),
  },
  {
    id: 'sessions.stop',
    label: 'Stop session',
    group: 'session',
    accelerator: 'x',
    danger: true,
    bar: 4,
    applies: hasSession,
    // Only `created` and `stopped` cannot stop.
    enabled: (ctx) => (allows(ctx, 'stop') ? true : session(ctx)?.execution_state === 'created' ? 'session has not started' : 'session already stopped'),
    confirm: (ctx) => {
      const s = session(ctx);
      return s === undefined ? 'Stop the session?' : `Stop ${s.agent_name}'s session?`;
    },
    run: async (ctx) => {
      const s = session(ctx);
      if (s !== undefined) await ctx.model.stopSession(s.id);
    },
  },
  {
    id: 'sessions.resume',
    label: 'Resume',
    group: 'session',
    accelerator: 'r',
    applies: hasSession,
    // Refused only while live (idle, running, waiting_for_input).
    enabled: (ctx) => (allows(ctx, 'resume') ? true : 'session is not stopped'),
    run: (ctx) => ctx.model.resume(),
  },
  {
    id: 'sessions.complete',
    label: 'Complete task',
    group: 'session',
    accelerator: 'c',
    applies: hasSession,
    enabled: (ctx) => (session(ctx)?.task_status === 'completed' ? 'task already completed' : true),
    run: (ctx) => ctx.model.complete(),
  },
  {
    id: 'sessions.reopen',
    label: 'Reopen task',
    group: 'session',
    accelerator: 'p',
    applies: hasSession,
    enabled: (ctx) => (session(ctx)?.task_status === 'completed' ? true : 'task is open'),
    run: (ctx) => ctx.model.reopen(),
  },
  { id: 'sessions.info', label: 'Show info', group: 'session', accelerator: 'I', applies: hasSession, run: async (ctx) => ctx.ui.focusDetail({ info: true }) },
  {
    id: 'sessions.copyId',
    label: 'Copy session id',
    group: 'session',
    accelerator: 'y',
    applies: hasSession,
    // OSC 52 asks the terminal to put the id on the clipboard; without a terminal to write to, the toast shows it.
    run: async (ctx) => {
      const s = session(ctx);
      if (s === undefined) return;
      if (ctx.ui.writeRaw(`\u001b]52;c;${Buffer.from(s.id).toString('base64')}\u0007`)) ctx.ui.toast('ok', `copied ${s.id}`);
      else ctx.ui.toast('ok', `session ${s.id}`);
    },
  },
  {
    id: 'sessions.delete',
    label: 'Delete session',
    group: 'session',
    accelerator: 'd',
    danger: true,
    applies: hasSession,
    confirm: (ctx) => `Delete session ${shortId(session(ctx)?.id ?? '')}?`,
    run: async (ctx) => {
      const s = session(ctx);
      if (s !== undefined) await ctx.model.deleteSession(s.id);
    },
  },
  {
    id: 'sessions.new',
    label: 'New session',
    group: 'session',
    accelerator: 'n',
    bar: 6,
    // No selection needed: an empty Sessions tab still offers it.
    applies: (ctx) => ctx.tab === 'sessions' && connected(ctx),
    form: newSessionForm,
    // `createSession` selects the new session on the Sessions tab; the detail then shows it with the composer focused.
    run: async (ctx, values = {}) => {
      const workspace = str(values['workspace']);
      const model = str(values['model']).trim();
      await ctx.model.createSession({
        agent: str(values['agent']),
        task: str(values['task']),
        ...(workspace === '' ? {} : { workspace }),
        ...(model === '' ? {} : { model }),
      });
      ctx.ui.focusDetail();
    },
  },
];
