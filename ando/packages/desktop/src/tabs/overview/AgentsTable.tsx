import type { AgentRecord } from '@ando/protocol';
import { Table, type Column } from '../../components/Table.js';
import { abbreviateHome, formatCost } from '../../model/format.js';
import { stateClass } from '../../model/snapshot.js';
import type { SectionProps } from './Overview.js';

/** Workspace (`~`-abbreviated), skills and MCP servers, each part only when there is one. */
function setup(a: AgentRecord): string {
  const d = a.definition;
  const ws = d.workspace.default;
  return [ws === undefined || ws === '' ? '' : abbreviateHome(ws), d.skills.join(', '), d.mcp_servers.join(', ')].filter((p) => p !== '').join(' · ');
}

/**
 * Agent (plain text), runtime, model with its setup dim after it, active sessions (running or waiting; the waiting
 * part in the waiting colour) and total cost from `costs.by_agent` (`—` without one). A double-click or Enter opens the
 * agent on the Agents tab; right-click or ⋯ opens the agent menu.
 */
export function AgentsTable({ snapshot, model, ui, onMenu }: SectionProps) {
  const live = new Map<string, { active: number; waiting: number }>();
  for (const s of snapshot.allSessions) {
    const state = stateClass(s);
    if (state !== 'running' && state !== 'waiting') continue;
    const n = live.get(s.agent_id) ?? { active: 0, waiting: 0 };
    live.set(s.agent_id, { active: n.active + 1, waiting: n.waiting + (state === 'waiting' ? 1 : 0) });
  }
  const cost = new Map((snapshot.costs?.by_agent ?? []).map((c) => [c.agent_id, c.usd]));

  const columns: Array<Column<AgentRecord>> = [
    { key: 'name', className: 'cell-name', render: (a) => a.definition.name },
    { key: 'runtime', className: 'cell-state', render: (a) => a.definition.runtime },
    {
      key: 'model',
      className: 'cell-grow',
      render: (a) => {
        const rest = setup(a);
        return (
          <>
            {a.definition.model.default}
            {rest !== '' && <span className="dim"> · {rest}</span>}
          </>
        );
      },
    },
    {
      key: 'active',
      className: 'cell-num',
      render: (a) => {
        const n = live.get(a.id) ?? { active: 0, waiting: 0 };
        return (
          <>
            {n.active} active
            {n.waiting > 0 && <span className="state-waiting"> · {n.waiting} waiting</span>}
          </>
        );
      },
    },
    {
      key: 'cost',
      className: 'cell-num',
      render: (a) => {
        const usd = cost.get(a.id);
        return usd === undefined ? <span className="dim">—</span> : formatCost(usd);
      },
    },
  ];
  return (
    <Table
      label="Agents"
      columns={columns}
      rows={snapshot.agents}
      focus={null}
      selectedId={snapshot.selected.overview}
      onSelect={(id) => model.select('overview', id)}
      onOpen={(id) => ui.goTo('agents', id)}
      onMenu={(id, at) => onMenu('agent', id, at)}
      empty="no agents"
    />
  );
}
