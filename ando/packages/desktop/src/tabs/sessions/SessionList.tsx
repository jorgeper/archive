import { useState } from 'react';
import type { SessionListItem } from '@ando/protocol';
import { findAction, runAction } from '../../actions/registry.js';
import { AgentCell, ageCell, requestsBySession, sessionCounts, StateWord, TaskCell } from '../../components/session-cells.js';
import { Table, type Column } from '../../components/Table.js';
import { activityFor } from '../../model/activity.js';
import { formatCost } from '../../model/format.js';
import { stateClass } from '../../model/snapshot.js';
import { FilterChips, HeaderLink } from '../overview/Overview.js';
import type { TabProps } from '../types.js';

const ALL = 'all';

/** Whether `s` matches the text filter: agent, task or id, ignoring case. */
const matches = (s: SessionListItem, q: string): boolean => q === '' || [s.agent_name, s.task_objective, s.id].some((f) => f.toLowerCase().includes(q));

/**
 * Every session under the filter chips (Active / Done / All, the model's `sessionFilter`), narrowed by the agent
 * select (`all ▾`) and the text filter (`⌕ filter…`, `/` focuses it), with `+ New session` on the right. The columns
 * `session list` prints: Agent, State, Task (with what it is doing now), Turns, Cost, Age (a live timer while
 * running). A click selects (`model.select('sessions', id)`), Enter opens, right-click or ⋯ opens the session menu.
 */
export function SessionList({ snapshot, model, ctx, onMenu, now }: TabProps & { now: number }) {
  const [agent, setAgent] = useState(ALL);
  const [query, setQuery] = useState('');
  const names = [...new Set([...snapshot.agents.map((a) => a.definition.name), ...snapshot.allSessions.map((s) => s.agent_name)])].sort();
  const q = query.trim().toLowerCase();
  const rows = snapshot.sessions.filter((s) => (agent === ALL || s.agent_name === agent) && matches(s, q));
  const requests = requestsBySession(snapshot.inbox);
  const counts = sessionCounts(snapshot.allSessions);

  const columns: Array<Column<SessionListItem>> = [
    { key: 'agent', title: 'Agent', className: 'cell-name', render: (s) => <AgentCell item={s} /> },
    { key: 'state', title: 'State', className: 'cell-state', render: (s) => <StateWord state={stateClass(s)} /> },
    {
      key: 'task',
      title: 'Task',
      className: 'cell-grow cell-task',
      render: (s) => <TaskCell item={s} activity={activityFor(s, requests.get(s.id) ?? [], snapshot.activity, now)} />,
    },
    { key: 'turns', title: 'Turns', className: 'cell-num', render: (s) => String(s.turn_count) },
    { key: 'cost', title: 'Cost', className: 'cell-num', render: (s) => formatCost(s.cost_usd) },
    {
      key: 'age',
      title: 'Age',
      className: 'cell-num',
      render: (s) => {
        const a = ageCell(s, now);
        return <span className={a.className}>{a.text}</span>;
      },
    },
  ];

  return (
    <div className="session-list">
      <div className="section-head session-list__head">
        <FilterChips
          label="Session filter"
          value={snapshot.sessionFilter}
          options={[
            { value: 'active', label: `Active ${counts.active}` },
            { value: 'done', label: `Done ${counts.done}` },
            { value: 'all', label: 'All' },
          ]}
          onChange={(f) => model.setSessionFilter(f)}
        />
        <label className="session-list__agent">
          agent:
          <select className="session-list__select" aria-label="Agent filter" value={agent} onChange={(e) => setAgent(e.target.value)}>
            {[ALL, ...names].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <input
          type="search"
          className="session-list__filter"
          aria-label="Filter sessions"
          placeholder="⌕ filter…"
          data-focus="filter"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="section-head__right">
          <HeaderLink label="+ New session" onClick={() => void runAction(findAction('sessions.new'), ctx())} />
        </div>
      </div>
      <Table
        label="Sessions"
        columns={columns}
        rows={rows}
        selectedId={snapshot.selected.sessions}
        onSelect={(id) => model.select('sessions', id)}
        onOpen={(id) => void runAction(findAction('sessions.open'), ctx(id))}
        onMenu={(id, at) => onMenu('session', id, at)}
        rowClass={(s) => `row--${stateClass(s)}`}
        empty={q === '' && agent === ALL ? 'no sessions' : 'no matching sessions'}
      />
    </div>
  );
}
