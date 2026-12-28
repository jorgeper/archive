import { useState } from 'react';
import type { CommandResult } from './commands.js';
import type { TuiModel } from './model.js';
import { resultStatus } from './ResultsDrawer.js';
import type { Toast } from './Toasts.js';

const HISTORY_CAP = 50;

/**
 * The `:` line's session state: history (newest first, process-lifetime) and the results drawer's content and scroll.
 * Each result's status (`exit 0`, `error[CODE]`) and every refusal is a toast.
 */
export function useCommandLine(model: TuiModel, toast: (kind: Toast['kind'], text: string) => void) {
  const [history, setHistory] = useState<string[]>([]);
  const [result, setResult] = useState<CommandResult | null>(null);
  const [offset, setOffset] = useState(0);
  /** The line of the command in flight, for the action bar. */
  const [running, setRunning] = useState<string | null>(null);

  const run = (line: string): void => {
    setHistory((h) => (h[0] === line ? h : [line, ...h].slice(0, HISTORY_CAP)));
    setRunning(line);
    model
      .runCommand(line)
      .then((res) => {
        setOffset(0);
        if (res.refused === null) {
          const status = resultStatus(res);
          toast(status.ok ? 'ok' : 'err', status.text);
          return setResult(res);
        }
        setResult(null);
        toast('err', res.refused);
      })
      .catch((err: unknown) => toast('err', err instanceof Error ? err.message : String(err)))
      .finally(() => setRunning(null));
  };
  const closeDrawer = (): void => setResult(null);
  /** Opens the drawer on `lines` (a form's result, e.g. memory search hits), as if `argv` had printed them. */
  const showResult = (argv: string[], lines: string[]): void => {
    setOffset(0);
    setResult({ argv, code: 0, stdout: lines.join('\n'), stderr: '', refused: null });
  };
  /** Moves the drawer's first visible line by `delta`, within `0..max`. */
  const scroll = (delta: number, max: number): void => setOffset((o) => Math.min(Math.max(0, max), Math.max(0, o + delta)));

  return { history, result, offset, running, run, closeDrawer, showResult, scroll };
}
