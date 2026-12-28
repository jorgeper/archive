import { Box, Text, useAnimation } from 'ink';
import type { Action } from './actions/registry.js';
import type { Connection } from './model.js';
import { Clickable } from './mouse/ClickRegistry.js';
import { ACCENT, BORDER, ON_ACCENT, tone } from './theme.js';

export type DisconnectedProps = {
  connection: Exclude<Connection, { status: 'connected' }>;
  width: number;
  height: number;
  color: boolean;
  /** The card's buttons, from the registry: `server.reconnect`, `server.start`, `ui.quit`. */
  buttons?: Action[];
  /** A click on a button: the shell runs it like the bar does. */
  onButton?: (action: Action) => void;
};

/** The primary button (the accent fill, as a form's submit). */
const PRIMARY = 'server.reconnect';
/** The card's widest line is its button row; the card never gets wider than this. */
const MAX_CARD = 60;

/**
 * Replaces the body while there is no connection (§6.9, §5b): a centred card on the popup border with the state
 * (`supervisor not running`, or `reconnecting… attempt N` behind a pulsing accent `●`), the reason in `muted`, and
 * the `[ Reconnect ]  [ Start supervisor ]  [ Quit ]` buttons. The keyboard reaches the same actions through the bar
 * under the card; without colour the dot is a plain `●` and nothing moves.
 */
export function Disconnected({ connection, width, height, color, buttons = [], onButton }: DisconnectedProps) {
  const reconnecting = connection.status === 'reconnecting';
  const { frame } = useAnimation({ interval: 500, isActive: reconnecting && color });
  const dot = !color ? {} : reconnecting ? tone(color, 'accent', frame % 2 === 0 ? { bold: true } : { dimColor: true }) : tone(color, 'danger');
  const cardWidth = Math.max(1, Math.min(width - 2, MAX_CARD));
  return (
    <Box width={width} height={height} flexDirection="column" alignItems="center" justifyContent="center" overflow="hidden">
      <Box width={cardWidth} flexDirection="column" borderStyle="round" {...(color ? { borderColor: BORDER } : {})} paddingX={1}>
        <Text wrap="truncate">
          <Text {...dot}>●</Text> {reconnecting ? `reconnecting… attempt ${connection.attempt}` : 'supervisor not running'}
        </Text>
        {connection.status === 'disconnected' ? <Text {...tone(color, 'muted')}>{connection.reason}</Text> : null}
        {buttons.length === 0 ? null : (
          <Box marginTop={1} gap={2}>
            {buttons.map((a) => (
              <Clickable key={a.id} id={`card:${a.id}`} flexShrink={0} {...(onButton === undefined ? {} : { onClick: () => onButton(a) })}>
                <Text {...(color && a.id === PRIMARY ? { backgroundColor: ACCENT, color: ON_ACCENT, bold: true } : tone(color, 'muted'))}>{`[ ${a.label} ]`}</Text>
              </Clickable>
            ))}
          </Box>
        )}
      </Box>
    </Box>
  );
}
