import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import { clip } from './layout.js';
import type { Connection } from './model.js';
import { tone } from './theme.js';

/** What replaces the action bar on the footer row: the connection while it is down (it outranks the bar), or the `:` line. */
export type FooterMode = { kind: 'connection'; connection: Exclude<Connection, { status: 'connected' }> } | { kind: 'command' };

export type FooterProps = {
  mode: FooterMode;
  color: boolean;
  width: number;
  /** The `:` command line ; rendered in `command` mode. */
  commandLine?: ReactNode;
};

/** The connection state only: the Disconnected card above carries the reason and the buttons. */
export const connectionText = (c: Exclude<Connection, { status: 'connected' }>): string =>
  c.status === 'reconnecting' ? `reconnecting… attempt ${c.attempt}` : 'disconnected';

export function Footer({ mode, color, width, commandLine }: FooterProps) {
  return (
    <Box width={width} height={1} overflow="hidden">
      {mode.kind === 'connection' ? (
        <Text {...tone(color, mode.connection.status === 'disconnected' ? 'danger' : 'warn')}>{clip(connectionText(mode.connection), width)}</Text>
      ) : (
        commandLine
      )}
    </Box>
  );
}
