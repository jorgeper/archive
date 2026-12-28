import { Text } from 'ink';
import { Clickable } from './mouse/ClickRegistry.js';
import { tone, SELECTION, SURFACE, type Token } from './theme.js';

export type SidebarSegment = { text: string; token?: Token; bold?: boolean };
/** One list entry of one or two lines, each a run of styled segments. */
export type SidebarRow = { id: string; lines: SidebarSegment[][]; dim?: boolean };

export type SidebarProps = {
  /** The pane label; shown in small caps (upper case) with `count`. */
  title: string;
  count: number;
  subtitle?: string;
  rows: SidebarRow[];
  selected: string | null;
  focused: boolean;
  height: number;
  width: number;
  color: boolean;
  /** Faded behind an open popup. */
  dimmed?: boolean;
  /** A click on a row (its whole box, both lines), by row id. */
  onRowClick?: (id: string) => void;
  /** A double-click or right-click on a row: open its menu. */
  onRowActivate?: (id: string) => void;
  /** The wheel over the list. */
  onWheel?: (dy: number) => void;
  /** A click on the pane off the rows. */
  onFocus?: () => void;
};

/** The columns a row's line may use in a sidebar `width` wide: less the right gutter and the two-cell `› ` marker. */
export const rowWidth = (width: number): number => Math.max(1, width - 1) - 2;

/** The visible slice of `rows` that fits in `size` lines, scrolled so the selected row is whole inside it. */
function windowOf(rows: SidebarRow[], selected: string | null, size: number): SidebarRow[] {
  if (rows.length === 0 || size <= 0) return [];
  const lines = (i: number): number => Math.max(1, rows[i]?.lines.length ?? 1);
  const at = Math.max(0, rows.findIndex((r) => r.id === selected));
  let start = at;
  let end = at + 1;
  let used = lines(at);
  while (start > 0 && used + lines(start - 1) <= size) used += lines(--start);
  while (end < rows.length && used + lines(end) <= size) used += lines(end++);
  return rows.slice(start, end);
}

/** The line (0 = the title) the selected row starts on in a sidebar `height` lines tall, or null when it is not shown. */
export function selectedLine(rows: SidebarRow[], selected: string | null, height: number): number | null {
  const visible = windowOf(rows, selected, Math.max(0, height - 1));
  const at = visible.findIndex((r) => r.id === selected);
  return at < 0 ? null : 1 + visible.slice(0, at).reduce((n, r) => n + Math.max(1, r.lines.length), 0);
}

/** `segments` cut to `width` columns in total, the last kept segment ending in an ellipsis. */
function clipSegments(segments: SidebarSegment[], width: number): SidebarSegment[] {
  const out: SidebarSegment[] = [];
  let left = Math.max(0, width);
  const total = segments.reduce((n, s) => n + [...s.text].length, 0);
  if (total <= left) return segments;
  left = Math.max(0, left - 1);
  for (const s of segments) {
    const chars = [...s.text];
    if (chars.length >= left) {
      out.push({ ...s, text: `${chars.slice(0, left).join('')}…` });
      return out;
    }
    out.push(s);
    left -= chars.length;
  }
  return out;
}

/**
 * A borderless list on the tinted surface: a small-caps `TITLE  count` line (accent when focused, `› ` before it
 * without colour), then the rows; the selected row has a `›` marker and, while focused, the selection background.
 */
export function Sidebar({ title, count, subtitle, rows, selected, focused, height, width, color, dimmed = false, onRowClick, onRowActivate, onWheel, onFocus }: SidebarProps) {
  const inner = Math.max(1, width - 1);
  const visible = windowOf(rows, selected, Math.max(0, height - 1));
  const heading = `${!color && focused ? '› ' : ''}${title.toUpperCase()}  ${count}${subtitle === undefined ? '' : ` · ${subtitle}`}`;
  return (
    <Clickable
      id="sidebar"
      {...(onFocus === undefined ? {} : { onClick: onFocus })}
      {...(onWheel === undefined ? {} : { onWheel })}
      width={width}
      height={height}
      flexDirection="column"
      overflow="hidden"
      {...(color ? { backgroundColor: SURFACE } : {})}
    >
      <Text {...(focused ? tone(color, 'accent', { bold: true }, dimmed) : tone(color, 'dim'))}>{clipSegments([{ text: heading }], inner)[0]?.text}</Text>
      {rows.length === 0 ? <Text {...tone(color, 'dim')}>nothing here</Text> : null}
      {visible.map((r) => {
        const on = r.id === selected;
        return (
          <Clickable
            key={r.id}
            id={`row:${r.id}`}
            {...(onRowClick === undefined ? {} : { onClick: () => onRowClick(r.id) })}
            {...(onRowActivate === undefined ? {} : { onDoubleClick: () => onRowActivate(r.id), onRightClick: () => onRowActivate(r.id) })}
            flexDirection="column"
            {...(color && on && focused ? { backgroundColor: SELECTION } : {})}
          >
            {r.lines.map((line, i) => (
              <Text key={i} {...(r.dim === true ? tone(color, 'dim') : tone(color, 'text', {}, dimmed))}>
                <Text {...(on && focused ? tone(color, 'accent', { bold: true }, dimmed) : tone(color, 'muted', {}, dimmed))}>{i === 0 && on ? '› ' : '  '}</Text>
                {clipSegments(line, rowWidth(width)).map((s, j) => (
                  <Text key={j} {...tone(color, s.token ?? 'text', s.bold === true ? { bold: true } : {}, dimmed)}>
                    {s.text}
                  </Text>
                ))}
              </Text>
            ))}
          </Clickable>
        );
      })}
    </Clickable>
  );
}
