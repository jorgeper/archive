import { useState } from 'react';
import { enabledOf, findAction, runAction, type ActionContext } from '../../actions/registry.js';
import { cls } from '../../components/cls.js';
import type { Point } from '../../components/Table.js';
import { formatCost, shortId } from '../../model/format.js';
import type { TabProps } from '../types.js';
import { AgentForm } from './AgentForm.js';
import { liveCounts } from './AgentList.js';
import { AgentCost } from './subtabs/AgentCost.js';
import { AgentMemory, useMemoryView } from './subtabs/AgentMemory.js';
import { AgentSessions } from './subtabs/AgentSessions.js';
import { AgentYaml } from './subtabs/AgentYaml.js';

type SubTab = 'sessions' | 'memory' | 'cost' | 'yaml';

const below = (el: Element): Point => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.bottom };
};

/** A header button running a registry action; disabled with the action's reason when it cannot run. */
function ActionButton({ id, ctx, label, primary = false }: { id: string; ctx: ActionContext; label: string; primary?: boolean }) {
  const action = findAction(id);
  const enabled = enabledOf(action, ctx);
  return (
    <button
      type="button"
      className={cls('btn btn--sm', primary && 'btn--primary')}
      disabled={enabled !== true}
      title={enabled === true ? undefined : enabled}
      onClick={() => void runAction(action, ctx)}
    >
      {label}
    </button>
  );
}

/**
 * The selected agent (spec §4.3): the header (name, dim `id · N active sessions · $total`, `New session`,
 * `Open YAML in editor`, `Clone`, `⋯`), the form, then the 26px sub-tab strip (Sessions · n, Memory · n, Cost,
 * YAML) and the chosen sub-tab.
 */
export function AgentDetail(props: TabProps & { now: number }) {
  const { snapshot, ctx, onMenu, now } = props;
  const [sub, setSub] = useState<SubTab>('sessions');
  const agent = snapshot.agents.find((a) => a.id === snapshot.selected.agents);
  const memoryView = useMemoryView(agent?.id ?? '', () => setSub('memory'));
  if (agent === undefined) return <div className="empty">no agent selected</div>;

  const c = ctx(agent.id);
  const live = liveCounts(snapshot.allSessions).get(agent.id);
  const active = (live?.running ?? 0) + (live?.waiting ?? 0);
  const usd = snapshot.costs?.by_agent.find((x) => x.agent_id === agent.id)?.usd;
  const sessions = snapshot.allSessions.filter((s) => s.agent_id === agent.id);
  const memory = snapshot.memory?.agentId === agent.id ? snapshot.memory.entries : null;
  const tabs: Array<[SubTab, string]> = [
    ['sessions', `Sessions · ${sessions.length}`],
    ['memory', `Memory · ${memory?.length ?? 0}`],
    ['cost', 'Cost'],
    ['yaml', 'YAML'],
  ];

  return (
    <div className="agent-detail">
      <div className="agent-head">
        <h2 className="agent-head__name">{agent.definition.name}</h2>
        <span className="agent-head__meta dim" title={agent.id}>
          {shortId(agent.id)} · {active} active {active === 1 ? 'session' : 'sessions'}
          {usd !== undefined && ` · ${formatCost(usd)} total`}
        </span>
        <span className="agent-head__actions">
          <ActionButton id="agents.newSession" ctx={c} label="New session" primary />
          <ActionButton id="agents.editYaml" ctx={c} label="Open YAML in editor" />
          <ActionButton id="agents.clone" ctx={c} label="Clone" />
          <button type="button" className="btn btn--sm" aria-label="Agent actions" onClick={(e) => onMenu('agent', agent.id, below(e.currentTarget))}>
            ⋯
          </button>
        </span>
      </div>
      <AgentForm key={agent.id} agent={agent} snapshot={snapshot} model={props.model} ui={props.ui} platform={props.platform} />
      <div className="agent-subtabs" role="tablist" aria-label="Agent details">
        {tabs.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={sub === key} className={cls('agent-subtab', sub === key && 'is-on')} onClick={() => setSub(key)}>
            {label}
          </button>
        ))}
      </div>
      <div className="agent-subpanel" role="tabpanel" aria-label={tabs.find(([k]) => k === sub)?.[1]}>
        {sub === 'sessions' && <AgentSessions agent={agent} sessions={sessions} snapshot={snapshot} ui={props.ui} now={now} />}
        {sub === 'memory' && <AgentMemory agent={agent} entries={memory} view={memoryView} model={props.model} ctx={ctx} now={now} />}
        {sub === 'cost' && <AgentCost agent={agent} snapshot={snapshot} model={props.model} />}
        {sub === 'yaml' && <AgentYaml agent={agent} ctx={ctx} />}
      </div>
    </div>
  );
}
