import type { AgentRecord, Harness } from '@ando/protocol';
import type { FormSpec, FormValues } from '../forms/spec.js';
import { editYaml } from '../tabs/agents/editor.js';
import { baseOf, CREATE_ONLY, definitionFromLauncher, launcherSpec } from '../tabs/agents/launcher.js';
import { agentOf, connected, describeError, invalid, isAbsolutePath, isLive, str } from './common.js';
import { memoryReadForm, memorySearchForm, memoryWriteForm, readEntry, searchEntries, writeEntry } from './memory.js';
import type { Action, ActionContext } from './registry.js';
import { newSessionForm, startSession } from './sessions.js';

const hasAgent = (ctx: ActionContext): boolean => agentOf(ctx) !== undefined;
/** The Agents tab's selected agent while its form has unsaved changes. */
const dirty = (ctx: ActionContext): boolean => ctx.tab === 'agents' && hasAgent(ctx) && ctx.ui.agentFormDirty();

/** Runs `f` with the agent `ctx` is about (a no-op when it vanished). */
const withAgent =
  (f: (ctx: ActionContext, agent: AgentRecord, values?: FormValues) => Promise<void> | void) =>
  async (ctx: ActionContext, values?: FormValues): Promise<void> => {
    const agent = agentOf(ctx);
    if (agent !== undefined) await f(ctx, agent, values);
  };

/** A form built for the agent `ctx` is about; only opened while there is one (`applies`). */
const formFor =
  (f: (ctx: ActionContext, agent: AgentRecord) => FormSpec) =>
  (ctx: ActionContext): FormSpec => {
    const agent = agentOf(ctx);
    if (agent === undefined) throw new Error('no agent selected');
    return f(ctx, agent);
  };

/**
 * After `agent.create` succeeded and the session did not: the sheet becomes the New session form for the created
 * agent (task, workspace and harness kept) with the failure under its buttons, so a retry starts only the session
 * (re-submitting the launcher would fail with "exists").
 */
function retrySession(ctx: ActionContext, created: AgentRecord, values: FormValues, err: unknown): void {
  const fresh = ctx.model.getSnapshot();
  const name = created.definition.name;
  // The lists reloaded after agent.create; a stale snapshot still gets the agent as an option.
  const agents = fresh.agents.some((a) => a.definition.name === name) ? fresh.agents : [...fresh.agents, created];
  const next: ActionContext = { ...ctx, tab: fresh.tab, snapshot: { ...fresh, agents }, selected: fresh.selected[fresh.tab] };
  ctx.ui.openForm(newSessionForm(next, agents.find((a) => a.definition.name === name)), (v) => startSession(next, v), {
    initial: { agent: name, task: str(values['task']).trim(), workspace: str(values['workspace']).trim(), ...(str(values['harness']) === '' ? {} : { harness: values['harness'] }) },
    error: `agent ${name} created; its session did not start: ${describeError(err)}`,
  });
}

/**
 * The launcher's submit: `agent.create` (blank, or a copy of `start_from`'s agent), then (unless `Create only`) the
 * first session in the chosen workspace, and the Sessions tab with its composer. A start needs a workspace; that is
 * refused before anything is created. A session that fails after the agent was created hands over to
 * `retrySession`.
 */
async function createAgent(ctx: ActionContext, values: FormValues = {}): Promise<void> {
  const start = values['__button'] !== CREATE_ONLY;
  const workspace = str(values['workspace']).trim();
  if (workspace !== '' && !isAbsolutePath(workspace)) throw invalid(`workspace must be an absolute path, got ${workspace}`);
  if (start && workspace === '') throw invalid('a workspace is needed to start a session (or choose Create only)');
  const definition = definitionFromLauncher(values, baseOf(ctx.snapshot.agents.map((a) => a.definition), values['start_from']));
  const rec = await ctx.model.request<AgentRecord | undefined>('agent.create', { definition });
  if (rec?.id !== undefined) ctx.model.select('agents', rec.id);
  if (!start) return ctx.ui.toast('ok', `created agent ${definition.name}`);
  const harness = str(values['harness']);
  let session;
  try {
    session = await ctx.model.createSession({ agent: definition.name, task: str(values['task']).trim(), workspace, ...(harness === '' ? {} : { harness: harness as Harness }) });
  } catch (err) {
    const created: AgentRecord = rec?.definition === undefined ? { id: rec?.id ?? '', version: 1, created_at: '', updated_at: '', definition } : rec;
    return retrySession(ctx, created, values, err);
  }
  ctx.ui.toast('ok', `created agent ${definition.name} and started its session`);
  ctx.ui.goTo('sessions', session.id);
  ctx.ui.focusComposer();
}

export const AGENT_ACTIONS: readonly Action[] = [
  { id: 'agents.open', label: 'Open', group: 'agent', key: 'Enter', section: 1, applies: hasAgent, run: withAgent((ctx, a) => ctx.ui.goTo('agents', a.id)) },
  {
    id: 'agents.newSession',
    label: 'New session with this agent',
    group: 'agent',
    key: 'n',
    strip: 0,
    section: 1,
    applies: hasAgent,
    form: formFor((ctx, agent) => newSessionForm(ctx, agent)),
    run: startSession,
  },
  {
    id: 'agents.new',
    label: 'New agent',
    group: 'agent',
    key: 'Mod+Shift+N',
    strip: 1,
    // No selection needed: the Agents tab's and the Overview's `+ New agent`.
    applies: (ctx) => connected(ctx) && (ctx.tab === 'agents' || ctx.tab === 'overview'),
    form: launcherSpec,
    run: createAgent,
  },
  { id: 'agents.save', label: 'Save', group: 'agent', key: 'Mod+S', applies: dirty, run: (ctx) => ctx.ui.saveAgentForm() },
  { id: 'agents.revert', label: 'Revert', group: 'agent', applies: dirty, run: async (ctx) => ctx.ui.revertAgentForm() },
  { id: 'agents.editYaml', label: 'Open YAML in editor', group: 'agent', key: 'e', section: 2, applies: hasAgent, run: withAgent(editYaml) },
  {
    id: 'agents.clone',
    label: 'Clone',
    group: 'agent',
    key: 'C',
    section: 2,
    applies: hasAgent,
    form: formFor((_ctx, agent) => ({
      title: `Clone ${agent.definition.name}`,
      submit: 'Clone',
      fields: [{ kind: 'text', key: 'name', label: 'Name', required: true, placeholder: `${agent.definition.name}-copy` }],
    })),
    run: withAgent(async (ctx, agent, values = {}) => {
      const name = str(values['name']).trim();
      if (name === '') throw invalid('name is required');
      await ctx.model.request('agent.clone', { ref: agent.definition.name, new_name: name });
      ctx.ui.toast('ok', `cloned ${agent.definition.name} as ${name}`);
    }),
  },
  {
    id: 'agents.delete',
    label: 'Delete agent…',
    group: 'agent',
    key: 'Mod+Backspace',
    danger: true,
    section: 4,
    applies: hasAgent,
    enabled: (ctx) => {
      const agent = agentOf(ctx);
      return agent !== undefined && ctx.snapshot.sessions.some((s) => s.agent_id === agent.id && isLive(s)) ? 'stop its running sessions first' : true;
    },
    confirm: (ctx) => `Delete agent ${agentOf(ctx)?.definition.name ?? ''}?`,
    run: withAgent((ctx, agent) => ctx.model.deleteAgent(agent.definition.name)),
  },
  {
    id: 'agents.memoryRead',
    label: 'Read memory key',
    group: 'agent',
    section: 3,
    applies: hasAgent,
    form: formFor(memoryReadForm),
    run: withAgent((ctx, agent, values = {}) => readEntry(ctx, agent.id, str(values['key']).trim())),
  },
  {
    id: 'agents.memoryWrite',
    label: 'Write memory',
    group: 'agent',
    section: 3,
    applies: hasAgent,
    form: formFor((ctx, agent) => memoryWriteForm(ctx, agent, { file: true })),
    run: withAgent((ctx, agent, values) => writeEntry(ctx, agent.id, values)),
  },
  {
    id: 'agents.memorySearch',
    label: 'Search memory',
    group: 'agent',
    section: 3,
    applies: hasAgent,
    form: formFor((_ctx, agent) => memorySearchForm(agent)),
    run: withAgent((ctx, agent, values) => searchEntries(ctx, agent.id, values)),
  },
];

