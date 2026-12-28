import { Box, Text, useInput } from 'ink';
import { useEffect, useRef, useState } from 'react';
import { clip } from '../layout.js';
import { Clickable } from '../mouse/ClickRegistry.js';
import { FieldLabel, LABEL_WIDTH } from '../TextField.js';
import { ACCENT, ON_ACCENT, tone } from '../theme.js';

export type MultiFieldProps = {
  label: string;
  options: Array<{ value: string; label: string; hint?: string }>;
  value: string[];
  onChange: (v: string[]) => void;
  /** A click on a chip asks for the focus (and toggles the chip). */
  onFocus?: () => void;
  focus: boolean;
  width: number;
  color: boolean;
  /** Unfocused, one summary line (`N of M · chosen, …`, clipped) instead of the chips: the form's compact view. */
  collapsed?: boolean;
};

type Option = MultiFieldProps['options'][number];
const PAD = ' '.repeat(LABEL_WIDTH);

/** A chip's text: the cursor marker, then `✓ name` when on or `  name` when off (readable without colour). */
const chipText = (o: Option, on: boolean, here: boolean): string => `${here ? '›' : ' '}${on ? '✓' : ' '} ${o.label}`;

/** The options plus any chosen value with no option (shown as a chip so it can be turned off). */
const allOptions = (options: Option[], value: string[]): Option[] => [
  ...options,
  ...value.filter((v) => !options.some((o) => o.value === v)).map((v) => ({ value: v, label: v })),
];

/** `list`'s chips packed into lines of `room` columns, the first line starting `head` columns in. */
function packChips(list: Option[], room: number, head: number): Array<Array<{ o: Option; i: number }>> {
  const lines: Array<Array<{ o: Option; i: number }>> = [[]];
  let used = head;
  list.forEach((o, i) => {
    const w = chipText(o, false, false).length + 1;
    const line = lines[lines.length - 1] as Array<{ o: Option; i: number }>;
    if (line.length > 0 && used + w > room) {
      lines.push([{ o, i }]);
      used = w;
    } else {
      line.push({ o, i });
      used += w;
    }
  });
  return lines;
}

const roomOf = (width: number): number => Math.max(10, width - LABEL_WIDTH);

/** The lines a focused field `width` wide takes with no filter: its chip lines, and one for a hint when any has one. */
export function multiHeight(options: Option[], value: string[], width: number): number {
  const all = allOptions(options, value);
  return packChips(all, roomOf(width), 0).length + (all.some((o) => o.hint !== undefined && o.hint !== '') ? 1 : 0);
}

/** The collapsed line's text: `N of M`, then ` · ` and the chosen labels (`none` without options or choices). */
export function multiSummary(options: Option[], value: string[]): string {
  const all = allOptions(options, value);
  if (all.length === 0) return 'none';
  const chosen = all.filter((o) => value.includes(o.value)).map((o) => o.label);
  return `${chosen.length} of ${all.length}${chosen.length === 0 ? '' : ` · ${chosen.join(', ')}`}`;
}

/**
 * Toggle chips (§4.11): ←/→ move, Space toggles, printable characters filter the chips (the filter is shown after the
 * label, Backspace edits it); Tab and Enter belong to the form. A chosen value with no option (a copied agent's
 * skill that is not registered) still shows as a chip, so it can be turned off. The filter clears when focus leaves.
 */
export function MultiField({ label, options, value, onChange, onFocus, focus, width, color, collapsed = false }: MultiFieldProps) {
  // Keystrokes can arrive faster than renders: edits build on the latest value, filter and cursor.
  const latest = useRef(value);
  latest.current = value;
  const filter = useRef('');
  const cursor = useRef(0);
  const [, rerender] = useState(0);
  const refresh = (): void => rerender((n) => n + 1);

  useEffect(() => {
    if (focus) return;
    filter.current = '';
    cursor.current = 0;
    refresh();
  }, [focus]);

  const all = (): Option[] => allOptions(options, latest.current);
  const shown = (): Option[] => {
    const f = filter.current;
    return f === '' ? all() : all().filter((o) => o.label.toLowerCase().includes(f) || o.value.toLowerCase().includes(f));
  };
  const at = (list: Option[]): number => Math.max(0, Math.min(cursor.current, list.length - 1));

  const toggle = (o: Option): void => {
    const next = latest.current.includes(o.value) ? latest.current.filter((v) => v !== o.value) : [...latest.current, o.value];
    latest.current = next;
    onChange(next);
  };

  useInput(
    (input, key) => {
      const list = shown();
      if (key.leftArrow || key.rightArrow) {
        cursor.current = Math.max(0, Math.min(list.length - 1, at(list) + (key.leftArrow ? -1 : 1)));
        return refresh();
      }
      if (key.backspace || key.delete) {
        filter.current = filter.current.slice(0, -1);
        cursor.current = 0;
        return refresh();
      }
      if (input === ' ') {
        const o = list[at(list)];
        if (o === undefined) return;
        return toggle(o);
      }
      if (key.ctrl || key.meta || key.escape || key.tab || key.return || key.upArrow || key.downArrow) return;
      const typed = input.replace(/\s/g, '').toLowerCase();
      if (typed === '') return;
      filter.current += typed;
      cursor.current = 0;
      refresh();
    },
    { isActive: focus },
  );

  const room = roomOf(width);
  if (collapsed && !focus) {
    return (
      <Box>
        <FieldLabel label={label} focus={false} color={color} />
        <Text {...tone(color, latest.current.length === 0 ? 'dim' : 'text')}>{clip(multiSummary(options, latest.current), room)}</Text>
      </Box>
    );
  }
  const list = shown();
  const here = at(list);
  const head = filter.current === '' ? '' : `/${filter.current} `;
  // Chips packed into lines of the room right of the label (the first line also holds the filter).
  const lines = packChips(list, room, head.length);

  const chip = (o: Option, i: number) => {
    const on = latest.current.includes(o.value);
    const cur = focus && i === here;
    const text = chipText(o, on, cur);
    const marker = text.slice(0, 1);
    const body = text.slice(1);
    const style = !color ? {} : on ? { backgroundColor: ACCENT, color: ON_ACCENT, ...(cur ? { bold: true, underline: true } : {}) } : tone(color, cur ? 'text' : 'muted', cur ? { underline: true } : {});
    return (
      <Box key={o.value} flexShrink={0}>
        <Clickable
          id={`chip:${o.value}`}
          flexShrink={0}
          onClick={() => {
            cursor.current = i;
            onFocus?.();
            toggle(o);
          }}
          // Two quick clicks toggle twice.
          onDoubleClick={() => toggle(o)}
        >
          <Text>
            <Text {...tone(color, 'accent')}>{marker}</Text>
            <Text {...style}>{body}</Text>
          </Text>
        </Clickable>
        <Text> </Text>
      </Box>
    );
  };

  const empty = options.length === 0 && latest.current.length === 0 ? 'none' : list.length === 0 ? 'no match' : null;
  const hint = focus ? list[here]?.hint : undefined;
  return (
    <Box flexDirection="column">
      {lines.map((line, n) => (
        <Box key={n === 0 ? 'first' : `${n}:${line[0]?.o.value ?? ''}`}>
          {n === 0 ? <FieldLabel label={label} focus={focus} color={color} /> : <Text>{PAD}</Text>}
          {n === 0 && head !== '' ? <Text {...tone(color, 'text')}>{head}</Text> : null}
          {n === 0 && empty !== null ? <Text {...tone(color, 'dim')}>{empty}</Text> : null}
          {line.map(({ o, i }) => chip(o, i))}
        </Box>
      ))}
      {hint === undefined || hint === '' ? null : <Text {...tone(color, 'dim')}>{`${PAD}${clip(hint, room)}`}</Text>}
    </Box>
  );
}
