import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AgentRecord } from '@ando/protocol';
import { describeError, isAbsolutePath } from '../../actions/common.js';
import type { UiControls } from '../../actions/registry.js';
import { displayKey, type Platform } from '../../actions/shortcuts.js';
import { Picker, type PickerOption } from '../../components/Picker.js';
import { useUiSlots } from '../../hooks/useUiSlots.js';
import type { DesktopModel } from '../../model/model.js';
import { EFFORTS, MODELS_BY_RUNTIME, PERMISSION_MODES } from '../../model/models.js';
import type { DesktopSnapshot } from '../../model/snapshot.js';
import { editingAgent, stopEditing } from './editor.js';
import { dirtyFields, fromForm, toForm, type AgentFormValues, type PermissionMode } from './form.js';

export const WORKSPACE_HINT = 'Default for new sessions; a session can override it.';

type ChipKey = 'skills' | 'mcp';

/** One labelled row of the form (the shell's form grid: 96px label column). */
function Row({ label, htmlFor, children, hint }: { label: string; htmlFor?: string; children: ReactNode; hint?: string }) {
  return (
    <div className="form-row">
      {htmlFor === undefined ? (
        <span className="form-row__label">{label}</span>
      ) : (
        <label className="form-row__label" htmlFor={htmlFor}>
          {label}
        </label>
      )}
      <div className="form-row__field">
        {children}
        {hint !== undefined && <div className="form-field__hint dim">{hint}</div>}
      </div>
    </div>
  );
}

/** Chosen names as chips (× removes one) and `+ add`, which opens the picker over the names not chosen yet. */
function ChipRow({
  label,
  value,
  open,
  onOpen,
  onRemove,
}: {
  label: string;
  value: string[];
  open: boolean;
  onOpen(): void;
  onRemove(name: string): void;
}) {
  return (
    <div className="agent-chips" role="group" aria-label={label}>
      {value.map((name) => (
        <span key={name} className="chip is-on">
          {name}
          <button type="button" className="chip__x" aria-label={`Remove ${name}`} onClick={() => onRemove(name)}>
            ×
          </button>
        </span>
      ))}
      <button type="button" className="link agent-chips__add" aria-expanded={open} onClick={onOpen}>
        + add
      </button>
    </div>
  );
}

export type AgentFormProps = { agent: AgentRecord; snapshot: DesktopSnapshot; model: DesktopModel; ui: UiControls; platform: Platform };

/**
 * The agent as a form (spec §4.3): Name; Runtime (read-only); Model (the runtime's models, free text allowed);
 * Effort (`default` or one of the schema's); Workspace with `Choose folder…`; Permissions; Skills and MCP servers as
 * chips with `+ add` (a picker over the library); System prompt (mono). `Save` (Mod+S) writes
 * `fromForm(def, values)` through `model.updateAgent`, keeping every field the form does not show; a refusal shows
 * under the buttons, and a successful one ends the editor hand-off of this agent. `Revert` discards; `unsaved: …` names what changed. Registers `saveAgentForm`,
 * `revertAgentForm` and `agentFormDirty` for the shell (`agents.save` / `agents.revert`).
 */
export function AgentForm({ agent, snapshot, model, ui, platform }: AgentFormProps) {
  const def = agent.definition;
  const [values, setValues] = useState<AgentFormValues>(() => toForm(def));
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<ChipKey | null>(null);
  const mounted = useRef(true);
  const id = useId();
  const dirty = dirtyFields(def, values);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A new definition (a save came back, an edit elsewhere): a form without edits follows it; edits are kept.
  const shown = useRef(def);
  useEffect(() => {
    const before = shown.current;
    shown.current = def;
    if (before !== def && dirtyFields(before, values).length === 0) setValues(toForm(def));
    // Only a new definition re-runs this; `values` is read as it is then.
  }, [def]);

  const set = <K extends keyof AgentFormValues>(key: K, v: AgentFormValues[K]): void => setValues((old) => ({ ...old, [key]: v }));

  const save = async (): Promise<void> => {
    if (dirty.length === 0 || busy) return;
    const workspace = values.workspace.trim();
    if (workspace !== '' && !isAbsolutePath(workspace)) return setError(`E_VALIDATION: workspace must be an absolute path, got ${workspace}`);
    setBusy(true);
    setError(null);
    try {
      await model.updateAgent(agent.id, fromForm(def, { ...values, workspace }), `updated ${values.name}`);
      // The editor's temp copy is now older than the saved agent: a save of it would revert this one.
      if (editingAgent() === agent.id) stopEditing();
    } catch (err) {
      if (mounted.current) setError(describeError(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const revert = (): void => {
    setValues(toForm(def));
    setError(null);
    setProblem(null);
  };
  useUiSlots({ saveAgentForm: save, revertAgentForm: revert, agentFormDirty: () => dirty.length > 0 });

  const chooseFolder = async (): Promise<void> => {
    try {
      const ws = values.workspace.trim();
      const picked = await ui.native.pickFolder({ title: 'Workspace', ...(isAbsolutePath(ws) ? { defaultPath: ws } : {}) });
      if (picked !== null) {
        set('workspace', picked);
        setProblem(null);
      }
    } catch (err) {
      setProblem(describeError(err));
    }
  };

  const library: Record<ChipKey, PickerOption[]> = {
    skills: snapshot.skills.map((s) => ({ value: s.name, label: s.name, hint: s.description })),
    mcp: snapshot.mcp.map((m) => ({ value: m.name, label: m.name, hint: m.definition.type })),
  };
  const add = (key: ChipKey, name: string): void => {
    set(key, values[key].includes(name) ? values[key] : [...values[key], name]);
    setPicker(null);
  };
  const remove = (key: ChipKey, name: string): void => set(key, values[key].filter((x) => x !== name));
  const pickerFor = (key: ChipKey, title: string) =>
    picker === key && (
      <div className="agent-form__picker">
        <Picker title={title} options={library[key].filter((o) => !values[key].includes(o.value))} onPick={(v) => add(key, v)} onClose={() => setPicker(null)} />
      </div>
    );

  const models = MODELS_BY_RUNTIME[def.runtime] ?? [];
  const relative = values.workspace.trim() !== '' && !isAbsolutePath(values.workspace.trim());
  const workspaceProblem = problem ?? (relative ? 'must be an absolute path' : null);

  return (
    <form className="form agent-form" aria-label={`Agent ${def.name}`} noValidate onSubmit={(e) => e.preventDefault()}>
      <Row label="Name" htmlFor={`${id}-name`}>
        <input id={`${id}-name`} className="field-input" type="text" spellCheck={false} value={values.name} onChange={(e) => set('name', e.target.value)} />
      </Row>
      <Row label="Runtime" htmlFor={`${id}-runtime`}>
        <input id={`${id}-runtime`} className="field-input agent-form__readonly" type="text" readOnly aria-readonly="true" value={def.runtime} title="The harness is chosen per session" />
      </Row>
      <Row label="Model" htmlFor={`${id}-model`}>
        <input id={`${id}-model`} className="field-input" type="text" list={`${id}-models`} spellCheck={false} value={values.model} onChange={(e) => set('model', e.target.value)} />
        <datalist id={`${id}-models`}>
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </Row>
      <Row label="Effort" htmlFor={`${id}-effort`}>
        <select id={`${id}-effort`} className="field-input" value={values.effort} onChange={(e) => set('effort', e.target.value)}>
          <option value="">default</option>
          {EFFORTS.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Workspace" htmlFor={`${id}-workspace`} hint={WORKSPACE_HINT}>
        <div className="path-field">
          <input
            id={`${id}-workspace`}
            className="field-input mono"
            type="text"
            spellCheck={false}
            aria-invalid={workspaceProblem !== null || undefined}
            value={values.workspace}
            placeholder="no default (each session names one)"
            onChange={(e) => {
              set('workspace', e.target.value);
              setProblem(null);
            }}
          />
          <button type="button" className="btn" onClick={() => void chooseFolder()}>
            Choose folder…
          </button>
        </div>
        {workspaceProblem !== null && <div className="form-field__error">{workspaceProblem}</div>}
      </Row>
      <Row label="Permissions" htmlFor={`${id}-permissions`}>
        <select id={`${id}-permissions`} className="field-input" value={values.permissionMode} onChange={(e) => set('permissionMode', e.target.value as PermissionMode)}>
          {PERMISSION_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Skills">
        <ChipRow label="Skills" value={values.skills} open={picker === 'skills'} onOpen={() => setPicker(picker === 'skills' ? null : 'skills')} onRemove={(n) => remove('skills', n)} />
        {pickerFor('skills', 'Add skill')}
      </Row>
      <Row label="MCP servers">
        <ChipRow label="MCP servers" value={values.mcp} open={picker === 'mcp'} onOpen={() => setPicker(picker === 'mcp' ? null : 'mcp')} onRemove={(n) => remove('mcp', n)} />
        {pickerFor('mcp', 'Add MCP server')}
      </Row>
      <Row label="System prompt" htmlFor={`${id}-prompt`}>
        <textarea
          id={`${id}-prompt`}
          className="field-input field-input--multiline mono agent-form__prompt"
          rows={6}
          spellCheck={false}
          value={values.systemPrompt}
          onChange={(e) => set('systemPrompt', e.target.value)}
        />
      </Row>
      <div className="form-row">
        <span className="form-row__label" />
        <div className="form-row__field">
          <div className="agent-form__buttons">
            <button type="button" className="btn btn--primary" disabled={dirty.length === 0 || busy} title={`Save (${displayKey('Mod+S', platform)})`} onClick={() => void save()}>
              Save
            </button>
            <button type="button" className="btn" disabled={dirty.length === 0 || busy} onClick={revert}>
              Revert
            </button>
            {dirty.length > 0 && <span className="dim agent-form__unsaved">{`unsaved: ${dirty.join(', ')}`}</span>}
          </div>
          {error !== null && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
        </div>
      </div>
    </form>
  );
}
