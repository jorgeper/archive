import { Box, Text } from 'ink';
import { type Action, type ActionContext, enabledOf } from './actions/registry.js';
import { clip } from './layout.js';
import { Clickable } from './mouse/ClickRegistry.js';
import { tone } from './theme.js';

export type ActionBarProps = {
  actions: Action[];
  ctx: ActionContext;
  /** Shown instead of the buttons while an overlay is open (or a `:` command runs). */
  overlayHint: string | null;
  showQuit: boolean;
  width: number;
  color: boolean;
  /** What Enter does where the focus is (§11.2): `Enter menu`, `Enter open`, `Enter tabs`…; leads the row, dim. */
  hint: string | null;
  /** Clicks: a button, `[^K more]` (the palette) and `[q]uit`. */
  onButton?: (action: Action) => void;
  onMore?: () => void;
  onQuit?: () => void;
};

const MORE = '[^K more]';
const QUIT = '[q]uit';
const GAP = 2;

/**
 * A button's text without colour: `[i Interrupt turn]`, and `[x Stop session !]` for a destructive one (§5b: nothing
 * depends on colour alone). With colour the letter is underlined in the label instead.
 */
const plainButton = (a: Action): string => `[${a.accelerator === undefined ? '' : `${a.accelerator} `}${a.label}${a.danger === true ? ' !' : ''}]`;
/** Where `a`'s accelerator appears in its label (exact case first), or -1. */
const letterAt = (a: Action): number => {
  if (a.accelerator === undefined) return -1;
  const exact = a.label.indexOf(a.accelerator);
  return exact >= 0 ? exact : a.label.toLowerCase().indexOf(a.accelerator.toLowerCase());
};
const buttonWidth = (a: Action, color: boolean): number =>
  [...(color && letterAt(a) >= 0 ? `[${a.label}]` : plainButton(a))].length;

/** The ranked actions that fit in `width` beside `[^K more]` and (with `showQuit`) `[q]uit`, dropping from the end. */
export function fitBar(actions: Action[], showQuit: boolean, width: number, color: boolean): Action[] {
  const tail = [MORE, ...(showQuit ? [QUIT] : [])].reduce((n, s) => n + GAP + [...s].length, 0);
  const kept = [...actions];
  const used = (): number => kept.reduce((n, a) => n + buttonWidth(a, color) + GAP, 0) + tail;
  while (kept.length > 0 && used() > width + GAP) kept.pop();
  return kept;
}

function Button({ action, ctx, color }: { action: Action; ctx: ActionContext; color: boolean }) {
  const token = enabledOf(action, ctx) !== true ? 'dim' : action.danger === true ? 'danger' : 'text';
  const at = color ? letterAt(action) : -1;
  const props = tone(color, token);
  if (at < 0) return <Text {...props}>{plainButton(action)}</Text>;
  return (
    <Text {...props}>
      [{action.label.slice(0, at)}
      <Text underline>{action.label.slice(at, at + 1)}</Text>
      {action.label.slice(at + 1)}]
    </Text>
  );
}

/**
 * The footer's context bar (§4.6, §11.2): what Enter does here, then the ranked actions as `[buttons]` two cells
 * apart, `[^K more]`, then `[q]uit`. It is not a focus stop: buttons are clicked or pressed by their letter. While an
 * overlay is open it shows the overlay's key hint instead.
 */
export function ActionBar({ actions, ctx, overlayHint, hint, showQuit, width, color, onButton, onMore, onQuit }: ActionBarProps) {
  if (overlayHint !== null) {
    return (
      <Box width={width} height={1} overflow="hidden">
        <Text {...tone(color, 'dim')}>{clip(overlayHint, width)}</Text>
      </Box>
    );
  }
  const lead = hint === null ? '' : `${hint}  `;
  const shown = fitBar(actions, showQuit, width - [...lead].length, color);
  return (
    <Box width={width} height={1} overflow="hidden">
      {hint === null ? null : <Text {...tone(color, 'dim')}>{lead}</Text>}
      {shown.map((a, i) => (
        <Box key={a.id} flexShrink={0}>
          <Text>{i === 0 ? '' : '  '}</Text>
          <Clickable id={`bar:${a.id}`} flexShrink={0} {...(onButton === undefined ? {} : { onClick: () => onButton(a) })}>
            <Button action={a} ctx={ctx} color={color} />
          </Clickable>
        </Box>
      ))}
      <Text {...tone(color, 'dim')}>{shown.length === 0 ? '' : '  '}</Text>
      <Clickable id="bar:more" flexShrink={0} {...(onMore === undefined ? {} : { onClick: onMore })}>
        <Text {...tone(color, 'dim')}>{MORE}</Text>
      </Clickable>
      {showQuit ? (
        <Box flexShrink={0}>
          <Text>{'  '}</Text>
          <Clickable id="bar:quit" flexShrink={0} {...(onQuit === undefined ? {} : { onClick: onQuit })}>
            <Text {...tone(color, 'muted')}>{QUIT}</Text>
          </Clickable>
        </Box>
      ) : null}
    </Box>
  );
}
