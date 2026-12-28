import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** The declarative form types (§4.5): an action's `form` describes its fields; `Form` renders and validates them. */
export type FormValues = Record<string, unknown>;

/** A placeholder may depend on the form's current raw values (the new-session form's follow its agent select). */
export type Placeholder = string | ((values: FormValues) => string);

/** `locked`: shown with its value but not editable and skipped by Tab (the launcher's agent fields after a create). */
export type Field = { key: string; label: string; when?: (values: FormValues) => boolean; help?: string; locked?: boolean } & (
  | { kind: 'text'; placeholder?: Placeholder; required?: boolean; multiline?: boolean; initial?: string }
  /** `optionsFor`: the choices for the current raw values, when they depend on another field (else `options`). */
  | {
      kind: 'select';
      options: Array<{ value: string; label: string }>;
      optionsFor?: (values: FormValues) => Array<{ value: string; label: string }>;
      initial?: string;
    }
  | { kind: 'path'; initial?: string; mustExist?: boolean; placeholder?: Placeholder }
  /** `KEY = ENV_VAR` rows; resolved to `Record<string, { from_env }>`. */
  | { kind: 'kv'; initial?: Record<string, string> }
  | { kind: 'confirm'; initial?: boolean }
  /** Toggle chips (`MultiField`); the value is the chosen options' values. */
  | { kind: 'multi'; options: Array<{ value: string; label: string; hint?: string }>; initial?: string[] }
);

/**
 * Dependent fields: called after every edit with the raw values (the edit applied), the edited key, and the keys the
 * user has edited so far. What it returns is merged into the values; those keys are not marked touched, so a later
 * call may write them again. Locked fields are never written.
 */
export type Derive = (values: FormValues, changedKey: string, touched: ReadonlySet<string>) => Partial<FormValues> | undefined;

/** `secondary` is a second submit button: it submits with `values.__button = secondary.value`. */
export type FormSpec = { title: string; fields: Field[]; submit: string; secondary?: { label: string; value: string }; derive?: Derive };

/** The value a field starts with. */
export function initialValue(f: Field): unknown {
  switch (f.kind) {
    case 'text':
    case 'path':
      return f.initial ?? '';
    case 'select':
      return f.initial ?? f.options[0]?.value;
    case 'kv':
      return f.initial ?? {};
    case 'confirm':
      return f.initial ?? false;
    case 'multi':
      return f.initial ?? [];
  }
}

/** The fields shown for `values`: those without a `when`, or whose `when` holds. */
export function visibleFields(spec: FormSpec, values: FormValues): Field[] {
  return spec.fields.filter((f) => f.when === undefined || f.when(values));
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A path field's value as an absolute path: a leading `~` or `~/` is the home directory, the rest resolves against `cwd`. */
function resolvePath(p: string, cwd: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return path.join(homedir(), p.slice(2));
  return path.resolve(cwd, p);
}

/** A text or path field's placeholder for the current raw `values` (`''` for other kinds or none). */
export function placeholderOf(f: Field, values: FormValues): string {
  if (f.kind !== 'text' && f.kind !== 'path') return '';
  return typeof f.placeholder === 'function' ? f.placeholder(values) : (f.placeholder ?? '');
}

/** A select field's choices for the current raw `values`. */
export function selectOptions(f: Extract<Field, { kind: 'select' }>, values: FormValues): Array<{ value: string; label: string }> {
  return f.optionsFor?.(values) ?? f.options;
}

/**
 * The client-side check of one field's raw value: `required` text, a `mustExist` path, every kv row keyed and named,
 * a select on one of its choices (for `values`, when its choices depend on them).
 */
export function validateField(f: Field, value: unknown, cwd: string, values: FormValues = {}): string | null {
  switch (f.kind) {
    case 'text':
      return f.required === true && str(value).trim() === '' ? `${f.label} is required` : null;
    case 'path': {
      const p = str(value).trim();
      return f.mustExist === true && p !== '' && !existsSync(resolvePath(p, cwd)) ? 'no such directory' : null;
    }
    case 'select':
      return selectOptions(f, values).some((o) => o.value === value) ? null : `${f.label} is required`;
    case 'kv': {
      const rows = (value ?? {}) as Record<string, string>;
      if (Object.keys(rows).some((k) => k.trim() === '')) return 'env rows need a KEY';
      const unnamed = Object.keys(rows).find((k) => str(rows[k]).trim() === '');
      return unnamed === undefined ? null : `${unnamed} needs an env var name`;
    }
    case 'confirm':
    case 'multi':
      return null;
  }
}

/**
 * What the action's `run` receives: hidden fields dropped, paths resolved against `cwd` with a leading `~` expanded
 * (an empty path is left out), kv rows shaped as `{ KEY: { from_env: VALUE } }`.
 */
export function resolveValues(spec: FormSpec, raw: FormValues, cwd: string): FormValues {
  const out: FormValues = {};
  for (const f of visibleFields(spec, raw)) {
    const v = raw[f.key];
    if (f.kind === 'path') {
      const p = str(v).trim();
      if (p !== '') out[f.key] = resolvePath(p, cwd);
    } else if (f.kind === 'kv') {
      const rows = (v ?? {}) as Record<string, string>;
      out[f.key] = Object.fromEntries(Object.entries(rows).map(([k, envVar]) => [k, { from_env: envVar.trim() }]));
    } else out[f.key] = v;
  }
  if (raw['__button'] !== undefined) out['__button'] = raw['__button'];
  return out;
}
