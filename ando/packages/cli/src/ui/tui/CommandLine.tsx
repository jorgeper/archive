import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { useRef, useState } from 'react';
import { tone } from './theme.js';

export type CommandLineProps = {
  onRun: (line: string) => void;
  onClose: () => void;
  /** Newest first. */
  history: string[];
  color: boolean;
};

/** The footer's `:` line: a dim `ando ` prefix, Enter runs, Esc closes, ↑/↓ recall history. */
export function CommandLine({ onRun, onClose, history, color }: CommandLineProps) {
  const [value, setValue] = useState('');
  // -1 is the line being typed; `recalls` remounts the input so its cursor lands at the end of a recalled entry.
  const [at, setAt] = useState(-1);
  const [recalls, setRecalls] = useState(0);
  const draft = useRef('');

  const recall = (next: number): void => {
    if (next < -1 || next >= history.length || next === at) return;
    if (at === -1) draft.current = value;
    setAt(next);
    setValue(next === -1 ? draft.current : (history[next] ?? ''));
    setRecalls(recalls + 1);
  };

  useInput((_input, key) => {
    if (key.escape) return onClose();
    if (key.upArrow) return recall(at + 1);
    if (key.downArrow) return recall(at - 1);
  });

  return (
    <Box>
      <Text {...tone(color, 'dim')}>ando </Text>
      <TextInput
        key={recalls}
        value={value}
        onChange={(v) => {
          setValue(v);
          setAt(-1);
        }}
        onSubmit={(v) => v.trim() !== '' && onRun(v.trim())}
        focus
        showCursor
      />
    </Box>
  );
}
