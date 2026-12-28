import { useState } from 'react';
import type { AgentRecord, SessionListItem } from '@ando/protocol';
import type { UiControls } from '../../../actions/registry.js';
import { ageCell, isLiveState, requestsBySession, StateWord, TaskCell } from '../../../components/session-cells.js';
import { StateDot } from '../../../components/StateDot.js';
import { Table, type Column } from '../../../components/Table.js';
import { activityFor } from '../../../model/activity.js';
import { formatCost } from '../../../model/format.js';
import { type DesktopSnapshot, stateClass } from '../../../model/snapshot.js';
import { sortSessions } from '../../../model/sort.js';

/**
 * This agent's sessions with the Sessions list's columns (State, Task with what it is doing now, Turns, Cost, Age);
 * a double-click or Enter opens one on the Sessions tab.
 */
export function AgentSessions({ agent, sessions, snapshot, ui, now }: { agent: AgentRecord; sessions: SessionListItem[]; snapshot: DesktopSnapshot; ui: UiControls; now: number }) {
  const [selected, setSelected] = useState<string | null>(null);
  const requests = requestsBySession(snapshot.inbox);
  const columns: Array<Column<SessionListItem>> = [
    {
      key: 'state',
      title: 'State',
      className: 'cell-state',
      render: (s) => (
        <>
          <StateDot state={stateClass(s)} live={isLiveState(stateClass(s))} />
          <StateWord state={stateClass(s)} />
        </>
      ),
    },
    { key: 'task', title: 'Task', className: 'cell-grow cell-task', render: (s) => <TaskCell item={s} activity={activityFor(s, requests.get(s.id) ?? [], snapshot.activity, now)} /> },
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
    <Table
      label={`${agent.definition.name} sessions`}
      columns={columns}
      rows={sortSessions(sessions, 'all')}
      focus={null}
      selectedId={selected}
      onSelect={setSelected}
      onOpen={(id) => ui.goTo('sessions', id)}
      rowClass={(s) => `row--${stateClass(s)}`}
      empty="no sessions yet"
    />
  );
}
