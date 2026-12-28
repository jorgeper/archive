import type { McpRecord } from '@ando/protocol';
import { findAction, runAction } from '../../actions/registry.js';
import { SplitPane } from '../../components/SplitPane.js';
import { Table, type Column } from '../../components/Table.js';
import { HeaderLink } from '../overview/Overview.js';
import { ActionButton, DetailHead, Field } from '../small-shared.js';
import type { TabProps } from '../types.js';

const target = (m: McpRecord): string => (m.definition.type === 'http' ? m.definition.url : [m.definition.command, ...m.definition.args].join(' '));

/**
 * The MCP tab (spec §4.4): name, type, command or URL (dim). The detail is `mcp.show`: the definition as key/value rows
 * and the env table (`VAR  set ✓ / unset ✗`, never a value), with `Add`, `Add from file…` and `Remove`.
 */
export function McpTab(props: TabProps) {
  const { snapshot, model, ctx, onMenu } = props;
  const selected = snapshot.mcp.find((m) => m.name === snapshot.selected.mcp);
  const shown = snapshot.detail.mcp?.name === selected?.name ? snapshot.detail.mcp : null;

  const columns: Array<Column<McpRecord>> = [
    { key: 'name', title: 'Server', className: 'cell-name', render: (m) => m.name },
    { key: 'type', title: 'Type', className: 'cell-state', render: (m) => m.definition.type },
    { key: 'target', title: 'Command / URL', className: 'cell-grow dim mono', render: target },
  ];

  const list = (
    <div className="small-list" key="list">
      <div className="section-head">
        <h2 className="section-head__title">MCP servers · {snapshot.mcp.length}</h2>
        <div className="section-head__right">
          <HeaderLink label="+ Add" onClick={() => void runAction(findAction('mcp.add'), ctx())} />
          <HeaderLink label="Add from file…" onClick={() => void runAction(findAction('mcp.addFile'), ctx())} />
        </div>
      </div>
      <Table
        label="MCP servers"
        columns={columns}
        rows={snapshot.mcp}
        rowId={(m) => m.name}
        selectedId={snapshot.selected.mcp}
        onSelect={(id) => model.select('mcp', id)}
        onOpen={(id) => void runAction(findAction('mcp.open'), ctx(id))}
        onMenu={(id, at) => onMenu('mcp', id, at)}
        empty="no MCP servers"
      />
    </div>
  );

  const record = shown ?? selected;
  const def = record?.definition;
  const envRows = shown === null ? [] : Object.entries(shown.env_present);
  const detail =
    record === undefined || def === undefined ? (
      <div className="empty">no MCP server selected</div>
    ) : (
      <div className="small-detail">
        <DetailHead name={record.name} meta={def.type}>
          <ActionButton id="mcp.add" ctx={ctx(record.name)} label="Add" />
          <ActionButton id="mcp.addFile" ctx={ctx(record.name)} />
          <ActionButton id="mcp.remove" ctx={ctx(record.name)} label="Remove" danger />
        </DetailHead>
        <div className="small-body">
          <Field label="type">{def.type}</Field>
          {def.type === 'stdio' ? (
            <>
              <Field label="command">
                <span className="mono">{def.command}</span>
              </Field>
              <Field label="args">
                <span className="mono">{def.args.join(' ') || '—'}</span>
              </Field>
            </>
          ) : (
            <Field label="url">
              <span className="mono">{def.url}</span>
            </Field>
          )}
          <Field label="path">
            <span className="mono">{record.path}</span>
          </Field>
          <h3 className="small-sub">{def.type === 'http' ? 'Headers' : 'Environment'}</h3>
          {envRows.length === 0 ? (
            <div className="dim">{shown === null ? 'loading…' : 'none'}</div>
          ) : (
            <table className="small-env" aria-label="Environment">
              <tbody>
                {envRows.map(([name, set]) => (
                  <tr key={name}>
                    <td className="mono">{name}</td>
                    <td className={set ? 'state-running' : 'state-failed'}>{set ? 'set ✓' : 'unset ✗'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );

  return (
    <SplitPane id="mcp" initial={0.45} min={[320, 420]}>
      {[list, <div key="detail">{detail}</div>]}
    </SplitPane>
  );
}
