import type { AuthPrompt, InputRequest, PermissionPrompt, QuestionPrompt } from '@ando/protocol';
import { SplitPane } from '../../components/SplitPane.js';
import { StateDot } from '../../components/StateDot.js';
import { Table, type Column } from '../../components/Table.js';
import { useSessionsClock } from '../../hooks/useNow.js';
import { toolSummary } from '../../model/event-line.js';
import { age } from '../../model/format.js';
import { PermissionCard } from '../sessions/PermissionCard.js';
import { QuestionCard } from '../sessions/QuestionCard.js';
import { byAge } from '../overview/NeedsYou.js';
import { ActionButton, DetailHead } from '../small-shared.js';
import type { TabProps } from '../types.js';

/** One line of what `r` asks. */
function summary(r: InputRequest): string {
  if (r.kind === 'permission') {
    const p = r.prompt as PermissionPrompt;
    const s = toolSummary(p.input);
    return s === '' ? p.tool_name : `${p.tool_name} ${s}`;
  }
  if (r.kind === 'question') return (r.prompt as QuestionPrompt).questions[0]?.question ?? 'question';
  return (r.prompt as AuthPrompt).message;
}

/** The full prompt: a permission's tool input, the questions with their options, or the auth message. */
function fullPrompt(r: InputRequest): string {
  if (r.kind === 'permission') return JSON.stringify((r.prompt as PermissionPrompt).input, null, 2);
  if (r.kind === 'question') {
    return (r.prompt as QuestionPrompt).questions
      .map((q) => [q.header === '' ? q.question : `${q.header}: ${q.question}`, ...q.options.map((o) => `  - ${o.label}${o.description === '' ? '' : ` (${o.description})`}`)].join('\n'))
      .join('\n\n');
  }
  return (r.prompt as AuthPrompt).message;
}

/**
 * The Inbox (spec §4.4): every pending request, oldest first (agent, kind, what is asked, age; waiting rows), and the
 * selected one in full: its prompt in a `<pre>`, the same card as the session view, and `Open session`. Answering
 * moves the selection to the next request (the model keeps the selection valid).
 */
export function InboxTab(props: TabProps) {
  const { snapshot, model, ctx, onMenu } = props;
  const now = useSessionsClock(snapshot);
  const requests = [...snapshot.inbox].sort(byAge);
  const session = (id: string) => snapshot.allSessions.find((s) => s.id === id);
  const selected = requests.find((r) => r.id === snapshot.selected.inbox);

  const columns: Array<Column<InputRequest>> = [
    {
      key: 'agent',
      title: 'Agent',
      className: 'cell-name',
      render: (r) => (
        <>
          <StateDot state="waiting" live />
          {session(r.session_id)?.agent_name ?? '?'}
        </>
      ),
    },
    { key: 'kind', title: 'Kind', className: 'cell-state', render: (r) => r.kind },
    { key: 'asked', title: 'Asked', className: 'cell-grow', render: (r) => summary(r) },
    { key: 'age', title: 'Age', className: 'cell-num', render: (r) => age(r.created_at, now) },
  ];

  const list = (
    <div className="small-list" key="list">
      <div className="section-head">
        <h2 className="section-head__title">Inbox · {requests.length}</h2>
      </div>
      <Table
        label="Inbox"
        columns={columns}
        rows={requests}
        selectedId={snapshot.selected.inbox}
        onSelect={(id) => model.select('inbox', id)}
        onOpen={(id) => void props.ui.goTo('inbox', id)}
        onMenu={(id, at) => onMenu('inbox', id, at)}
        rowClass={() => 'row--waiting'}
        empty="nothing needs you"
      />
    </div>
  );

  let detail;
  if (selected === undefined) detail = <div className="empty">no request selected</div>;
  else {
    const s = session(selected.session_id);
    const respond = (r: InputRequest, response: Parameters<typeof model.respond>[1]): Promise<boolean> => model.respond(r, response);
    const card = { request: selected, now, readOnly: false, first: true, onRespond: respond };
    detail = (
      <div className="small-detail">
        <DetailHead name={s?.agent_name ?? 'session'} meta={`${selected.kind} · ${age(selected.created_at, now)} ago${s === undefined ? '' : ` · ${s.task_objective}`}`}>
          <ActionButton id="inbox.openSession" ctx={ctx(selected.id)} />
        </DetailHead>
        <pre className="small-pre mono" aria-label="Full prompt">
          {fullPrompt(selected)}
        </pre>
        {selected.kind === 'permission' && <PermissionCard key={selected.id} {...card} />}
        {selected.kind === 'question' && <QuestionCard key={selected.id} {...card} />}
      </div>
    );
  }

  return (
    <SplitPane id="inbox" initial={0.45} min={[320, 420]}>
      {[list, <div key="detail">{detail}</div>]}
    </SplitPane>
  );
}
