import { Box, Text, useInput } from 'ink';
import { useRef, useState } from 'react';
import { wrapWords } from '../layout.js';
import { Clickable } from '../mouse/ClickRegistry.js';
import { MultilineField } from '../MultilineField.js';
import { FieldLabel, LABEL_WIDTH, TextField } from '../TextField.js';
import { ACCENT, ON_ACCENT, tone } from '../theme.js';
import { MultiField, multiHeight } from './MultiField.js';
import { type Field, type FormSpec, type FormValues, initialValue, placeholderOf, resolveValues, selectOptions, validateField, visibleFields } from './spec.js';

export type FormProps = {
  spec: FormSpec;
  /** Relative paths resolve (and `mustExist` checks run) against this. */
  cwd: string;
  /** `CODE: message` from the last failed submit; shown under the buttons. */
  error: string | null;
  /** Resolved values; the form ignores further submits until the promise settles. */
  onSubmit: (values: FormValues) => Promise<void>;
  onCancel: () => void;
  /** The user changed a value: the caller clears `error`. */
  onEdit: () => void;
  width: number;
  /**
   * The rows the form may use (the pane's height under its title). When the fields do not fit, they are windowed
   * around the focused one so the buttons and the error line always show. Unbounded when absent.
   */
  height?: number;
  color: boolean;
  focused: boolean;
};

/** The bar's hint while a form is open. */
export const FORM_HINT = 'Tab next  Enter next/submit  Esc cancel';

type Button = '#submit' | '#secondary' | '#cancel';
const PAD = ' '.repeat(LABEL_WIDTH);

/** A state whose latest value is readable at once: keystrokes can arrive faster than renders. */
function useLatest<T>(init: () => T): [{ readonly current: T }, (next: T) => void] {
  const ref = useRef<T | null>(null);
  if (ref.current === null) ref.current = init();
  const [, rerender] = useState(0);
  const set = (next: T): void => {
    ref.current = next;
    rerender((n) => n + 1);
  };
  return [ref as { readonly current: T }, set];
}

const kvRowsOf = (initial: Record<string, string> | undefined): string[] => {
  const rows = Object.entries(initial ?? {}).map(([k, v]) => `${k}=${v}`);
  return rows.length === 0 ? [''] : rows;
};
/** `KEY=VALUE` rows as a record; empty rows are skipped, a row without `=` has an empty value. */
const kvRecord = (rows: string[]): Record<string, string> =>
  Object.fromEntries(
    rows
      .filter((r) => r.trim() !== '')
      .map((r) => {
        const at = r.indexOf('=');
        return at < 0 ? [r.trim(), ''] : [r.slice(0, at).trim(), r.slice(at + 1).trim()];
      }),
  );
const kvShown = (row: string): string => {
  const at = row.indexOf('=');
  return at < 0 ? row : `${row.slice(0, at)} = ${row.slice(at + 1)}`;
};

/** A locked field's value as one line of text. */
function lockedText(f: Field, v: unknown): string {
  switch (f.kind) {
    case 'text':
    case 'path':
      return String(v ?? '').replace(/\n/g, ' ');
    case 'select':
      return f.options.find((o) => o.value === v)?.label ?? String(v ?? '');
    case 'confirm':
      return v === true ? '[x]' : '[ ]';
    case 'kv':
      return Object.entries((v ?? {}) as Record<string, string>)
        .map(([k, x]) => `${k} = ${x}`)
        .join(', ');
    case 'multi':
      return Array.isArray(v) && v.length > 0 ? v.join(', ') : 'none';
  }
}

/**
 * The options a select row shows in `room` columns: all of them when they fit, else a window around the chosen one
 * (growing right first), with `…` marking a cut end.
 */
export function optionWindow(labels: string[], chosen: number, room: number): { from: number; to: number } {
  const cell = (i: number, from: number): number => (i === from ? 0 : 2) + 2 + [...(labels[i] ?? '')].length;
  const width = (from: number, to: number): number => {
    let w = from > 0 ? 2 : 0;
    for (let i = from; i <= to; i++) w += cell(i, from);
    return w + (to < labels.length - 1 ? 2 : 0);
  };
  let from = Math.max(0, chosen);
  let to = from;
  for (;;) {
    if (to < labels.length - 1 && width(from, to + 1) <= room) to++;
    else if (from > 0 && width(from - 1, to) <= room) from--;
    else return { from, to };
  }
}

/** The lines `text` takes after a label in a pane `width` wide (word-wrapped, as Ink wraps it). */
const wrappedLines = (text: string, width: number): number => Math.max(1, wrapWords(`${'x'.repeat(LABEL_WIDTH - 1)} ${text}`, Math.max(1, width), Number.MAX_SAFE_INTEGER).length);

/** The lines a row of buttons `widths` wide takes in `width` columns, one column apart, wrapping. */
function buttonLines(widths: number[], width: number): number {
  let lines = 1;
  let used = 0;
  for (const w of widths) {
    if (used > 0 && used + 1 + w > width) {
      lines++;
      used = w;
    } else used += (used > 0 ? 1 : 0) + w;
  }
  return lines;
}

/**
 * The slice `[from, to)` of fields `heights` tall that fits in `budget` lines around field `anchor`: all of them
 * when they fit; else the anchor, then the fields before it while they fit, then those after it.
 */
export function fieldWindow(heights: number[], anchor: number, budget: number): { from: number; to: number } {
  const total = heights.reduce((n, h) => n + h, 0);
  if (total <= budget || heights.length === 0) return { from: 0, to: heights.length };
  const at = Math.max(0, Math.min(anchor, heights.length - 1));
  let from = at;
  let to = at + 1;
  let used = heights[at] ?? 1;
  while (from > 0 && used + (heights[from - 1] ?? 1) <= budget) used += heights[--from] ?? 1;
  while (to < heights.length && used + (heights[to] ?? 1) <= budget) used += heights[to++] ?? 1;
  return { from, to };
}

/**
 * A declarative form (§4.5) in the detail pane. Tab / Shift-Tab move across the visible fields and the buttons;
 * Enter moves to the next field, and submits on the last field or the primary button; Esc cancels. Values survive a
 * failed submit. Owns every key but Ctrl-C while `focused`. Given a `height`, the fields are windowed around the focus
 * (an unfocused multi field is one summary line) so the buttons and the error line stay visible.
 */
export function Form({ spec, cwd, error, onSubmit, onCancel, onEdit, width, height, color, focused }: FormProps) {
  const [values, setValues] = useLatest<FormValues>(() => Object.fromEntries(spec.fields.map((f) => [f.key, initialValue(f)])));
  const [kv, setKv] = useLatest<Record<string, string[]>>(() =>
    Object.fromEntries(spec.fields.flatMap((f) => (f.kind === 'kv' ? [[f.key, kvRowsOf(f.initial)]] : []))),
  );
  const [kvAt, setKvAt] = useLatest(() => 0);
  const [at, setAt] = useLatest<string>(() => {
    const shown = visibleFields(spec, values.current);
    const open = shown.filter((f) => f.locked !== true);
    return (open.find((f) => f.kind === 'text' && f.required === true) ?? open[0])?.key ?? '#submit';
  });
  const [invalid, setInvalid] = useState<{ key: string; message: string } | null>(null);
  const busy = useRef(false);
  /** The keys the user has edited (`derive` leaves them alone). */
  const touched = useRef(new Set<string>());

  const fields = (): Field[] => visibleFields(spec, values.current);
  const locked = (id: string): boolean => spec.fields.some((f) => f.key === id && f.locked === true);
  /** Every place focus can be, locked fields included (so Tab from one still moves on in order). */
  const places = (): string[] => [...fields().map((f) => f.key), '#submit', ...(spec.secondary === undefined ? [] : ['#secondary']), '#cancel'];
  const focusOn = (id: string): void => {
    const f = spec.fields.find((x) => x.key === id);
    if (f?.kind === 'kv') setKvAt((kv.current[id]?.length ?? 1) - 1);
    setAt(id);
  };
  /** The next (or previous) unlocked place from where focus is. */
  const move = (delta: number): void => {
    const s = places();
    let i = Math.max(0, s.indexOf(at.current));
    for (let n = 0; n < s.length; n++) {
      i = (i + delta + s.length) % s.length;
      const id = s[i];
      if (id !== undefined && !locked(id)) return focusOn(id);
    }
  };

  const set = (key: string, value: unknown): void => {
    touched.current.add(key);
    let next: FormValues = { ...values.current, [key]: value };
    const derived = spec.derive?.(next, key, touched.current);
    if (derived !== undefined) {
      const writable = Object.entries(derived).filter(([k]) => !locked(k));
      next = { ...next, ...Object.fromEntries(writable) };
      // A derived kv value replaces that field's rows.
      const kvKeys = writable.filter(([k]) => spec.fields.some((f) => f.key === k && f.kind === 'kv'));
      if (kvKeys.length > 0) setKv({ ...kv.current, ...Object.fromEntries(kvKeys.map(([k, v]) => [k, kvRowsOf(v as Record<string, string>)])) });
    }
    setValues(next);
    setInvalid(null);
    onEdit();
  };
  const setRows = (key: string, rows: string[]): void => {
    setKv({ ...kv.current, [key]: rows });
    set(key, kvRecord(rows));
  };

  const submit = (button?: string): void => {
    if (busy.current) return;
    const raw = values.current;
    for (const f of fields()) {
      const message = validateField(f, raw[f.key], cwd, raw);
      if (message !== null) {
        setInvalid({ key: f.key, message });
        return focusOn(f.key);
      }
    }
    busy.current = true;
    void onSubmit(resolveValues(spec, button === undefined ? raw : { ...raw, __button: button }, cwd)).finally(() => {
      busy.current = false;
    });
  };
  /** Enter in a field: the next unlocked field, or submit from the last one. */
  const next = (): void => {
    const shown = fields();
    const i = shown.findIndex((f) => f.key === at.current);
    const after = shown.slice(i + 1).find((f) => f.locked !== true);
    if (after === undefined) submit();
    else focusOn(after.key);
  };

  /** A click on a button: what Enter on it does. */
  const press = (id: Button): void => {
    focusOn(id);
    if (id === '#cancel') return onCancel();
    submit(id === '#secondary' ? spec.secondary?.value : undefined);
  };
  /** A click on a field focuses it (a locked one stays where it is). */
  const clickField = (f: Field): void => {
    if (f.locked !== true) focusOn(f.key);
  };

  const kvKey = (f: Field, input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]): void => {
    const rows = kv.current[f.key] ?? [''];
    const r = Math.min(kvAt.current, rows.length - 1);
    const row = rows[r] ?? '';
    if (key.return) {
      if (r === rows.length - 1 && row.trim() !== '') {
        setRows(f.key, [...rows, '']);
        return setKvAt(r + 1);
      }
      return r < rows.length - 1 ? setKvAt(r + 1) : next();
    }
    if (key.upArrow) return setKvAt(Math.max(0, r - 1));
    if (key.downArrow) return setKvAt(Math.min(rows.length - 1, r + 1));
    if (key.backspace || key.delete) {
      if (row !== '') return setRows(f.key, rows.map((x, i) => (i === r ? x.slice(0, -1) : x)));
      if (rows.length === 1) return;
      setRows(f.key, rows.filter((_, i) => i !== r));
      return setKvAt(Math.max(0, r - 1));
    }
    if (key.meta || key.escape || key.leftArrow || key.rightArrow || input === '') return;
    setRows(f.key, rows.map((x, i) => (i === r ? x + input : x)));
  };

  useInput(
    (input, key) => {
      // Ctrl-C belongs to the app; Ctrl-J is the multi-line field's newline.
      if (key.ctrl) return;
      if (key.escape) return onCancel();
      if (key.tab) return move(key.shift ? -1 : 1);
      const id = at.current;
      if (id === '#submit' || id === '#secondary' || id === '#cancel') {
        if (key.leftArrow) return move(-1);
        if (key.rightArrow) return move(1);
        if (!key.return) return;
        if (id === '#cancel') return onCancel();
        return submit(id === '#secondary' ? spec.secondary?.value : undefined);
      }
      const f = fields().find((x) => x.key === id);
      if (f === undefined) return;
      // Locked after focus reached it (the spec changed under it): Enter moves on, nothing edits it.
      if (f.locked === true) return key.return ? next() : undefined;
      switch (f.kind) {
        case 'text':
        case 'path':
          return; // the input handles its keys; Enter arrives through its onSubmit
        case 'select': {
          if (key.return) return next();
          const step = key.leftArrow ? -1 : key.rightArrow || input === ' ' ? 1 : 0;
          const options = selectOptions(f, values.current);
          if (step === 0 || options.length === 0) return;
          const i = Math.max(0, options.findIndex((o) => o.value === values.current[f.key]));
          return set(f.key, options[(i + step + options.length) % options.length]?.value);
        }
        case 'confirm':
          if (key.return) return next();
          if (input === ' ') set(f.key, values.current[f.key] !== true);
          return;
        case 'kv':
          return kvKey(f, input, key);
        case 'multi':
          // MultiField handles ←/→, Space and the filter.
          if (key.return) next();
          return;
      }
    },
    { isActive: focused },
  );

  const fieldRow = (f: Field) => {
    const focus = focused && at.current === f.key;
    const v = values.current[f.key];
    const label = <FieldLabel label={f.label} focus={focus} color={color} />;
    if (f.locked === true) {
      return (
        <Text>
          {label}
          <Text {...tone(color, 'muted')}>{lockedText(f, v)}</Text>
        </Text>
      );
    }
    // The single-line inputs remount when focus arrives, so the cursor starts at the end of a value set meanwhile
    // (a derived one) rather than where the input last left it.
    const textInput = (placeholder: string) => (
      <TextField
        key={focus ? 'focused' : 'idle'}
        label={f.label}
        value={String(v ?? '')}
        onChange={(x) => set(f.key, x)}
        onSubmit={next}
        placeholder={placeholder}
        focus={focus}
        color={color}
      />
    );
    switch (f.kind) {
      case 'text':
        return f.multiline === true ? (
          <MultilineField label={f.label} value={String(v ?? '')} onChange={(x) => set(f.key, x)} onSubmit={next} focus={focus} color={color} />
        ) : (
          textInput(placeholderOf(f, values.current))
        );
      case 'path':
        return textInput(placeholderOf(f, values.current));
      case 'select': {
        const options = selectOptions(f, values.current);
        const chosen = options.findIndex((o) => o.value === v);
        const { from, to } = optionWindow(
          options.map((o) => o.label),
          Math.max(0, chosen),
          width - LABEL_WIDTH,
        );
        // A click on an option chooses it.
        return (
          <Box>
            {label}
            {options.length === 0 ? <Text {...tone(color, 'dim')}>none</Text> : null}
            {from > 0 ? <Text {...tone(color, 'dim')}>… </Text> : null}
            {options.slice(from, to + 1).map((o, i) => (
              <Box key={o.value} flexShrink={0}>
                <Text>{i === 0 ? '' : '  '}</Text>
                <Clickable
                  id={`form:${f.key}:${o.value}`}
                  flexShrink={0}
                  onClick={() => {
                    focusOn(f.key);
                    if (values.current[f.key] !== o.value) set(f.key, o.value);
                  }}
                >
                  <Text {...(o.value === v ? tone(color, focus ? 'accent' : 'text') : tone(color, 'muted'))}>{`${o.value === v ? '●' : '○'} ${o.label}`}</Text>
                </Clickable>
              </Box>
            ))}
            {to < options.length - 1 ? <Text {...tone(color, 'dim')}> …</Text> : null}
          </Box>
        );
      }
      case 'confirm':
        // A click on the box toggles it.
        return (
          <Box>
            {label}
            <Clickable
              id={`form:${f.key}:box`}
              flexShrink={0}
              onClick={() => {
                focusOn(f.key);
                set(f.key, values.current[f.key] !== true);
              }}
            >
              <Text {...tone(color, focus ? 'accent' : 'text')}>{v === true ? '[x]' : '[ ]'}</Text>
            </Clickable>
          </Box>
        );
      case 'kv': {
        const rows = kv.current[f.key] ?? [''];
        const r = Math.min(kvAt.current, rows.length - 1);
        return (
          <Box flexDirection="column">
            {rows.map((row, i) => {
              const here = focus && i === r;
              return (
                <Text key={`${i}:${row}`}>
                  {i === 0 ? label : PAD}
                  {kvShown(row)}
                  {here ? '▏' : ''}
                  {row === '' && rows.length === 1 ? <Text {...tone(color, 'dim')}>{here ? 'KEY = ENV_VAR' : 'none'}</Text> : null}
                </Text>
              );
            })}
          </Box>
        );
      }
      case 'multi':
        return (
          <MultiField
            label={f.label}
            options={f.options}
            value={Array.isArray(v) ? (v as string[]) : []}
            onChange={(x) => set(f.key, x)}
            onFocus={() => focusOn(f.key)}
            focus={focus}
            width={width}
            color={color}
            collapsed
          />
        );
    }
  };

  const button = (id: Button, text: string, primary: boolean) => {
    const focus = focused && at.current === id;
    const style = !color ? {} : primary ? { backgroundColor: ACCENT, color: ON_ACCENT, bold: true } : tone(color, focus ? 'accent' : 'muted', focus ? { bold: true } : {});
    return (
      <Clickable key={id} id={`form:${id}`} flexShrink={0} onClick={() => press(id)}>
        <Text>
          <Text {...tone(color, 'accent')}>{focus ? '›' : ' '}</Text>
          <Text {...style} {...(color && focus ? { underline: true } : {})}>{`[ ${text} ]`}</Text>
        </Text>
      </Clickable>
    );
  };

  /** The lines field `f` takes now (an estimate where Ink wraps text; the window's box clips any excess). */
  const heightOf = (f: Field): number => {
    const focus = focused && at.current === f.key;
    const v = values.current[f.key];
    const extra = (focus && f.help !== undefined ? 1 : 0) + (invalid?.key === f.key ? 1 : 0);
    if (f.locked === true) return wrappedLines(lockedText(f, v), width) + extra;
    switch (f.kind) {
      case 'text':
      case 'path': {
        const text = String(v ?? '');
        if (f.kind === 'text' && f.multiline === true) {
          return (focus ? `${text}▏` : text).split('\n').reduce((n, line) => n + wrappedLines(line, width), 0) + extra;
        }
        return wrappedLines(`${text === '' ? placeholderOf(f, values.current) : text} `, width) + extra;
      }
      case 'kv':
        return (kv.current[f.key] ?? ['']).length + extra;
      case 'multi':
        return (focus ? multiHeight(f.options, Array.isArray(v) ? (v as string[]) : [], width) : 1) + extra;
      case 'select':
      case 'confirm':
        return 1 + extra;
    }
  };

  const labels = [spec.submit, ...(spec.secondary === undefined ? [] : [spec.secondary.label]), 'Cancel'];
  // The blank line, the button row (it wraps when narrow) and the error under it are always shown.
  const reserved = 1 + buttonLines(labels.map((l) => [...l].length + 5), width) + (error === null ? 0 : wrapWords(error, Math.max(1, width), Number.MAX_SAFE_INTEGER).length);
  const shown = fields();
  const budget = height === undefined ? Number.POSITIVE_INFINITY : Math.max(1, height - reserved);
  const focusAt = shown.findIndex((f) => f.key === at.current);
  // On a button, the window ends at the last field.
  const { from, to } = fieldWindow(shown.map(heightOf), focusAt < 0 ? shown.length - 1 : focusAt, budget);
  const windowed = from > 0 || to < shown.length;

  return (
    <Box flexDirection="column" width={width}>
      <Box flexDirection="column" flexShrink={0} {...(windowed ? { height: budget, overflow: 'hidden' as const } : {})}>
        {shown.slice(from, to).map((f) => (
          <Clickable key={f.key} id={`form:${f.key}`} onClick={() => clickField(f)} flexDirection="column" flexShrink={0}>
            {fieldRow(f)}
            {focused && at.current === f.key && f.help !== undefined ? <Text {...tone(color, 'dim')}>{`${PAD}${f.help}`}</Text> : null}
            {invalid?.key === f.key ? <Text {...tone(color, 'danger')}>{`${PAD}${invalid.message}`}</Text> : null}
          </Clickable>
        ))}
      </Box>
      <Text> </Text>
      <Box columnGap={1} flexWrap="wrap" flexShrink={0}>
        {button('#submit', spec.submit, true)}
        {spec.secondary === undefined ? null : button('#secondary', spec.secondary.label, false)}
        {button('#cancel', 'Cancel', false)}
      </Box>
      {error === null ? null : <Text {...tone(color, 'danger')}>{error}</Text>}
    </Box>
  );
}
