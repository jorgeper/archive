import type { AndoEvent } from '@ando/protocol';
import { render } from 'ink-testing-library';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Header } from '../src/ui/tui/Header.js';
import { Sidebar, type SidebarRow } from '../src/ui/tui/Sidebar.js';
import { GRUVBOX } from '../src/ui/theme.js';
import { AGENT_PALETTE, agentColor, SELECTION, SURFACE, TEXT, tone } from '../src/ui/tui/theme.js';
import { Ticker } from '../src/ui/tui/Ticker.js';

// Force colour before Ink and chalk load (vitest's worker is not a TTY, so chalk would sit at level 0 and every
// no-ANSI check would pass vacuously). Vitest isolates test files, so this does not reach the other files.
vi.hoisted(() => {
  process.env.FORCE_COLOR = '3';
});

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = (s: string | undefined): string => (s ?? '').replace(ANSI, '');

const TOTALS = { running: 3, pending: 2, cost_usd: 1.86 };
const ROWS: SidebarRow[] = [
  { id: 'ses_1', lines: [[{ text: '● librarian file my notes', token: 'ok' }]] },
  { id: 'ses_2', lines: [[{ text: '◐ scribe draft the memo', token: 'warn' }]], dim: true },
];
const EVENT: AndoEvent = {
  schema_version: 1,
  id: 'evt_1',
  seq: 1,
  session_id: 'ses_01JABCDEFGHJKMNPQRSTVWXYZ0',
  turn_id: 'trn_1',
  ts: '2026-11-07T10:00:00.000Z',
  type: 'tool.started',
  payload: { tool_name: 'Bash', input: { command: 'ls -la' } },
};

const sidebar = (props: { focused?: boolean; color?: boolean } = {}) => (
  <Sidebar title="sessions" count={ROWS.length} rows={ROWS} selected="ses_1" focused={props.focused ?? false} height={10} width={40} color={props.color ?? false} />
);

describe('TUI theme', () => {
  const mounted: Array<() => void> = [];
  const show = (el: ReactElement): string => {
    const app = render(el);
    mounted.push(app.unmount);
    return app.lastFrame() ?? '';
  };
  afterEach(() => {
    for (const unmount of mounted.splice(0)) unmount();
  });

  it('tone returns {} without colour and the token\'s props with colour', () => {
    expect(tone(false, 'warn')).toEqual({});
    expect(tone(false, 'accent', { bold: true })).toEqual({});
    expect(tone(true, 'warn').color).toBe(GRUVBOX.yellow);
    expect(tone(true, 'dim')).toEqual({ color: GRUVBOX.gray });
    expect(tone(true, 'ok', { bold: true })).toEqual({ color: GRUVBOX.green, bold: true });
  });

  it('agentColor is stable and inside the palette', () => {
    expect(AGENT_PALETTE).toHaveLength(5);
    for (const name of ['librarian', 'scribe', 'reviewer', '']) {
      expect(agentColor(name)).toBe(agentColor(name));
      expect(AGENT_PALETTE).toContain(agentColor(name));
    }
  });

  it('no ANSI under color:false', () => {
    const ticker = (color: boolean) => <Ticker entries={[{ ev: EVENT, agent: 'librarian' }]} rows={3} width={100} color={color} />;
    const frames = (color: boolean) => ({
      header: show(<Header tab="sessions" inbox={2} totals={TOTALS} color={color} width={100} />),
      sidebar: show(sidebar({ focused: true, color })),
      ticker: show(ticker(color)),
    });
    const hasAnsi = (f: Record<string, string>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, /\u001b/.test(v)]));
    // The control: colour is really on in this file, so the components would emit ANSI if they did not guard it.
    expect(hasAnsi(frames(true))).toEqual({ header: true, sidebar: true, ticker: true });
    const off = frames(false);
    expect(hasAnsi(off)).toEqual({ header: false, sidebar: false, ticker: false });
    expect(off.ticker).toContain('librarian');
  });

  it('text on the sidebar surface and the selection carries an explicit light foreground (light terminal profiles)', () => {
    const rows: SidebarRow[] = [
      { id: 'a', lines: [[{ text: 'selected label' }]] },
      { id: 'b', lines: [[{ text: 'plain label' }]] },
    ];
    const raw = show(<Sidebar title="agents" count={2} rows={rows} selected="a" focused height={6} width={40} color />);
    const line = (text: string): string => raw.split('\n').find((l) => l.includes(text)) ?? '';
    const fg = (hex: string): string => `38;2;${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(';')}m`;
    const bg = (hex: string): string => `48;2;${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(';')}m`;
    // Positive control: the fills are drawn.
    expect(line('plain label')).toContain(bg(SURFACE));
    expect(line('selected label')).toContain(bg(SELECTION));
    // The label's own foreground, not the terminal's default (dark on a light profile).
    expect(line('plain label')).toMatch(new RegExp(`\\u001b\\[${fg(TEXT)}plain label`));
    expect(line('selected label')).toMatch(new RegExp(`\\u001b\\[${fg(TEXT)}selected label`));
    // One palette (§11.1): `text` is the Gruvbox foreground everywhere, on and off the fills.
    expect(tone(true, 'text')).toEqual({ color: TEXT });
    expect(tone(true, 'text').color).toBe(TEXT);
    expect(tone(true, 'dim')).toEqual({ color: GRUVBOX.gray });
    expect(tone(false, 'text')).toEqual({});
  });

  it('the sidebar has no border and shows the small-caps title with count', () => {
    const f = plain(show(sidebar()));
    expect(f.split('\n')[0]?.trimEnd()).toBe('SESSIONS  2');
    expect(f).not.toMatch(/[╭╮╰╯│─]/);
    expect(f).toContain('› ● librarian file my notes');
    expect(plain(show(sidebar({ focused: true }))).split('\n')[0]?.trimEnd()).toBe('› SESSIONS  2');
  });

  it('the header shows running and waiting counts', () => {
    const f = plain(show(<Header tab="sessions" inbox={2} totals={TOTALS} color={false} width={100} />));
    expect(f).toContain('3 running · 2 waiting · $1.86');
    expect(f).toContain('[Sessions]');
    expect(f).toContain('Inbox 2');
  });
});
