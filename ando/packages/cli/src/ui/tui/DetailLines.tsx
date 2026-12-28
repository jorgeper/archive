import { Box } from 'ink';
import { Text } from '../dim.js';

/** Pre-formatted lines (one per row, cut at the pane edge rather than wrapped). */
export function DetailLines({ lines }: { lines: readonly string[] }) {
  return (
    <Box flexDirection="column" flexShrink={0}>
      {lines.map((l, i) => (
        <Text key={`${i}:${l}`} wrap="truncate">
          {l === '' ? ' ' : l}
        </Text>
      ))}
    </Box>
  );
}
