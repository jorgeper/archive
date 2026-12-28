import type { SessionListItem } from '@ando/protocol';
import { AgentCell, ageCell, requestsBySession, StateWord, TaskCell, turnsText } from '../../components/session-cells.js';
import { Table, type Column } from '../../components/Table.js';
import { activityFor } from '../../model/activity.js';
import { formatCost } from '../../model/format.js';
import { stateClass } from '../../model/snapshot.js';
import type { SectionProps } from './Overview.js';

/**
 * The sessions under the filter chips (`snapshot.sessions`: `sortSessions(allSessions, sessionFilter)`): state dot,
 * agent, state word, task with its activity, turns, cost, age. A double-click or Enter opens the session on the
 * Sessions tab; right-click or ⋯ opens the session menu. This is the Overview's `data-focus="list"` grid.
 */
export function SessionsTable({ snapshot, model, ui, onMenu, now }: SectionProps) {
  const requests = requestsBySession(snapshot.inbox);
  const columns: Array<Column<SessionListItem>> = [
    { key: 'agent', className: 'cell-name', render: (s) => <AgentCell item={s} /> },
    { key: 'state', className: 'cell-state', render: (s) => <StateWord state={stateClass(s)} /> },
    {
      key: 'task',
      className: 'cell-grow cell-task',
      render: (s) => <TaskCell item={s} activity={activityFor(s, requests.get(s.id) ?? [], snapshot.activity, now)} />,
    },
    { key: 'turns', className: 'cell-num', render: (s) => turnsText(s.turn_count) },
    { key: 'cost', className: 'cell-num', render: (s) => formatCost(s.cost_usd) },
    {
      key: 'age',
      className: 'cell-num',
      render: (s) => {
        const a = ageCell(s, now);
        return <span className={a.className}>{a.text}</span>;
      },
    },
  ];
  return (
    <Table
      label="Sessions"
      columns={columns}
      rows={snapshot.sessions}
      selectedId={snapshot.selected.overview}
      onSelect={(id) => model.select('overview', id)}
      onOpen={(id) => ui.goTo('sessions', id)}
      onMenu={(id, at) => onMenu('session', id, at)}
      rowClass={(s) => `row--${stateClass(s)}`}
      empty="no sessions"
    />
  );
}
