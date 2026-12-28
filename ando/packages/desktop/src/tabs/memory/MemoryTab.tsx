import { useEffect, useState } from 'react';
import { AndoError, type MemoryEntry } from '@ando/protocol';
import { describeError } from '../../actions/common.js';
import { findAction, runAction } from '../../actions/registry.js';
import { searchEntries } from '../../actions/memory.js';
import { SplitPane } from '../../components/SplitPane.js';
import { Table, type Column } from '../../components/Table.js';
import { age } from '../../model/format.js';
import { useSessionsClock } from '../../hooks/useNow.js';
import { formatBytes, useMemoryView, type MemoryView } from '../agents/subtabs/AgentMemory.js';
import { HeaderLink } from '../overview/Overview.js';
import { DetailHead } from '../small-shared.js';
import type { TabProps } from '../types.js';

/** The supervisor's message with its hint (a stale `expected_revision` says what to do). */
function conflictText(err: unknown): string {
  const text = describeError(err);
  const hint = err instanceof AndoError ? err.details?.['hint'] : undefined;
  return typeof hint === 'string' && !text.includes(hint) ? `${text} (${hint})` : text;
}

/** The entry content in a mono pane; `Edit` swaps in a textarea whose `Save` writes with `expected_revision`. */
function EntryPane({ agentId, shown, view, props }: { agentId: string; shown: NonNullable<MemoryView['shown']>; view: MemoryView; props: TabProps }) {
  const { entry, content } = shown;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (): Promise<void> => {
    if (draft === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.model.request('memory.write', { agent: agentId, key: entry.key, content: draft, expected_revision: entry.revision });
      const fresh = await props.model.readMemory(agentId, entry.key);
      if (fresh !== null) view.set({ key: entry.key, shown: fresh });
      props.ui.toast('ok', `wrote ${entry.key}`);
      setDraft(null);
    } catch (err) {
      setError(conflictText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="small-detail">
      <DetailHead name={entry.key} meta={`r${entry.revision} · ${formatBytes(entry.bytes)}`}>
        {draft === null ? (
          <button type="button" className="btn btn--sm" onClick={() => setDraft(content)}>
            Edit
          </button>
        ) : (
          <>
            <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => void save()}>
              Save
            </button>
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => { setDraft(null); setError(null); }}>
              Cancel
            </button>
          </>
        )}
      </DetailHead>
      {error !== null && (
        <div className="small-error" role="alert">
          {error}
        </div>
      )}
      {draft === null ? (
        <pre className="small-pre mono" aria-label="Entry content">{content}</pre>
      ) : (
        <textarea className="field-input field-input--multiline mono small-edit" aria-label="Entry content" value={draft} onChange={(e) => setDraft(e.target.value)} />
      )}
    </div>
  );
}

/**
 * The Memory tab (spec §4.4): an agent select over the list (the selected agent, first by default; the model loads its
 * memory), its entries (key, revision, size, updated), and a search box whose hits replace the list until cleared.
 * The detail is the chosen entry. Registers `memoryKey`, `showMemoryEntry` and `showMemoryHits` for the memory actions.
 */
export function MemoryTab(props: TabProps) {
  const { snapshot, model, ctx } = props;
  const now = useSessionsClock(snapshot);
  const agent = snapshot.agents.find((a) => a.id === snapshot.selected.memory);
  const agentId = agent?.id ?? '';
  const view = useMemoryView(agentId, () => {});
  const entries = snapshot.memory?.agentId === agentId ? snapshot.memory.entries : null;
  const [query, setQuery] = useState('');
  const { hits, shown } = view;

  // A search belongs to its agent.
  useEffect(() => setQuery(''), [agentId]);

  const read = async (key: string): Promise<void> => {
    view.set({ key });
    const res = await model.readMemory(agentId, key);
    if (res !== null) view.set({ key, shown: res });
  };
  const search = (): void => {
    if (query.trim() !== '' && agent !== undefined) void searchEntries(ctx(agentId), agentId, { query }).catch((err: unknown) => props.ui.toast('err', describeError(err)));
  };

  const columns: Array<Column<MemoryEntry>> = [
    { key: 'key', title: 'Key', className: 'cell-grow mono', render: (e) => e.key },
    { key: 'revision', title: 'Revision', className: 'cell-num', render: (e) => `r${e.revision}` },
    { key: 'size', title: 'Bytes', className: 'cell-num', render: (e) => formatBytes(e.bytes) },
    { key: 'updated', title: 'Updated', className: 'cell-num', render: (e) => age(e.updated_at, now) },
  ];

  const list = (
    <div className="small-list" key="list">
      <div className="section-head small-memory-head">
        <label className="session-list__agent">
          agent:
          <select className="session-list__select" aria-label="Agent" value={agentId} onChange={(e) => model.select('memory', e.target.value)}>
            {snapshot.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.definition.name}
              </option>
            ))}
          </select>
        </label>
        <input
          type="search"
          className="session-list__filter"
          aria-label="Search memory"
          placeholder="⌕ search memory…"
          data-focus="filter"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) search();
          }}
        />
        <div className="section-head__right">
          {hits !== null && <HeaderLink label="Clear search" onClick={() => { view.set({ hits: null }); setQuery(''); }} />}
          <HeaderLink label="+ Write entry" onClick={() => void runAction(findAction('memory.write'), ctx(agentId))} />
        </div>
      </div>
      {agent === undefined ? (
        <div className="empty">no agents</div>
      ) : hits === null ? (
        <Table
          label={`${agent.definition.name} memory`}
          columns={columns}
          rows={entries ?? []}
          rowId={(e) => e.key}
          selectedId={view.key}
          onSelect={(k) => void read(k)}
          onOpen={(k) => void read(k)}
          empty={entries === null ? 'loading…' : 'no memory entries'}
        />
      ) : (
        <>
          <div className="small-hits-head dim">
            {hits.hits.length} {hits.hits.length === 1 ? 'hit' : 'hits'} for “{hits.query}”
          </div>
          <ul className="agent-hits mono" aria-label="Search results" data-focus="list" tabIndex={0}>
            {hits.hits.map((h) => (
              <li key={`${h.key}:${h.line}`}>
                <button type="button" className="link" onClick={() => void read(h.key)}>
                  {h.key}:{h.line}
                </button>{' '}
                <span className="dim">{h.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );

  const detail = shown === null ? <div className="empty">no entry selected</div> : <EntryPane key={`${agentId}/${shown.entry.key}`} agentId={agentId} shown={shown} view={view} props={props} />;

  return (
    <SplitPane id="memory" initial={0.45} min={[320, 420]}>
      {[list, <div key="detail">{detail}</div>]}
    </SplitPane>
  );
}
