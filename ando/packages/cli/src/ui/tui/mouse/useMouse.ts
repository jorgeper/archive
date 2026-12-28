import { useStdin } from 'ink';
import { useEffect, useMemo, useRef } from 'react';
import { DISABLE_MOUSE, ENABLE_MOUSE, type MouseEvent, parseSgrMouse } from './parse.js';

export type MouseSink = (bytes: string) => void;

/** Hands the terminal over and back: `pause` stops reporting and reading stdin, `resume` starts both again. */
export type MouseControl = { pause(): void; resume(): void };

const NO_MOUSE = new Set(['1', 'true', 'yes']);

/** Whether `ando ui` turns mouse reporting on: on a TTY, unless `ANDO_NO_MOUSE` is `1`, `true` or `yes` (any case). */
export const mouseWanted = (isTTY: boolean, env: NodeJS.ProcessEnv): boolean => isTTY && !NO_MOUSE.has((env['ANDO_NO_MOUSE'] ?? '').trim().toLowerCase());

/**
 * While `enabled` (and not paused): writes `ENABLE_MOUSE` to `out`, parses the SGR mouse reports in every stdin chunk
 * (a report split across chunks is completed by the next one) and hands each to `onEvent`; writes `DISABLE_MOUSE`
 * when disabled, paused or unmounted. Ink drops the same bytes before `useInput`, so no text input ever sees them.
 *
 * `pause()` must run before Ink's `suspendTerminal` and `resume()` after it: Ink only removes its `readable`
 * listener, and a `data` listener left on stdin would put the stream in flowing mode and eat the child's input.
 */
export function useMouse({ enabled, out, onEvent }: { enabled: boolean; out: MouseSink; onEvent: (e: MouseEvent) => void }): MouseControl {
  const { stdin } = useStdin();
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const sink = useRef(out);
  sink.current = out;
  const paused = useRef(false);
  const live = useRef<{ attach: () => void; detach: () => void } | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    const write = sink.current;
    let rest = '';
    let attached = false;
    const onData = (chunk: Buffer | string): void => {
      const parsed = parseSgrMouse(rest + chunk.toString());
      rest = parsed.rest;
      for (const e of parsed.events) handler.current(e);
    };
    const attach = (): void => {
      if (attached) return;
      attached = true;
      rest = '';
      write(ENABLE_MOUSE);
      stdin.on('data', onData);
    };
    const detach = (): void => {
      if (!attached) return;
      attached = false;
      stdin.off('data', onData);
      rest = '';
      write(DISABLE_MOUSE);
    };
    live.current = { attach, detach };
    if (!paused.current) attach();
    return () => {
      detach();
      live.current = null;
    };
  }, [enabled, stdin]);
  return useMemo(
    () => ({
      pause: () => {
        paused.current = true;
        live.current?.detach();
      },
      resume: () => {
        paused.current = false;
        live.current?.attach();
      },
    }),
    [],
  );
}
