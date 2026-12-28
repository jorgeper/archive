import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { describeError, isAbsolutePath } from '../actions/common.js';
import type { Field, FormValues } from '../forms/spec.js';
import { optionsOf, placeholderOf } from '../forms/validate.js';
import type { Native } from '../native/native.js';
import { Chips } from './Chips.js';
import { cls } from './cls.js';

/** Chips get a filter box once there are more options than this. */
export const CHIP_FILTER_AT = 6;

type Kind = Field['kind'];

/** What every field control gets from the form. */
export type FieldProps<K extends Kind = Kind> = {
  field: Extract<Field, { kind: K }>;
  value: unknown;
  values: FormValues;
  onChange(value: unknown): void;
  onBlur(): void;
  /** The control's id (its row's label points at it). */
  id: string;
  invalid: boolean;
  /** The ids of what describes the control: its inline error (while it shows) and its hint. */
  describedBy?: string;
  /** Reports a problem only the control knows (a native dialog that failed); the next edit or pick clears it. */
  onProblem(message: string): void;
  /** The form's first field: its control carries `data-focus="form"` and takes the focus when the form opens. */
  first: boolean;
  native: Native;
};

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The attributes the first control of a field carries: id, the focus marker, invalid state, blur. */
function controlAttrs(p: Omit<FieldProps, 'field'>) {
  return {
    id: p.id,
    onBlur: p.onBlur,
    'aria-invalid': p.invalid || undefined,
    'aria-describedby': p.describedBy,
    ...(p.first ? { 'data-focus': 'form' } : {}),
  };
}

function TextField(p: FieldProps<'text'>) {
  const f = p.field;
  const common = {
    ...controlAttrs(p),
    className: cls('field-input', f.mono === true && 'mono'),
    value: text(p.value),
    placeholder: placeholderOf(f.placeholder, p.values),
    'aria-required': f.required === true || undefined,
  };
  return f.multiline === true ? (
    <textarea {...common} className={cls(common.className, 'field-input--multiline')} rows={4} onChange={(e) => p.onChange(e.target.value)} />
  ) : (
    <input {...common} type="text" onChange={(e) => p.onChange(e.target.value)} />
  );
}

/**
 * A select. With `allowCustom` it is a text input over a datalist: any text goes, the options are suggestions, and
 * the empty-valued option's label (`agent default (…)`) is the placeholder. Without it, a native select; a current
 * value that is not an option shows as itself (disabled) so what you see is what validation refuses.
 */
function SelectField(p: FieldProps<'select'>) {
  const f = p.field;
  const options = optionsOf(f, p.values);
  const v = text(p.value);
  if (f.allowCustom === true) {
    const listId = `${p.id}-options`;
    return (
      <>
        <input
          {...controlAttrs(p)}
          className="field-input"
          type="text"
          list={listId}
          value={v}
          placeholder={options.find((o) => o.value === '')?.label}
          onChange={(e) => p.onChange(e.target.value)}
        />
        <datalist id={listId}>
          {options
            .filter((o) => o.value !== '')
            .map((o) => (
              <option key={o.value} value={o.value} label={o.label === o.value ? undefined : o.label} />
            ))}
        </datalist>
      </>
    );
  }
  const known = options.some((o) => o.value === v);
  return (
    <select {...controlAttrs(p)} className="field-input" value={v} onChange={(e) => p.onChange(e.target.value)}>
      {!known && (
        <option value={v} disabled>
          {v === '' ? '—' : v}
        </option>
      )}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/**
 * A path: typed (mono) or chosen with the native dialog, whose absolute path is used exactly as returned (spaces,
 * unicode). A cancelled dialog leaves the value alone; a failed one shows its error under the field.
 */
function PathField(p: FieldProps<'path'>) {
  const f = p.field;
  const v = text(p.value);
  // A dialog that fails (IPC, the dialog plugin) is this field's inline problem, never an unhandled rejection.
  const choose = async (): Promise<void> => {
    try {
      const picked =
        f.pick === 'folder' ? await p.native.pickFolder({ title: f.label, ...(isAbsolutePath(v.trim()) ? { defaultPath: v.trim() } : {}) }) : await p.native.pickFile({ title: f.label });
      if (picked !== null) p.onChange(picked);
    } catch (err) {
      p.onProblem(describeError(err));
    }
  };
  return (
    <div className="path-field">
      <input
        {...controlAttrs(p)}
        className="field-input mono"
        type="text"
        value={v}
        placeholder={placeholderOf(f.placeholder, p.values)}
        spellCheck={false}
        onChange={(e) => p.onChange(e.target.value)}
      />
      <button type="button" className="btn" onClick={() => void choose()}>
        {f.pick === 'folder' ? 'Choose folder…' : 'Choose file…'}
      </button>
    </div>
  );
}

function ChipsField(p: FieldProps<'chips'>) {
  const f = p.field;
  const value = Array.isArray(p.value) ? p.value.filter((x): x is string => typeof x === 'string') : [];
  return (
    <Chips
      options={f.options}
      value={value}
      onChange={p.onChange}
      label={f.label}
      filterable={f.options.length > CHIP_FILTER_AT}
      firstProps={{ id: p.id, ...(p.first ? { 'data-focus': 'form' } : {}) }}
    />
  );
}

type KvRow = { id: number; k: string; v: string };

/**
 * A string map as name/value rows. Enter in the last row (with a name) adds a row; elsewhere it moves to the next
 * row; in an empty last row it moves on to the next field. Backspace in an empty name removes that row (once its value is empty too). Rows with
 * a blank name are left out of the value.
 */
function KvField(p: FieldProps<'kv'>) {
  const label = p.field.label;
  const [rows, setRows] = useState<KvRow[]>(() => {
    const map = p.value !== null && typeof p.value === 'object' ? (p.value as Record<string, unknown>) : {};
    const entries = Object.entries(map).map(([k, v], i) => ({ id: i, k, v: text(v) }));
    return entries.length > 0 ? entries : [{ id: 0, k: '', v: '' }];
  });
  const nextId = useRef(rows.length);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (focus === null) return;
    inputs.current.get(focus)?.focus();
    setFocus(null);
  }, [focus]);

  const emit = (next: KvRow[]): void => {
    setRows(next);
    const map: Record<string, string> = {};
    for (const r of next) if (r.k.trim() !== '') map[r.k.trim()] = r.v;
    p.onChange(map);
  };
  const edit = (id: number, patch: Partial<KvRow>): void => emit(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const add = (): void => {
    const id = nextId.current++;
    emit([...rows, { id, k: '', v: '' }]);
    setFocus(`${id}:k`);
  };
  const remove = (i: number): void => {
    const next = rows.filter((_, j) => j !== i);
    const neighbour = next[i - 1] ?? next[0];
    emit(next.length > 0 ? next : [{ id: nextId.current++, k: '', v: '' }]);
    if (neighbour !== undefined) setFocus(i > 0 ? `${neighbour.id}:v` : `${neighbour.id}:k`);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>, i: number, part: 'k' | 'v'): void => {
    const row = rows[i];
    if (row === undefined || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key === 'Backspace' && part === 'k' && row.k === '' && row.v === '' && rows.length > 1) {
      e.preventDefault();
      remove(i);
    } else if (e.key === 'Enter') {
      const next = rows[i + 1];
      if (next !== undefined) {
        e.preventDefault();
        setFocus(`${next.id}:k`);
      } else if (row.k.trim() !== '') {
        e.preventDefault();
        add();
      }
    }
  };
  const ref = (key: string) => (el: HTMLInputElement | null) => {
    if (el === null) inputs.current.delete(key);
    else inputs.current.set(key, el);
  };

  return (
    <div className="kv" role="group" aria-label={label}>
      {rows.map((r, i) => (
        <div className="kv__row" key={r.id}>
          <input
            ref={ref(`${r.id}:k`)}
            {...(i === 0 ? controlAttrs(p) : { onBlur: p.onBlur })}
            className="field-input mono"
            type="text"
            aria-label={`${label} name ${i + 1}`}
            placeholder="name"
            spellCheck={false}
            value={r.k}
            onChange={(e) => edit(r.id, { k: e.target.value })}
            onKeyDown={(e) => onKey(e, i, 'k')}
          />
          <input
            ref={ref(`${r.id}:v`)}
            className="field-input mono"
            type="text"
            aria-label={`${label} value ${i + 1}`}
            placeholder="value"
            spellCheck={false}
            value={r.v}
            onBlur={p.onBlur}
            onChange={(e) => edit(r.id, { v: e.target.value })}
            onKeyDown={(e) => onKey(e, i, 'v')}
          />
          <button type="button" className="kv__remove dim" tabIndex={-1} aria-label={`Remove ${label} ${i + 1}`} onClick={() => remove(i)}>
            ×
          </button>
        </div>
      ))}
      <button type="button" className="link kv__add" tabIndex={-1} onClick={add}>
        + add
      </button>
    </div>
  );
}

function ToggleField(p: FieldProps<'toggle'>) {
  return (
    <label className="toggle-field">
      <input {...controlAttrs(p)} type="checkbox" checked={p.value === true} onChange={(e) => p.onChange(e.target.checked)} />
      <span>{p.field.label}</span>
    </label>
  );
}

function NumberField(p: FieldProps<'number'>) {
  const f = p.field;
  const v = typeof p.value === 'number' ? String(p.value) : text(p.value);
  return (
    <input
      {...controlAttrs(p)}
      className="field-input field-input--number"
      type="number"
      min={f.min}
      max={f.max}
      value={v}
      onChange={(e) => p.onChange(e.target.value === '' ? '' : Number(e.target.value))}
    />
  );
}

/** The control for one field, by kind. */
export function FieldControl(p: FieldProps) {
  switch (p.field.kind) {
    case 'text':
      return <TextField {...(p as FieldProps<'text'>)} />;
    case 'select':
      return <SelectField {...(p as FieldProps<'select'>)} />;
    case 'path':
      return <PathField {...(p as FieldProps<'path'>)} />;
    case 'chips':
      return <ChipsField {...(p as FieldProps<'chips'>)} />;
    case 'kv':
      return <KvField {...(p as FieldProps<'kv'>)} />;
    case 'toggle':
      return <ToggleField {...(p as FieldProps<'toggle'>)} />;
    case 'number':
      return <NumberField {...(p as FieldProps<'number'>)} />;
  }
}
