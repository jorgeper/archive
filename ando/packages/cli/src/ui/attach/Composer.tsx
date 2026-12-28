import { Box, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { useRef, useState } from 'react';
import { makeTheme } from '../theme.js';
import { parseComposerInput } from './slash.js';
import { Text } from '../dim.js';
import { Clickable } from '../tui/mouse/ClickRegistry.js';

export type ComposerProps = {
  /** A turn is running: messages are refused (the text is kept); slash commands still work. */
  disabled: boolean;
  busyHint?: string;
  onSubmit: (raw: string) => void;
  /** Called with the text after every edit, and with '' once it is sent or cleared. */
  onChange?: (value: string) => void;
  /** Whether the composer owns the keyboard (default true). */
  focus?: boolean;
  color?: boolean;
  /** A clickable ` ⏎ ` at the line's end that sends what Enter would (the ui; attach leaves it unset). */
  sendButton?: boolean;
};

export const BUSY_HINT = 'busy; /interrupt to cancel';

/** The `›` prompt line. Enter submits; an empty message is ignored. */
export function Composer({ disabled, busyHint = BUSY_HINT, onSubmit, onChange, focus = true, color = true, sendButton = false }: ComposerProps): React.JSX.Element {
  const t = makeTheme(color);
  const [value, setValue] = useState('');
  const [refused, setRefused] = useState(false);
  // The text before the last edit: Ctrl-K (the ui's palette) reaches ink-text-input as a `k`, which is then undone.
  const latest = useRef('');
  const before = useRef('');

  const clear = (): void => {
    latest.current = '';
    before.current = '';
    setValue('');
    onChange?.('');
  };

  const submit = (raw: string): void => {
    const cmd = parseComposerInput(raw);
    if (cmd.kind === 'message') {
      if (cmd.text === '') {
        clear();
        return;
      }
      if (disabled) {
        setRefused(true);
        return;
      }
    }
    clear();
    setRefused(false);
    onSubmit(raw);
  };

  const change = (v: string): void => {
    before.current = latest.current;
    latest.current = v;
    setValue(v);
    setRefused(false);
    onChange?.(v);
  };

  useInput(
    (input, key) => {
      if (!key.ctrl || input !== 'k') return;
      // After every listener of this key press has run (ink-text-input's insert among them, in either order).
      queueMicrotask(() => {
        latest.current = before.current;
        setValue(before.current);
        onChange?.(before.current);
      });
    },
    { isActive: focus },
  );

  const input = (
    <Text>
      <TextInput value={value} onChange={change} onSubmit={submit} focus={focus} showCursor={focus} />
    </Text>
  );

  return (
    <Box flexDirection="column">
      <Box>
        <Text>{focus ? t.brand('› ') : t.dim('› ')}</Text>
        {/* Wrapped so the typed text fades with the pane behind a popup. */}
        {sendButton ? (
          <>
            <Box flexGrow={1}>{input}</Box>
            <Clickable id="composer:send" flexShrink={0} onClick={() => submit(latest.current)}>
              <Text>{t.dim(' ⏎ ')}</Text>
            </Clickable>
          </>
        ) : (
          input
        )}
      </Box>
      {disabled ? <Text>{refused ? t.warn(busyHint) : t.dim(busyHint)}</Text> : null}
    </Box>
  );
}
