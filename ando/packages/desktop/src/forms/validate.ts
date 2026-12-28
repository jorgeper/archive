import { isAbsolutePath } from '../actions/common.js';
import type { Field, FormSpec, FormValues } from './spec.js';

export type SpecField = FormSpec['fields'][number];
export type Option = { value: string; label: string };

export const REQUIRED = 'required';
export const NOT_ABSOLUTE = 'must be an absolute path';
export const NOT_AN_OPTION = 'not one of the options';
export const NOT_A_NUMBER = 'must be a number';

/** The fields whose `when` holds for `values` (a field without one always shows). */
export const visibleFields = (spec: FormSpec, values: FormValues): SpecField[] => spec.fields.filter((f) => f.when?.(values) ?? true);

/** A select's options for the current values. */
export const optionsOf = (f: Extract<Field, { kind: 'select' }>, values: FormValues): Option[] => (typeof f.options === 'function' ? f.options(values) : f.options);

/** A placeholder for the current values. */
export const placeholderOf = (p: string | ((v: FormValues) => string) | undefined, values: FormValues): string | undefined => (typeof p === 'function' ? p(values) : p);

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Each field's starting value: its `initial`, else empty (`''`, `[]`, `{}`, `false`; a number without one is `''`,
 * which leaves it unset). A select without `initial` starts on its first option; option functions see the values
 * of the fields before them.
 */
export function initialValues(spec: FormSpec): FormValues {
  const out: FormValues = {};
  for (const f of spec.fields) {
    switch (f.kind) {
      case 'text':
        out[f.key] = '';
        break;
      case 'select':
        out[f.key] = f.initial ?? optionsOf(f, out)[0]?.value ?? '';
        break;
      case 'path':
        out[f.key] = f.initial ?? '';
        break;
      case 'chips':
        out[f.key] = [...(f.initial ?? [])];
        break;
      case 'kv':
        out[f.key] = {};
        break;
      case 'toggle':
        out[f.key] = f.initial ?? false;
        break;
      case 'number':
        out[f.key] = f.initial ?? '';
        break;
    }
  }
  return out;
}

/** One field's problem, or null. */
function check(f: SpecField, values: FormValues): string | null {
  const v = values[f.key];
  switch (f.kind) {
    case 'text':
      return f.required === true && text(v).trim() === '' ? REQUIRED : null;
    case 'path': {
      // The app has no cwd: a relative path could only resolve against the supervisor's, so it never leaves the form.
      const p = text(v).trim();
      return p !== '' && !isAbsolutePath(p) ? NOT_ABSOLUTE : null;
    }
    case 'select':
      return f.allowCustom !== true && !optionsOf(f, values).some((o) => o.value === text(v)) ? NOT_AN_OPTION : null;
    case 'number': {
      if (v === '' || v === undefined || v === null) return null;
      if (typeof v !== 'number' || !Number.isFinite(v)) return NOT_A_NUMBER;
      if (f.min !== undefined && v < f.min) return `must be at least ${f.min}`;
      if (f.max !== undefined && v > f.max) return `must be at most ${f.max}`;
      return null;
    }
    default:
      return null;
  }
}

/**
 * The visible fields' problems by key: a required text left blank is `required`; a non-empty path that is not
 * absolute (POSIX `/…`, Windows `C:\…` or `C:/…`, UNC `\\host\…`) is `must be an absolute path`; a number outside
 * `min`/`max`; a select without `allowCustom` whose value is not one of its options. Empty: the form may submit.
 */
export function validate(spec: FormSpec, values: FormValues): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of visibleFields(spec, values)) {
    const problem = check(f, values);
    if (problem !== null) out[f.key] = problem;
  }
  return out;
}

/** What the form submits: the visible fields' values only (a field hidden by `when` drops its value). */
export function submittedValues(spec: FormSpec, values: FormValues): FormValues {
  const out: FormValues = {};
  for (const f of visibleFields(spec, values)) out[f.key] = values[f.key];
  return out;
}
