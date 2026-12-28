import { useState } from 'react';
import type { AgentRecord, MemoryEntry } from '@ando/protocol';
import { findAction, runAction, type ActionContext, type MemoryHit } from '../../../actions/registry.js';
import { Table, type Column } from '../../../components/Table.js';
import { useUiSlots } from '../../../hooks/useUiSlots.js';
import { age } from '../../../model/format.js';
import type { DesktopModel } from '../../../model/model.js';

/** `512 B`, `2.0 KB`, `1.3 MB`. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

type Shown = { entry: MemoryEntry; content: string };

/** What the Memory sub-tab shows besides the list: the highlighted key, a read entry, search hits. */
export type MemoryView = {
  key: string | null;
  shown: Shown | null;
  hits: { query: string; hits: MemoryHit[] } | null;
  set(patch: Partial<Omit<MemoryView, 'set'>>): void;
};

/**
 * The Memory sub-tab's view of `agentId` (reset when the agent changes), registered as the shell's `memoryKey`,
 * `showMemoryEntry` and `showMemoryHits` while the agent is shown, so the agent's memory actions work from the
 * menu and palette too; a shown entry or search calls `onShow` (the detail switches to the Memory sub-tab).
 */
export function useMemoryView(agentId: string, onShow: () => void): MemoryView {
  const [state, setState] = useState<Omit<MemoryView, 'set'> & { agentId: string }>({ agentId, key: null, shown: null, hits: null });
  const view = state.agentId === agentId ? state : { agentId, key: null, shown: null, hits: null };
  const set = (patch: Partial<Omit<MemoryView, 'set'>>): void => setState((old) => ({ ...(old.agentId === agentId ? old : { agentId, key: null, shown: null, hits: null }), ...patch }));
  useUiSlots({
    memoryKey: () => view.key,
    showMemoryEntry: (id, entry, content) => {
      if (id !== agentId) return;
      set({ key: entry.key, shown: { entry, content } });
      onShow();
    },
    showMemoryHits: (id, query, list) => {
      if (id !== agentId) return;
      set({ hits: { query, hits: list } });
      onShow();
    },
  });
  return { key: view.key, shown: view.shown, hits: view.hits, set };
}

/**
 * The agent's `memory.list` entries (key, revision, size, updated). A click reads the entry in place, in a mono
 * pane under the list; `Write` and `Search` run the agent's memory actions (search hits replace the list until
 * cleared).
 */
export function AgentMemory({
  agent,
  entries,
  view,
  model,
  ctx,
  now,
}: {
  agent: AgentRecord;
  entries: MemoryEntry[] | null;
  view: MemoryView;
  model: DesktopModel;
  ctx: (selected?: string | null) => ActionContext;
  now: number;
}) {
  const { key, shown, hits } = view;
  const read = async (k: string): Promise<void> => {
    view.set({ key: k });
    const res = await model.readMemory(agent.id, k);
    if (res !== null) view.set({ key: k, shown: res });
  };
  const run = (id: string): void => void runAction(findAction(id), ctx(agent.id));

  const columns: Array<Column<MemoryEntry>> = [
    { key: 'key', title: 'Key', className: 'cell-grow mono', render: (e) => e.key },
    { key: 'revision', title: 'Revision', className: 'cell-num', render: (e) => `r${e.revision}` },
    { key: 'size', title: 'Size', className: 'cell-num', render: (e) => formatBytes(e.bytes) },
    { key: 'updated', title: 'Updated', className: 'cell-num', render: (e) => age(e.updated_at, now) },
  ];

  return (
    <div className="agent-memory">
      <div className="agent-subbar">
        {hits === null ? (
          <span className="dim">{entries === null ? 'loading…' : `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`}</span>
        ) : (
          <span className="dim">
            {hits.hits.length} {hits.hits.length === 1 ? 'hit' : 'hits'} for “{hits.query}”
          </span>
        )}
        <span className="agent-subbar__actions">
          {hits !== null && (
            <button type="button" className="btn btn--sm" onClick={() => view.set({ hits: null })}>
              Clear search
            </button>
          )}
          <button type="button" className="btn btn--sm" onClick={() => run('agents.memoryWrite')}>
            Write
          </button>
          <button type="button" className="btn btn--sm" onClick={() => run('agents.memorySearch')}>
            Search
          </button>
        </span>
      </div>
      {hits === null ? (
        <Table
          label={`${agent.definition.name} memory`}
          columns={columns}
          rows={entries ?? []}
          rowId={(e) => e.key}
          focus={null}
          selectedId={key}
          onSelect={(k) => void read(k)}
          onOpen={(k) => void read(k)}
          empty={entries === null ? undefined : 'no memory entries'}
        />
      ) : (
        <ul className="agent-hits mono">
          {hits.hits.map((h) => (
            <li key={`${h.key}:${h.line}`}>
              <button type="button" className="link" onClick={() => void read(h.key)}>
                {h.key}:{h.line}
              </button>{' '}
              <span className="dim">{h.text}</span>
            </li>
          ))}
        </ul>
      )}
      {shown !== null && (
        <div className="agent-memory__entry">
          <div className="agent-subbar dim">
            {shown.entry.key} · r{shown.entry.revision} · {formatBytes(shown.entry.bytes)}
          </div>
          <pre className="agent-pre mono">{shown.content}</pre>
        </div>
      )}
    </div>
  );
}
