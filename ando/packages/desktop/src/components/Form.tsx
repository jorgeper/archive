import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { describeError } from '../actions/common.js';
import type { FormSpec, FormValues } from '../forms/spec.js';
import { initialValues, submittedValues, validate, visibleFields, type SpecField } from '../forms/validate.js';
import type { Native } from '../native/native.js';
import { cls } from './cls.js';
import { FieldControl } from './FormFields.js';

export type FormButton = 'submit' | 'secondary';

export type FormProps = {
  spec: FormSpec;
  /** Values over the spec's own initials (a copy's fields, a remembered draft). */
  initial?: FormValues;
  /** Gets the visible fields' values and the button pressed; a rejection shows under the buttons. */
  onSubmit(values: FormValues, button: FormButton): Promise<void>;
  onCancel(): void;
  native: Native;
  /** A submit in flight elsewhere (the shell's overlay state): the buttons are disabled. */
  busy?: boolean;
  /** A failure reported elsewhere (the shell's overlay state), shown under the buttons. */
  error?: string | null;
};

const FOCUSABLE = 'input, select, textarea, button';

/** The first control in `el` the keyboard can reach. */
function firstFocusable(el: Element): HTMLElement | null {
  for (const c of el.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (!(c as HTMLInputElement).disabled && c.tabIndex >= 0) return c;
  }
  return null;
}

/** The hint under a field (a kv field's `help`). */
const hintOf = (f: SpecField): string | undefined => (f.kind === 'kv' ? f.help : 'hint' in f ? f.hint : undefined);

/**
 * A `FormSpec` as labelled rows (96px label column), then `[Submit] [Secondary?] [Cancel]`. The first field takes
 * the focus (`data-focus="form"`); the focused row's label lights in the accent. Problems show under their field
 * once it was edited and left, or after a submit attempt (which focuses the first one); a failed native dialog
 * shows there too until the next edit or pick. The error and the hint describe the control (`aria-describedby`).
 * Tab runs fields → buttons; Enter in a single-line field moves to the next field and submits from the last; Enter
 * on a button presses it; Mod+Enter (⌘ on macOS, Ctrl elsewhere) submits from anywhere, a multiline included; Esc
 * cancels. After each edit the spec's `derive` may write other fields (only the user's own edits count as edited).
 * A rejected submit shows `CODE: message` under the buttons in the danger colour with every value kept;
 * while a submit is in flight the buttons are disabled and Esc does nothing. Fields hidden by `when` are left out
 * of the submitted values.
 */
export function Form({ spec, initial, onSubmit, onCancel, native, busy = false, error = null }: FormProps) {
  const [values, setValues] = useState<FormValues>(() => ({ ...initialValues(spec), ...initial }));
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [attempted, setAttempted] = useState(false);
  const [ownBusy, setOwnBusy] = useState(false);
  const [ownError, setOwnError] = useState<string | null>(null);
  // Problems a control reported itself (a failed native dialog), by key; the field's next change clears its own.
  const [reported, setReported] = useState<Readonly<Record<string, string>>>({});
  const changed = useRef(new Set<string>());
  const root = useRef<HTMLFormElement>(null);
  const mounted = useRef(true);
  const [platform] = useState(() => native.platform());
  const base = useId();

  useEffect(() => {
    mounted.current = true;
    root.current?.querySelector<HTMLElement>('[data-focus="form"]')?.focus();
    return () => {
      mounted.current = false;
    };
  }, []);

  const fields = visibleFields(spec, values);
  const errors = validate(spec, values);
  const inFlight = busy || ownBusy;
  const failure = ownBusy ? null : (ownError ?? error);

  const rowOf = (key: string): Element | undefined => [...(root.current?.querySelectorAll('[data-row]') ?? [])].find((r) => r.getAttribute('data-row') === key);

  const submit = async (button: FormButton): Promise<void> => {
    if (inFlight) return;
    const bad = fields.find((f) => errors[f.key] !== undefined);
    if (bad !== undefined) {
      setAttempted(true);
      const row = rowOf(bad.key);
      if (row !== undefined) firstFocusable(row)?.focus();
      return;
    }
    setOwnError(null);
    setOwnBusy(true);
    try {
      await onSubmit(submittedValues(spec, values), button);
    } catch (err) {
      if (mounted.current) setOwnError(describeError(err));
    } finally {
      if (mounted.current) setOwnBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>): void => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      // While a submit is in flight Cancel is disabled, and so is Esc.
      if (!inFlight) onCancel();
      return;
    }
    if (e.key !== 'Enter') return;
    const mac = platform === 'macos';
    const mod = mac ? e.metaKey : e.ctrlKey;
    const other = mac ? e.ctrlKey : e.metaKey;
    if (mod && !other && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      void submit('submit');
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const target = e.target as HTMLElement;
    // A multiline takes Enter as a newline; a button presses itself.
    if (target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON') return;
    e.preventDefault();
    const rows = [...(root.current?.querySelectorAll('[data-row]') ?? [])];
    const here = target.closest('[data-row]');
    const next = rows.slice(here === null ? rows.length : rows.indexOf(here) + 1).map(firstFocusable).find((c) => c !== null);
    if (next !== undefined && next !== null) next.focus();
    else void submit('submit');
  };

  const setValue = (key: string, v: unknown): void => {
    changed.current.add(key);
    const edited: ReadonlySet<string> = new Set(changed.current);
    setValues((old) => {
      const next = { ...old, [key]: v };
      return spec.derive === undefined ? next : { ...next, ...spec.derive(next, key, edited) };
    });
    if (reported[key] !== undefined) {
      const { [key]: _cleared, ...rest } = reported;
      setReported(rest);
    }
  };
  const leave = (key: string): void => {
    if (changed.current.has(key) && !touched.has(key)) setTouched(new Set([...touched, key]));
  };

  return (
    <form ref={root} className="form" aria-label={spec.title} noValidate onSubmit={(e) => e.preventDefault()} onKeyDown={onKeyDown}>
      {fields.map((f, i) => {
        const id = `${base}-${f.key}`;
        const problem = reported[f.key] ?? (attempted || touched.has(f.key) ? errors[f.key] : undefined);
        const errorId = `${id}-error`;
        const hint = hintOf(f);
        const hintId = `${id}-hint`;
        const describedBy = [problem === undefined ? null : errorId, hint === undefined ? null : hintId].filter((x) => x !== null).join(' ');
        const labelled = f.kind === 'text' || f.kind === 'select' || f.kind === 'path' || f.kind === 'number';
        return (
          <div key={f.key} className={cls('form-row', f.kind === 'text' && f.required === true && 'is-required', problem !== undefined && 'is-invalid')} data-row={f.key}>
            {labelled ? (
              <label className="form-row__label" htmlFor={id}>
                {f.label}
              </label>
            ) : (
              <span className="form-row__label">{f.kind === 'toggle' ? '' : f.label}</span>
            )}
            <div className="form-row__field">
              <FieldControl
                field={f}
                value={values[f.key]}
                values={values}
                onChange={(v) => setValue(f.key, v)}
                onBlur={() => leave(f.key)}
                id={id}
                invalid={problem !== undefined}
                {...(describedBy === '' ? {} : { describedBy })}
                onProblem={(message) => setReported((old) => ({ ...old, [f.key]: message }))}
                first={i === 0}
                native={native}
              />
              {problem !== undefined && (
                <div id={errorId} className="form-field__error">
                  {problem}
                </div>
              )}
              {hint !== undefined && (
                <div id={hintId} className="form-field__hint dim">
                  {hint}
                </div>
              )}
            </div>
          </div>
        );
      })}
      <div className="form-buttons">
        <button type="button" className={cls('btn', spec.danger === true ? 'btn--danger' : 'btn--primary')} disabled={inFlight} onClick={() => void submit('submit')}>
          {spec.submit}
        </button>
        {spec.secondary !== undefined && (
          <button type="button" className="btn" disabled={inFlight} onClick={() => void submit('secondary')}>
            {spec.secondary}
          </button>
        )}
        <button type="button" className="btn" disabled={inFlight} onClick={onCancel}>
          Cancel
        </button>
      </div>
      {failure !== null && (
        <div className="form-error" role="alert">
          {failure}
        </div>
      )}
    </form>
  );
}
