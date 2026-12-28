import { Box, Text } from 'ink';
import { useCallback, useEffect, useRef, useState } from 'react';
import { wrapWords } from './layout.js';
import { Clickable } from './mouse/ClickRegistry.js';
import type { Message, TuiModel } from './model.js';
import { type Token, tone } from './theme.js';

export type Toast = { id: number; kind: 'ok' | 'err' | 'info'; text: string };
/** `onClick`: a click on a toast (the ui dismisses the error toasts, as Esc does); a toast always absorbs the click. */
export type ToastsProps = { toasts: Toast[]; width: number; color: boolean; onClick?: () => void };

/** How long an ok or info toast stays; an err toast stays until Esc or the next action. */
export const TOAST_MS = 4000;
const MAX_TOASTS = 3;

const GLYPH: Record<Toast['kind'], { glyph: string; token: Token }> = {
  ok: { glyph: '✓', token: 'ok' },
  err: { glyph: '✕', token: 'danger' },
  info: { glyph: '·', token: 'muted' },
};

/**
 * The toast stack (§4.6): every model message becomes a toast (and is cleared from the model so it is not added
 * twice); ok/info expire after `TOAST_MS`; at most `MAX_TOASTS`, the oldest dropped.
 */
export function useToasts(model: TuiModel, message: Message | null) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const toast = useCallback((kind: Toast['kind'], text: string): void => {
    const id = ++nextId.current;
    setToasts((list) => [...list, { id, kind, text }].slice(-MAX_TOASTS));
    if (kind === 'err') return;
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setToasts((list) => list.filter((t) => t.id !== id));
    }, TOAST_MS);
    timers.current.add(timer);
  }, []);
  const dismissErrors = useCallback((): void => setToasts((list) => (list.some((t) => t.kind === 'err') ? list.filter((t) => t.kind !== 'err') : list)), []);
  useEffect(() => {
    if (message === null) return;
    toast(message.kind, message.text);
    model.setMessage(null);
  }, [model, message, toast]);
  useEffect(() => {
    const live = timers.current;
    return () => live.forEach(clearTimeout);
  }, []);
  return { toasts, toast, dismissErrors, hasErrors: toasts.some((t) => t.kind === 'err') };
}

/** The most lines one toast wraps onto; the last is clipped. */
const MAX_LINES = 3;

/**
 * The newest toasts, stacked and right-aligned, each at most `width` columns: the glyph in its token, then the text,
 * word-wrapped (an error toast is the only place its message shows). Lines are padded so the body never shows through.
 */
export function Toasts({ toasts, width, color, onClick = () => {} }: ToastsProps) {
  if (toasts.length === 0) return null;
  return (
    <Box flexDirection="column" alignItems="flex-end">
      {toasts.map((t) => {
        const room = Math.max(1, width - 3);
        const lines = wrapWords(t.text, room, MAX_LINES);
        const w = Math.max(...lines.map((l) => [...l].length));
        return (
          <Clickable key={t.id} id={`toast:${t.id}`} onClick={onClick} flexDirection="column">
            {lines.map((l, i) => (
              <Text key={i}>
                {' '}
                <Text {...tone(color, GLYPH[t.kind].token)}>{i === 0 ? GLYPH[t.kind].glyph : ' '}</Text> {l.padEnd(w)}
              </Text>
            ))}
          </Clickable>
        );
      })}
    </Box>
  );
}
