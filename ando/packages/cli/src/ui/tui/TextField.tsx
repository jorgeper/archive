import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import { tone } from './theme.js';

/** A form row's label column: `› ` while focused, then the label, 12 columns in all. */
export const LABEL_WIDTH = 12;

/** The label cell: `accent` while focused, `muted` otherwise. */
export function FieldLabel({ label, focus, color }: { label: string; focus: boolean; color: boolean }) {
  return <Text {...tone(color, focus ? 'accent' : 'muted', focus ? { bold: true } : {})}>{`${focus ? '› ' : '  '}${label.padEnd(LABEL_WIDTH - 2)}`}</Text>;
}

export type TextFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** Shown dim while the value is empty. */
  placeholder?: string;
  focus: boolean;
  color: boolean;
};

/** A labelled single-line input; the label carries a `›` marker while focused. */
export function TextField({ label, value, onChange, onSubmit, placeholder = '', focus, color }: TextFieldProps) {
  return (
    <Box>
      <FieldLabel label={label} focus={focus} color={color} />
      <TextInput value={value} onChange={onChange} onSubmit={() => onSubmit()} placeholder={placeholder} focus={focus} showCursor={focus} />
    </Box>
  );
}
