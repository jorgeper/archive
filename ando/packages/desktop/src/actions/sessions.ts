import { type AgentRecord, type Harness, type SessionAction, type SessionListItem, TRANSITIONS } from '@ando/protocol';
import type { FormSpec, FormValues } from '../forms/spec.js';
import { EFFORTS, MODELS_BY_RUNTIME } from '../model/models.js';
import { agentOf, connected, harnessField, invalid, isAbsolutePath, isLive, sessionOf, str } from './common.js';
import type { Action, ActionContext } from './registry.js';

const hasSession = (ctx: ActionContext): boolean => sessionOf(ctx) !== undefined;

/** Whether the state machine allows `action` from the session's execution state. */
const allows = (ctx: ActionContext, action: SessionAction): boolean => {
  const s = sessionOf(ctx);
  return s !== undefined && TRANSITIONS[s.execution_state][action] !== undefined;
};

/** Runs `f` on the session `ctx` is about (a no-op when it vanished). */
const onSession =
  (f: (ctx: ActionContext, s: SessionListItem) => Promise<void> | void) =>
  async (ctx: ActionContext): Promise<void> => {
    const s = sessionOf(ctx);
    if (s !== undefined) await f(ctx, s);
  };

/**
 * The new-session form: the agent starts on `agent` (the Agents tab's), else the session's agent, else the first;
 * harness from the supervisor's list with its default picked; workspace and model show the chosen agent's defaults.
 */
export function newSessionForm(ctx: ActionContext, agent?: AgentRecord): FormSpec {
  const agents = ctx.snapshot.agents;
  const initial = agent ?? agents.find((a) => a.id === sessionOf(ctx)?.agent_id) ?? agents[0];
  const chosen = (v: FormValues): AgentRecord | undefined => agents.find((a) => a.definition.name === v['agent']) ?? initial;
  return {
    title: 'New session',
    submit: 'Start session',
    fields: [
      {
        kind: 'select',
        key: 'agent',
        label: 'Agent',
        options: agents.map((a) => ({ value: a.definition.name, label: a.definition.name })),
        ...(initial === undefined ? {} : { initial: initial.definition.name }),
      },
      { kind: 'text', key: 'task', label: 'Task', multiline: true, required: true, placeholder: 'What should the agent do?' },
      harnessField(ctx),
      {
        kind: 'path',
        key: 'workspace',
        label: 'Workspace',
        pick: 'folder',
        placeholder: (v) => chosen(v)?.definition.workspace.default ?? 'a folder (the agent has no default)',
        hint: "Empty uses the agent's default.",
      },
      {
        kind: 'select',
        key: 'model',
        label: 'Model',
        allowCustom: true,
        initial: '',
        options: (v) => {
          const def = chosen(v)?.definition;
          const models = MODELS_BY_RUNTIME[def?.runtime ?? ''] ?? [];
          return [{ value: '', label: `agent default${def === undefined ? '' : ` (${def.model.default})`}` }, ...models.map((m) => ({ value: m, label: m }))];
        },
      },
      {
        kind: 'select',
        key: 'effort',
        label: 'Effort',
        initial: '',
        options: (v) => {
          const effort = chosen(v)?.definition.model.effort;
          return [{ value: '', label: `agent default${effort === undefined ? '' : ` (${effort})`}` }, ...EFFORTS.map((e) => ({ value: e, label: e }))];
        },
      },
    ],
  };
}

/** `sessions.new`'s submit: `createSession` selects the new session on the Sessions tab; the composer takes the keyboard. */
export async function startSession(ctx: ActionContext, values: FormValues = {}): Promise<void> {
  const workspace = str(values['workspace']).trim();
  if (workspace !== '' && !isAbsolutePath(workspace)) throw invalid(`workspace must be an absolute path, got ${workspace}`);
  const harness = str(values['harness']);
  const model = str(values['model']).trim();
  const effort = str(values['effort']);
  await ctx.model.createSession({
    agent: str(values['agent']),
    task: str(values['task']).trim(),
    ...(harness === '' ? {} : { harness: harness as Harness }),
    ...(workspace === '' ? {} : { workspace }),
    ...(model === '' ? {} : { model }),
    ...(effort === '' ? {} : { effort }),
  });
  ctx.ui.focusComposer();
}

/** On the Sessions tab, opening is selecting plus the detail; elsewhere it goes there first. */
const openSession = (ctx: ActionContext, s: SessionListItem): void => ctx.ui.goTo('sessions', s.id);

export const SESSION_ACTIONS: readonly Action[] = [
  {
    id: 'sessions.answer',
    label: 'Answer pending input',
    group: 'session',
    key: 'a',
    strip: 0,
    section: 1,
    applies: (ctx) => (sessionOf(ctx)?.pending_inputs ?? 0) > 0,
    run: onSession((ctx, s) => {
      openSession(ctx, s);
      ctx.ui.focusCard();
    }),
  },
  { id: 'sessions.open', label: 'Open', group: 'session', key: 'Enter', strip: 1, section: 1, applies: hasSession, run: onSession(openSession) },
  {
    id: 'sessions.send',
    label: 'Send a message',
    group: 'session',
    key: 's',
    strip: 2,
    section: 1,
    applies: hasSession,
    run: onSession((ctx, s) => {
      openSession(ctx, s);
      ctx.ui.focusComposer();
    }),
  },
  {
    id: 'sessions.interrupt',
    label: 'Interrupt turn',
    group: 'session',
    key: 'i',
    strip: 3,
    section: 1,
    applies: hasSession,
    enabled: (ctx) => (allows(ctx, 'interrupt') ? true : 'no turn is running'),
    run: onSession((ctx, s) => ctx.model.interrupt(s.id)),
  },
  {
    id: 'sessions.stop',
    label: 'Stop session',
    group: 'session',
    key: 'x',
    danger: true,
    strip: 4,
    section: 1,
    applies: hasSession,
    // Only `created` and `stopped` cannot stop.
    enabled: (ctx) => (allows(ctx, 'stop') ? true : sessionOf(ctx)?.execution_state === 'created' ? 'session has not started' : 'session already stopped'),
    confirm: (ctx) => `Stop ${sessionOf(ctx)?.agent_name ?? 'the agent'}'s session?`,
    run: onSession((ctx, s) => ctx.model.stopSession(s.id)),
  },
  {
    id: 'sessions.resume',
    label: 'Resume',
    group: 'session',
    key: 'r',
    section: 1,
    applies: hasSession,
    enabled: (ctx) => (allows(ctx, 'resume') ? true : 'session is not stopped'),
    run: onSession((ctx, s) => ctx.model.resume(s.id)),
  },
  {
    id: 'sessions.complete',
    label: 'Complete task',
    group: 'session',
    key: 'c',
    section: 1,
    applies: hasSession,
    enabled: (ctx) => (sessionOf(ctx)?.task_status === 'completed' ? 'task already completed' : true),
    run: onSession((ctx, s) => ctx.model.complete(s.id)),
  },
  {
    id: 'sessions.reopen',
    label: 'Reopen task',
    group: 'session',
    key: 'p',
    section: 1,
    applies: hasSession,
    enabled: (ctx) => (sessionOf(ctx)?.task_status === 'completed' ? true : 'task is open'),
    run: onSession((ctx, s) => ctx.model.reopen(s.id)),
  },
  {
    id: 'sessions.goToAgent',
    label: (ctx) => `Go to agent · ${sessionOf(ctx)?.agent_name ?? ''}`,
    group: 'session',
    key: 'g',
    section: 2,
    applies: hasSession,
    run: onSession((ctx, s) => ctx.ui.goTo('agents', s.agent_id)),
  },
  {
    id: 'sessions.copyId',
    label: 'Copy session id',
    group: 'session',
    key: 'y',
    section: 2,
    applies: hasSession,
    run: onSession(async (ctx, s) => {
      await ctx.ui.native.copyText(s.id);
      ctx.ui.toast('ok', `copied ${s.id}`);
    }),
  },
  {
    id: 'sessions.info',
    label: 'Show info',
    group: 'session',
    key: 'Mod+I',
    section: 2,
    applies: hasSession,
    run: onSession((ctx, s) => {
      if (ctx.tab !== 'sessions') openSession(ctx, s);
      ctx.ui.toggleInspector();
    }),
  },
  {
    id: 'sessions.delete',
    label: 'Delete session…',
    group: 'session',
    key: 'Mod+Backspace',
    danger: true,
    section: 3,
    applies: hasSession,
    enabled: (ctx) => {
      const s = sessionOf(ctx);
      return s !== undefined && isLive(s) ? 'stop the session first' : true;
    },
    confirm: (ctx) => {
      const s = sessionOf(ctx);
      return s === undefined ? 'Delete the session?' : `Delete ${s.agent_name}'s session ${s.id}? Its log and turns are removed.`;
    },
    run: onSession((ctx, s) => ctx.model.deleteSession(s.id)),
  },
  {
    id: 'sessions.new',
    label: 'New session',
    group: 'session',
    key: 'Mod+N',
    // No selection needed: an empty list still offers it (the Overview's and the Sessions tab's `+ New session`).
    applies: (ctx) => connected(ctx) && (ctx.tab === 'overview' || ctx.tab === 'sessions'),
    form: (ctx) => newSessionForm(ctx, ctx.tab === 'overview' ? agentOf(ctx) : undefined),
    run: startSession,
  },
];
