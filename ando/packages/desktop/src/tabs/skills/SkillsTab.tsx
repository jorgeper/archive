import type { SkillRecord } from '@ando/protocol';
import { findAction, runAction } from '../../actions/registry.js';
import { SplitPane } from '../../components/SplitPane.js';
import { Table, type Column } from '../../components/Table.js';
import { shortId } from '../../model/format.js';
import { HeaderLink } from '../overview/Overview.js';
import { ActionButton, DetailHead, Field } from '../small-shared.js';
import type { TabProps } from '../types.js';

/**
 * The Skills tab (spec §4.4): name, description (dim), the first 12 characters of the sha256 (dim) and how many agents
 * reference it; the detail has its files, path, full sha256 and `Referenced by`, with `Remove` (a refusal is the model's
 * `E_REFERENCED` toast) and `Show in Finder`.
 */
export function SkillsTab(props: TabProps) {
  const { snapshot, model, ctx, onMenu } = props;
  const refs = (name: string): string[] => snapshot.agents.filter((a) => a.definition.skills.includes(name)).map((a) => a.definition.name);
  const selected = snapshot.skills.find((s) => s.name === snapshot.selected.skills);
  const loaded = snapshot.detail.skill?.name === selected?.name ? snapshot.detail.skill : null;
  const skill: SkillRecord | undefined = loaded ?? selected;

  const columns: Array<Column<SkillRecord>> = [
    { key: 'name', title: 'Skill', className: 'cell-name', render: (s) => s.name },
    { key: 'description', title: 'Description', className: 'cell-grow dim', render: (s) => s.description },
    { key: 'sha', title: 'sha256', className: 'dim mono', render: (s) => s.sha256.slice(0, 12) },
    { key: 'refs', title: 'Agents', className: 'cell-num', render: (s) => String(refs(s.name).length) },
  ];

  const list = (
    <div className="small-list" key="list">
      <div className="section-head">
        <h2 className="section-head__title">Skills · {snapshot.skills.length}</h2>
        <div className="section-head__right">
          <HeaderLink label="+ Add skill" onClick={() => void runAction(findAction('skills.add'), ctx())} />
        </div>
      </div>
      <Table
        label="Skills"
        columns={columns}
        rows={snapshot.skills}
        rowId={(s) => s.name}
        selectedId={snapshot.selected.skills}
        onSelect={(id) => model.select('skills', id)}
        onOpen={(id) => void runAction(findAction('skills.open'), ctx(id))}
        onMenu={(id, at) => onMenu('skill', id, at)}
        empty="no skills"
      />
    </div>
  );

  const by = skill === undefined ? [] : refs(skill.name);
  const detail =
    skill === undefined ? (
      <div className="empty">no skill selected</div>
    ) : (
      <div className="small-detail">
        <DetailHead name={skill.name} meta={shortId(skill.sha256)}>
          <ActionButton id="skills.add" ctx={ctx(skill.name)} />
          <ActionButton id="skills.reveal" ctx={ctx(skill.name)} />
          <ActionButton id="skills.remove" ctx={ctx(skill.name)} label="Remove" danger />
        </DetailHead>
        <div className="small-body">
          {skill.description !== '' && <p className="small-desc dim">{skill.description}</p>}
          <Field label="path">
            <span className="mono">{skill.path}</span>
          </Field>
          <Field label="sha256">
            <span className="mono">{skill.sha256}</span>
          </Field>
          <Field label="Referenced by">{by.length === 0 ? <span className="dim">no agents</span> : by.join(', ')}</Field>
          <h3 className="small-sub">Files · {skill.files.length}</h3>
          <ul className="small-files mono">
            {skill.files.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      </div>
    );

  return (
    <SplitPane id="skills" initial={0.45} min={[320, 420]}>
      {[list, <div key="detail">{detail}</div>]}
    </SplitPane>
  );
}
