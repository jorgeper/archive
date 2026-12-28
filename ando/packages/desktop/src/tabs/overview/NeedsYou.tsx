import { useState } from 'react';
import type { AuthPrompt, InputRequest, PermissionPrompt, QuestionPrompt } from '@ando/protocol';
import { findAction, runAction } from '../../actions/registry.js';
import { StateDot } from '../../components/StateDot.js';
import { Table, type Column } from '../../components/Table.js';
import { toolSummary } from '../../model/event-line.js';
import { age } from '../../model/format.js';
import type { SectionProps } from './Overview.js';

/** Oldest first. */
export const byAge = (a: InputRequest, b: InputRequest): number => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);

/** What `r` asks: the tool with its command dim after it, the first question, or the auth message. */
function asked(r: InputRequest) {
  if (r.kind === 'permission') {
    const p = r.prompt as PermissionPrompt;
    const summary = toolSummary(p.input);
    return (
      <>
        {p.tool_name}
        {summary !== '' && <span className="dim"> {summary}</span>}
      </>
    );
  }
  if (r.kind === 'question') return (r.prompt as QuestionPrompt).questions[0]?.question ?? 'question';
  return (r.prompt as AuthPrompt).message;
}

/**
 * One row per pending request (`requests`, oldest first): agent with the waiting dot glowing, kind, what is asked with
 * the session task dim after it, age, and the only inline buttons on any row: `Allow` / `Deny` for a permission,
 * `Answer` for a question. Allow and Deny answer from here; Answer goes to the session on the Sessions tab and asks
 * for its pending card (`ui.focusCard`; the Sessions tab marks the card `data-focus="card"`, Task 10). A button is
 * disabled while its answer is in flight, so a double-click answers once. Double-click opens the request in the Inbox.
 */
export function NeedsYou({ snapshot, model, ui, ctx, onMenu, now, requests }: SectionProps & { requests: InputRequest[] }) {
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(new Set());
  const session = (id: string) => snapshot.allSessions.find((s) => s.id === id);

  const answer = (actionId: string, r: InputRequest): void => {
    setInFlight((s) => new Set(s).add(r.id));
    void runAction(findAction(actionId), ctx(r.id)).finally(() =>
      setInFlight((s) => {
        const next = new Set(s);
        next.delete(r.id);
        return next;
      }),
    );
  };
  const button = (label: string, actionId: string, className: string, r: InputRequest) => (
    <button
      type="button"
      className={`btn btn--sm ${className}`}
      disabled={inFlight.has(r.id)}
      onClick={(e) => {
        e.stopPropagation();
        answer(actionId, r);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {label}
    </button>
  );

  const columns: Array<Column<InputRequest>> = [
    {
      key: 'agent',
      className: 'cell-name',
      render: (r) => (
        <>
          <StateDot state="waiting" live />
          {session(r.session_id)?.agent_name ?? '?'}
        </>
      ),
    },
    { key: 'kind', className: 'cell-state', render: (r) => r.kind },
    {
      key: 'asked',
      className: 'cell-grow',
      render: (r) => {
        const task = session(r.session_id)?.task_objective;
        return (
          <>
            {asked(r)}
            {task !== undefined && <span className="dim"> · {task}</span>}
          </>
        );
      },
    },
    { key: 'age', className: 'cell-num', render: (r) => age(r.created_at, now) },
    {
      key: 'actions',
      className: 'cell-actions',
      render: (r) =>
        r.kind === 'permission' ? (
          <>
            {button('Allow', 'inbox.allow', 'btn--primary', r)}
            {button('Deny', 'inbox.deny', 'danger', r)}
          </>
        ) : r.kind === 'question' ? (
          button('Answer', 'inbox.answer', 'btn--primary', r)
        ) : null,
    },
  ];

  return (
    <Table
      label="Needs you"
      columns={columns}
      rows={requests}
      focus={null}
      selectedId={snapshot.selected.overview}
      onSelect={(id) => model.select('overview', id)}
      onOpen={(id) => ui.goTo('inbox', id)}
      onMenu={(id, at) => onMenu('inbox', id, at)}
      rowClass={() => 'row--waiting'}
      empty="nothing needs you"
    />
  );
}
