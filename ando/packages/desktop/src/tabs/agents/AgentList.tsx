import { useState } from 'react';
import type { AgentRecord, SessionListItem } from '@ando/protocol';
import { findAction, runAction } from '../../actions/registry.js';
import { Table, type Column } from '../../components/Table.js';
import { age, formatCost } from '../../model/format.js';
import { stateClass } from '../../model/snapshot.js';
import { FilterChips, HeaderLink } from '../overview/Overview.js';
import type { TabProps } from '../types.js';

type AgentFilter = 'all' | 'active';

/** An agent's running and waiting sessions (the Active column, the header's `N active sessions`). */
export type LiveCount = { running: number; waiting: number };

/** Running and waiting session counts by agent id. */
export function liveCounts(sessions: readonly SessionListItem[]): Map<string, LiveCount> {
  const out = new Map<string, LiveCount>();
  for (const s of sessions) {
    const state = stateClass(s);
    if (state !== 'running' && state !== 'waiting') continue;
    const n = out.get(s.agent_id) ?? { running: 0, waiting: 0 };
    out.set(s.agent_id, state === 'running' ? { ...n, running: n.running + 1 } : { ...n, waiting: n.waiting + 1 });
  }
  return out;
}

/** The newest `updated_at` of each agent's sessions. */
function lastRuns(sessions: readonly SessionListItem[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of sessions) {
    const cur = out.get(s.agent_id);
    if (cur === undefined || s.updated_at > cur) out.set(s.agent_id, s.updated_at);
  }
  return out;
}

/** `2 ●` in the running colour and `1 ●` in the waiting colour; a dim `0` when neither. */
function ActiveCell({ n }: { n: LiveCount | undefined }) {
  if (n === undefined || n.running + n.waiting === 0) return <span className="dim">0</span>;
  return (
    <>
      {n.running > 0 && <span className="state-running">{n.running} ●</span>}
      {n.running > 0 && n.waiting > 0 && ' '}
      {n.waiting > 0 && <span className="state-waiting">{n.waiting} ●</span>}
    </>
  );
}

/**
 * Every agent under the filter chips (All / Active: with a running or waiting session) and the text filter (name),
 * with `+ New agent` on the right. Columns: Agent, Runtime · model, Active, Total $ (`costs.by_agent`, every agent's
 * summary), Last run (age of its newest session). A click selects, Enter opens, right-click or ⋯ opens the agent menu.
 * Moving to another agent while the form has unsaved edits asks `Discard unsaved changes?` first (the form is keyed
 * by the agent, so moving discards them).
 */
export function AgentList({ snapshot, model, ui, ctx, onMenu, now }: TabProps & { now: number }) {
  const [filter, setFilter] = useState<AgentFilter>('all');
  const [query, setQuery] = useState('');
  const live = liveCounts(snapshot.allSessions);
  const last = lastRuns(snapshot.allSessions);
  const cost = new Map((snapshot.costs?.by_agent ?? []).map((c) => [c.agent_id, c.usd]));
  const isActive = (a: AgentRecord): boolean => (live.get(a.id)?.running ?? 0) + (live.get(a.id)?.waiting ?? 0) > 0;
  const q = query.trim().toLowerCase();
  /** Runs `go` (which moves the selection to `id`) now, or after a yes when that would discard the form's edits. */
  const leaveTo = (id: string, go: () => void): void => {
    if (id === snapshot.selected.agents || !ui.agentFormDirty()) return go();
    ui.openConfirm('Discard unsaved changes?', async () => go(), true);
  };
  const rows = snapshot.agents.filter((a) => (filter === 'all' || isActive(a)) && (q === '' || a.definition.name.toLowerCase().includes(q)));

  const columns: Array<Column<AgentRecord>> = [
    { key: 'name', title: 'Agent', className: 'cell-name', render: (a) => a.definition.name },
    { key: 'model', title: 'Runtime · model', className: 'cell-grow dim', render: (a) => `${a.definition.runtime} · ${a.definition.model.default}` },
    { key: 'active', title: 'Active', className: 'cell-num', render: (a) => <ActiveCell n={live.get(a.id)} /> },
    {
      key: 'cost',
      title: 'Total $',
      className: 'cell-num',
      render: (a) => {
        const usd = cost.get(a.id);
        return usd === undefined ? <span className="dim">—</span> : formatCost(usd);
      },
    },
    {
      key: 'last',
      title: 'Last run',
      className: 'cell-num',
      render: (a) => {
        const at = last.get(a.id);
        return at === undefined ? <span className="dim">—</span> : age(at, now);
      },
    },
  ];

  return (
    <div className="agent-list">
      <div className="section-head agent-list__head">
        <FilterChips<AgentFilter>
          label="Agent filter"
          value={filter}
          options={[
            { value: 'all', label: `All ${snapshot.agents.length}` },
            { value: 'active', label: `Active ${snapshot.agents.filter(isActive).length}` },
          ]}
          onChange={setFilter}
        />
        <input
          type="search"
          className="session-list__filter"
          aria-label="Filter agents"
          placeholder="⌕ filter…"
          data-focus="filter"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="section-head__right">
          <HeaderLink label="+ New agent" onClick={() => void runAction(findAction('agents.new'), ctx())} />
        </div>
      </div>
      <Table
        label="Agents"
        columns={columns}
        rows={rows}
        selectedId={snapshot.selected.agents}
        onSelect={(id) => leaveTo(id, () => model.select('agents', id))}
        onOpen={(id) => leaveTo(id, () => void runAction(findAction('agents.open'), ctx(id)))}
        onMenu={(id, at) => onMenu('agent', id, at)}
        rowClass={(a) => (isActive(a) ? undefined : 'agent-row--quiet')}
        empty={q === '' && filter === 'all' ? 'no agents' : 'no matching agents'}
      />
    </div>
  );
}
