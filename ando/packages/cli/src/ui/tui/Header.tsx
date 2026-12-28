import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import { type Tab, TABS } from './model.js';
import { Clickable } from './mouse/ClickRegistry.js';
import { ACCENT, brandText, ON_ACCENT, tone } from './theme.js';

const LABELS: Record<Tab, string> = { sessions: 'Sessions', agents: 'Agents', inbox: 'Inbox', skills: 'Skills', mcp: 'MCP', server: 'Server' };

export type HeaderProps = {
  tab: Tab;
  inbox: number;
  /** `pending` is shown as "waiting": sessions that need you. */
  totals: { running: number; pending: number; cost_usd: number };
  color: boolean;
  width: number;
  /** A click on a tab. */
  onTab?: (tab: Tab) => void;
  /** The header is the focus stop (§11.2): the active tab carries the `›` marker and ←/→ switch tabs. */
  focused?: boolean;
};

/** The gradient wordmark, the tabs (the active one on an accent fill, `[Tab]` without colour, `›` before it while the header has focus) and the running/waiting/cost status. */
export function Header({ tab, inbox, totals, color, width, onTab, focused = false }: HeaderProps) {
  return (
    <Box width={width} height={1} justifyContent="space-between" overflow="hidden">
      <Box>
        <Text {...(color ? { bold: true } : {})}>{brandText(color, 'ando')}</Text>
        {TABS.map((t) => {
          const active = t === tab;
          const count = t === 'inbox' && inbox > 0 ? inbox : null;
          const label = count === null ? LABELS[t] : `${LABELS[t]} ${count}`;
          return (
            <Box key={t} flexShrink={0}>
              <Text>{'  '}</Text>
              <Clickable id={`tab:${t}`} flexShrink={0} {...(onTab === undefined ? {} : { onClick: () => onTab(t) })}>
                {active ? (
                  <Text>
                    {focused ? <Text {...tone(color, 'accent', { bold: true })}>›</Text> : null}
                    <Text {...(color ? { backgroundColor: ACCENT, color: ON_ACCENT, bold: true } : {})}>{color ? ` ${label} ` : `[${label}]`}</Text>
                  </Text>
                ) : (
                  <Text>
                    <Text {...tone(color, 'muted')}>{LABELS[t]}</Text>
                    {count === null ? null : <Text {...tone(color, 'warn')}>{` ${count}`}</Text>}
                  </Text>
                )}
              </Clickable>
            </Box>
          );
        })}
      </Box>
      <Box>
        {totals.running > 0 ? (
          <Text {...tone(color, 'ok')}>
            <Spinner type="dots" />{' '}
          </Text>
        ) : null}
        <Text {...tone(color, 'muted')}>
          {`${totals.running} running · `}
          <Text {...(totals.pending > 0 ? tone(color, 'warn') : {})}>{String(totals.pending)}</Text>
          {` waiting · $${totals.cost_usd.toFixed(2)}`}
        </Text>
      </Box>
    </Box>
  );
}
