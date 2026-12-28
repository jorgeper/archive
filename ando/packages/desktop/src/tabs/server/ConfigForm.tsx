import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AndoConfig, ConfigShowResult, Harness } from '@ando/protocol';
import { describeError } from '../../actions/common.js';
import type { ActionContext } from '../../actions/registry.js';
import { displayKey, type Platform } from '../../actions/shortcuts.js';
import { useUiSlots } from '../../hooks/useUiSlots.js';
import type { DesktopModel } from '../../model/model.js';
import { ActionButton } from '../small-shared.js';

export const IDLE_HINT = '0 disables';
export const RESTART_TO_APPLY = 'restart to apply';

/** The form's inputs as typed (numbers stay text until saved, so a half-typed value is not lost). */
type Values = { default_harness: Harness; max_concurrent_sessions: string; worker_idle_timeout_seconds: string };
type Key = keyof Values;

const LABELS: Record<Key, string> = {
  default_harness: 'default harness',
  max_concurrent_sessions: 'max concurrent sessions',
  worker_idle_timeout_seconds: 'worker idle timeout',
};
const KEYS = Object.keys(LABELS) as Key[];

const toValues = (c: AndoConfig): Values => ({
  default_harness: c.default_harness,
  max_concurrent_sessions: String(c.max_concurrent_sessions),
  worker_idle_timeout_seconds: String(c.worker_idle_timeout_seconds),
});

/** `ConfigSchema`'s integer bounds, checked before the supervisor is asked: null when fine, else the problem. */
function problemOf(text: string, min: number): string | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return t === '' ? 'required' : 'a whole number';
  return Number(t) < min ? `at least ${min}` : null;
}

const dirtyOf = (c: AndoConfig, v: Values): Key[] => {
  const shown = toValues(c);
  return KEYS.filter((k) => shown[k].trim() !== v[k].trim());
};

/** A labelled row of the inline form (the shell's 96px-label grid, like the agent form). */
function Row({ label, htmlFor, hint, problem, children }: { label: string; htmlFor: string; hint?: string; problem?: string | null; children: ReactNode }) {
  return (
    <div className={problem ? 'form-row is-invalid' : 'form-row'}>
      <label className="form-row__label" htmlFor={htmlFor} title={label}>
        {label}
      </label>
      <div className="form-row__field">
        {children}
        {hint !== undefined && <div className="form-field__hint dim">{hint}</div>}
        {problem != null && <div className="form-field__error">{problem}</div>}
      </div>
    </div>
  );
}

export type ConfigFormProps = {
  config: ConfigShowResult;
  harnesses: readonly Harness[];
  model: DesktopModel;
  ctx: ActionContext;
  platform: Platform;
};

/**
 * `config.yaml` as an inline form (spec §4.4, §11.4): Default harness (the supervisor's harnesses), Max concurrent
 * sessions (≥ 1), Worker idle timeout (≥ 0, `0 disables`). `Save` (Mod+S, `server.saveConfig`) sends the whole
 * config through `config.update` (fields the form does not show, like `schema_version`, ride along); a refusal shows
 * under the buttons with the edits kept. The supervisor reads the file only at start, so after a save, or whenever
 * the file differs from what the supervisor loaded (`restart_required`), a waiting `restart to apply` sits beside
 * `Restart supervisor`. Registers `saveConfigForm` and `configFormDirty` for the shell.
 */
export function ConfigForm({ config, harnesses, model, ctx, platform }: ConfigFormProps) {
  const file = config.config;
  const [values, setValues] = useState<Values>(() => toValues(file));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const mounted = useRef(true);
  const id = useId();
  const dirty = dirtyOf(file, values);
  const problems = {
    max_concurrent_sessions: problemOf(values.max_concurrent_sessions, 1),
    worker_idle_timeout_seconds: problemOf(values.worker_idle_timeout_seconds, 0),
  };
  const valid = problems.max_concurrent_sessions === null && problems.worker_idle_timeout_seconds === null;
  const canSave = dirty.length > 0 && valid && !busy;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A new config (a save came back, a refresh): a form without edits follows it; edits are kept.
  const shown = useRef(file);
  useEffect(() => {
    const before = shown.current;
    shown.current = file;
    if (before !== file && dirtyOf(before, values).length === 0) setValues(toValues(file));
    // Only a new config re-runs this; `values` is read as it is then.
  }, [file]);

  const set = <K extends Key>(key: K, v: Values[K]): void => setValues((old) => ({ ...old, [key]: v }));

  const save = async (): Promise<void> => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    const next: AndoConfig = {
      ...file,
      default_harness: values.default_harness,
      max_concurrent_sessions: Number(values.max_concurrent_sessions.trim()),
      worker_idle_timeout_seconds: Number(values.worker_idle_timeout_seconds.trim()),
    };
    try {
      await model.request<ConfigShowResult>('config.update', { config: next });
      // The model has put the reply in the snapshot; the effect above lets the form follow it.
      if (mounted.current) setSaved(true);
    } catch (err) {
      if (mounted.current) setError(describeError(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  useUiSlots({ saveConfigForm: save, configFormDirty: () => dirty.length > 0 });

  const options = harnesses.includes(values.default_harness) ? harnesses : [values.default_harness, ...harnesses];
  const pending = saved || config.restart_required;

  return (
    <form className="form server-config" aria-label="Config form" noValidate onSubmit={(e) => e.preventDefault()}>
      <Row label="Default harness" htmlFor={`${id}-harness`}>
        <select id={`${id}-harness`} className="field-input server-config__select" value={values.default_harness} onChange={(e) => set('default_harness', e.target.value as Harness)}>
          {options.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Max concurrent sessions" htmlFor={`${id}-max`} problem={problems.max_concurrent_sessions}>
        <input
          id={`${id}-max`}
          className="field-input field-input--number"
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          aria-invalid={problems.max_concurrent_sessions !== null || undefined}
          value={values.max_concurrent_sessions}
          onChange={(e) => set('max_concurrent_sessions', e.target.value)}
        />
      </Row>
      <Row label="Worker idle timeout (s)" htmlFor={`${id}-idle`} hint={IDLE_HINT} problem={problems.worker_idle_timeout_seconds}>
        <input
          id={`${id}-idle`}
          className="field-input field-input--number"
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          aria-invalid={problems.worker_idle_timeout_seconds !== null || undefined}
          value={values.worker_idle_timeout_seconds}
          onChange={(e) => set('worker_idle_timeout_seconds', e.target.value)}
        />
      </Row>
      <div className="form-row">
        <span className="form-row__label" />
        <div className="form-row__field">
          <div className="server-config__buttons">
            <button type="button" className="btn btn--primary" disabled={!canSave} title={`Save (${displayKey('Mod+S', platform)})`} onClick={() => void save()}>
              Save
            </button>
            {dirty.length > 0 && <span className="dim server-config__unsaved">{`unsaved: ${dirty.map((k) => LABELS[k]).join(', ')}`}</span>}
          </div>
          {error !== null && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
          {pending && (
            <div className="server-config__restart">
              <ActionButton id="server.restart" ctx={ctx} label="Restart supervisor" />
              <span className="state-waiting">{RESTART_TO_APPLY}</span>
            </div>
          )}
        </div>
      </div>
    </form>
  );
}
