/** A form's current values by field key: strings, booleans, numbers, string arrays (chips), string maps (kv). */
export type FormValues = Record<string, unknown>;

type Option = { value: string; label: string };

/**
 * One form control. `placeholder` and `options` may depend on the other values (the agent a select is on);
 * `path` opens the native folder or file dialog; `kv` edits a string map (`help` says what the values mean).
 */
export type Field =
  | { kind: 'text'; key: string; label: string; placeholder?: string | ((v: FormValues) => string); required?: boolean; multiline?: boolean; mono?: boolean; hint?: string }
  | { kind: 'select'; key: string; label: string; options: Option[] | ((v: FormValues) => Option[]); initial?: string; allowCustom?: boolean }
  | { kind: 'path'; key: string; label: string; pick: 'folder' | 'file'; initial?: string; placeholder?: string | ((v: FormValues) => string); hint?: string }
  | { kind: 'chips'; key: string; label: string; options: Array<Option & { hint?: string }>; initial?: string[] }
  | { kind: 'kv'; key: string; label: string; help: string }
  | { kind: 'toggle'; key: string; label: string; initial?: boolean }
  | { kind: 'number'; key: string; label: string; min?: number; max?: number; initial?: number };

/**
 * A form an action opens (in the detail pane or a sheet). `when` hides a field (and drops its value) unless it holds;
 * `secondary` is a second submit button, its label passed to the submit as `values.__button`; `danger` paints the
 * submit red. `derive` runs after every edit with the new values, the key just edited and every key the user has
 * edited so far (derived writes do not count); what it returns is written over the values (the launcher's suggested
 * name, a copied agent's settings).
 */
export type FormSpec = {
  title: string;
  fields: Array<Field & { when?: (v: FormValues) => boolean }>;
  submit: string;
  secondary?: string;
  danger?: boolean;
  derive?: (values: FormValues, changed: string, edited: ReadonlySet<string>) => FormValues;
};
