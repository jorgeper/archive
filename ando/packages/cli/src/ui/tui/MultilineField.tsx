import { Box, Text, useInput } from 'ink';
import { useRef } from 'react';
import { FieldLabel, LABEL_WIDTH } from './TextField.js';

export type MultilineFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Enter. */
  onSubmit: () => void;
  focus: boolean;
  color: boolean;
};

/** A labelled multi-line input with the cursor at the end: Enter submits, Ctrl-J inserts a newline, Backspace deletes. */
export function MultilineField({ label, value, onChange, onSubmit, focus, color }: MultilineFieldProps) {
  // Keystrokes can arrive faster than renders, so edits build on the latest value, not the rendered one.
  const latest = useRef(value);
  latest.current = value;
  const set = (next: string): void => {
    latest.current = next;
    onChange(next);
  };
  useInput(
    (input, key) => {
      if (key.return) return onSubmit();
      if (input === '\n' || (key.ctrl && input === 'j')) return set(`${latest.current}\n`);
      if (key.backspace || key.delete) return set(latest.current.slice(0, -1));
      if (key.ctrl || key.meta || key.escape || key.tab || key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
      if (input !== '') set(latest.current + input);
    },
    { isActive: focus },
  );
  const lines = (focus ? `${value}▏` : value).split('\n');
  const pad = ' '.repeat(LABEL_WIDTH);
  return (
    <Box flexDirection="column">
      {lines.map((line, i) => (
        <Text key={`${i}:${line}`}>
          {i === 0 ? <FieldLabel label={label} focus={focus} color={color} /> : pad}
          {line}
        </Text>
      ))}
    </Box>
  );
}
