import { Box, Text } from 'ink';
import { type Action, type ActionContext, enabledOf } from './actions/registry.js';
import { clip, windowStart, wrapWords } from './layout.js';
import { Clickable } from './mouse/ClickRegistry.js';
import { BORDER, tone, SELECTION, SURFACE } from './theme.js';

export type ActionMenuProps = {
  actions: Action[];
  ctx: ActionContext;
  selectedIndex: number;
  /** A danger action awaiting Enter: the popup shows its question instead of the rows. */
  confirm: Action | null;
  width: number;
  color: boolean;
  /** The most rows shown at once; the list scrolls to keep the selected one in view. */
  maxRows?: number;
  /** A click on the row at this index (of `actions`). */
  onRow?: (index: number) => void;
  /** The wheel over the popup. */
  onWheel?: (dy: number) => void;
  /** A click on a confirm's `Enter confirm` / `Esc cancel`. */
  onConfirm?: () => void;
  onCancel?: () => void;
};

export const MENU_WIDTH = 44;
/** The action bar's hint while the menu, or a confirm, is open. */
export const MENU_HINT = '↑↓ choose  Enter run  Esc close';
export const CONFIRM_HINT = 'Enter confirm  Esc cancel';

const CONFIRM_LINES = 3;
/** A confirm's question in the popup's `inner` cells, wrapped. */
const question = (a: Action, ctx: ActionContext, inner: number): string[] => wrapWords(a.confirm?.(ctx) ?? `${a.label}?`, inner - 2, CONFIRM_LINES);

/** The popup's height, borders included. */
export function menuHeight(p: Pick<ActionMenuProps, 'actions' | 'ctx' | 'selectedIndex' | 'confirm' | 'maxRows' | 'width'>): number {
  if (p.confirm !== null) return question(p.confirm, p.ctx, p.width - 2).length + 3;
  const selected = p.actions[p.selectedIndex];
  const reason = selected !== undefined && enabledOf(selected, p.ctx) !== true ? 1 : 0;
  return Math.min(p.actions.length, p.maxRows ?? Infinity) + reason + 2;
}

/**
 * Where the popup goes in a body `body` lines tall (`top` is relative to the body): beside the sidebar on the selected
 * row's `line` (`anchor` sidebar), centred over the detail (`anchor` detail), or centred over the body (a confirm
 * opened without a menu: `anchor` null). `sidebar` is the sidebar's width, 0 where there is none; always clamped to fit.
 */
export function placePopup(
  p: { anchor: 'sidebar' | 'detail' | null; cols: number; sidebar: number; body: number; line: number | null },
  heightOf: (width: number) => number,
): { top: number; left: number; width: number } {
  const side = p.anchor === 'sidebar' && p.sidebar > 0;
  const width = Math.min(MENU_WIDTH, side ? p.cols - p.sidebar - 2 : p.cols - 4);
  const h = heightOf(width);
  const clamp = (top: number): number => Math.max(0, Math.min(top, p.body - h));
  if (side) return { top: clamp(p.line ?? 0), left: p.sidebar, width };
  const from = p.anchor === 'detail' ? p.sidebar : 0;
  return { top: clamp(Math.floor((p.body - h) / 2)), left: from + Math.floor((p.cols - from - width) / 2), width };
}

/** A row's label; without colour a danger row ends in ` !` (§5b: nothing depends on colour alone). */
const menuLabel = (a: Action, color: boolean): string => (!color && a.danger === true ? `${a.label} !` : a.label);

/**
 * The action menu (§4.3): a rounded popup on the surface, one row per action (`label` then its accelerator, dim),
 * the selected row on the selection fill (`›` without colour), danger rows red, disabled rows dim with the reason
 * under the selected one. Rendering only: the shell owns the keys.
 */
export function ActionMenu({ actions, ctx, selectedIndex, confirm, width, color, maxRows = actions.length, onRow, onWheel, onConfirm, onCancel }: ActionMenuProps) {
  const inner = Math.max(6, width - 2);
  const pad = (s: string): string => clip(s, inner).padEnd(inner);
  const box = { borderStyle: 'round' as const, width, flexDirection: 'column' as const, ...(color ? { borderColor: BORDER, backgroundColor: SURFACE } : {}) };
  if (confirm !== null) {
    // The hint's two halves are its buttons.
    const [yes = '', no = ''] = CONFIRM_HINT.split('  ');
    return (
      <Box {...box}>
        {question(confirm, ctx, inner).map((line, i) => (
          <Text key={i} {...tone(color, 'danger', { bold: true })}>
            {pad(` ${line}`)}
          </Text>
        ))}
        <Box width={inner} overflow="hidden">
          <Text {...tone(color, 'dim')}> </Text>
          <Clickable id="confirm:yes" flexShrink={0} {...(onConfirm === undefined ? {} : { onClick: onConfirm })}>
            <Text {...tone(color, 'dim')}>{yes}</Text>
          </Clickable>
          <Text {...tone(color, 'dim')}>{'  '}</Text>
          <Clickable id="confirm:no" flexShrink={0} {...(onCancel === undefined ? {} : { onClick: onCancel })}>
            <Text {...tone(color, 'dim')}>{no}</Text>
          </Clickable>
          <Text {...tone(color, 'dim')}>{' '.repeat(Math.max(0, inner - 3 - yes.length - no.length))}</Text>
        </Box>
      </Box>
    );
  }
  const label = inner - 5;
  const size = Math.max(1, Math.min(maxRows, actions.length));
  const start = windowStart(selectedIndex, size, actions.length);
  return (
    <Clickable id="menu" {...(onWheel === undefined ? {} : { onWheel })} {...box}>
      {actions.slice(start, start + size).flatMap((a, i) => {
        const on = start + i === selectedIndex;
        const enabled = enabledOf(a, ctx);
        const token = enabled !== true ? 'dim' : a.danger === true ? 'danger' : 'text';
        const row = (
          <Clickable key={a.id} id={`menu:${a.id}`} {...(onRow === undefined ? {} : { onClick: () => onRow(start + i) })}>
            <Text {...(color && on ? { backgroundColor: SELECTION } : {})}>
              <Text {...tone(color, 'accent', { bold: true })}>{on && !color ? '›' : ' '}</Text>
              <Text {...tone(color, token, on && enabled === true ? { bold: true } : {})}>{` ${clip(menuLabel(a, color), label).padEnd(label)}`}</Text>
              <Text {...tone(color, 'dim')}>{` ${(a.accelerator ?? '').padStart(2)}`}</Text>
            </Text>
          </Clickable>
        );
        return on && enabled !== true
          ? [
              row,
              <Text key={`${a.id}:why`} {...tone(color, 'dim')}>
                {pad(`   ${enabled}`)}
              </Text>,
            ]
          : [row];
      })}
    </Clickable>
  );
}
