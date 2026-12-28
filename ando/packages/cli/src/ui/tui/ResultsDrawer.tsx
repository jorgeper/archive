import { Text } from 'ink';
import type { CommandResult } from './commands.js';
import { Clickable } from './mouse/ClickRegistry.js';
import { paint } from './style.js';
import { GRUVBOX } from '../theme.js';

/** `onWheel`: the wheel over the drawer, to scroll by `dy` lines. */
export type ResultsDrawerProps = { result: CommandResult; height: number; width: number; offset: number; color: boolean; onWheel?: (dy: number) => void };

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export const stripAnsi = (s: string): string => s.replace(ANSI, '');

export type DrawerLine = { text: string; err: boolean };

/** stdout lines, then stderr lines; a trailing newline does not make an empty line. */
export function resultLines(result: CommandResult): DrawerLine[] {
  const split = (s: string, err: boolean): DrawerLine[] => (s === '' ? [] : s.replace(/\n$/, '').split('\n').map((text) => ({ text, err })));
  return [...split(result.stdout, false), ...split(result.stderr, true)];
}

/** `exit 0` (ok) or `error[CODE]` when stderr starts with it, else `exit <n>`. */
export function resultStatus(result: CommandResult): { ok: boolean; text: string } {
  if (result.code === 0) return { ok: true, text: 'exit 0' };
  const m = /^\s*error\[([^\]]+)\]/.exec(stripAnsi(result.stderr));
  return { ok: false, text: m === null ? `exit ${result.code}` : `error[${m[1]}]` };
}

/** Replaces the ticker: the command's output from line `offset`, stderr dim red. */
export function ResultsDrawer({ result, height, width, offset, color, onWheel }: ResultsDrawerProps) {
  const shown = resultLines(result).slice(offset, offset + height);
  return (
    <Clickable id="drawer" {...(onWheel === undefined ? {} : { onWheel })} width={width} height={height} flexDirection="column" overflow="hidden">
      {shown.map((l, i) => (
        <Text key={`${offset + i}`} wrap="truncate" {...paint(color, l.err ? { color: GRUVBOX.red, dimColor: true } : {})}>
          {color ? l.text : stripAnsi(l.text)}
        </Text>
      ))}
    </Clickable>
  );
}
