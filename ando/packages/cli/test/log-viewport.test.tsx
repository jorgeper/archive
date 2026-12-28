import type { AndoEvent, EventType } from '@ando/protocol';
import { render } from 'ink-testing-library';
import { describe, expect, it } from 'vitest';
import { LogViewport, MAX_LINES, renderLines, wrapAnsi } from '../src/ui/tui/LogViewport.js';

let seq = 0;
const ev = (type: EventType, payload: Record<string, unknown> = {}): AndoEvent => ({
  schema_version: 1,
  id: `evt_${++seq}`,
  seq,
  session_id: 'ses_1',
  turn_id: 'trn_1',
  ts: '2026-11-07T10:00:00.000Z',
  type,
  payload,
});
const delta = (text: string): AndoEvent => ev('message.delta', { text });
const note = (n: number): AndoEvent => ev('turn.started', { text: `line ${n}` });
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

describe('renderLines', () => {
  it('joins deltas into one line and closes it on the next event', () => {
    const open = renderLines([delta('hel'), delta('lo '), delta('world')], 80, false);
    expect(open).toEqual(['hello world']);
    const closed = renderLines([delta('hel'), delta('lo'), ev('tool.completed', {})], 80, false);
    expect(closed).toEqual(['hello', '  ↳ done']);
  });

  it('long lines wrap to width', () => {
    const lines = renderLines([delta('x'.repeat(25))], 10, false);
    expect(lines).toEqual(['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
    const colored = renderLines([ev('turn.started', { text: 'y'.repeat(30) })], 12, true);
    for (const l of colored) expect(l.replace(ANSI, '').length).toBeLessThanOrEqual(12);
    expect(wrapAnsi('\u001b[31mabcdef\u001b[0m', 3)).toEqual(['\u001b[31mabc\u001b[0m', '\u001b[31mdef\u001b[0m']);
  });

  it('keeps only the last 2000 lines', () => {
    const lines = renderLines(Array.from({ length: 1500 }, (_, i) => note(i)), 80, false);
    expect(lines).toHaveLength(MAX_LINES);
    expect(lines.at(-1)).toContain('line 1499');
  });
});

describe('LogViewport', () => {
  const events = (n: number): AndoEvent[] => Array.from({ length: n }, (_, i) => delta(`row ${i}\n`));
  const show = (app: { lastFrame: () => string | undefined }): string[] => (app.lastFrame() ?? '').split('\n');

  it('shows the last height lines when following and a window at offset otherwise, with "↓ n new" when not following and events arrive', () => {
    const evs = events(20);
    const el = (e: AndoEvent[], follow: boolean, offset: number) => <LogViewport events={e} width={30} height={5} color={false} follow={follow} offset={offset} />;
    const app = render(el(evs, true, 0));
    expect(show(app)).toEqual(['row 15', 'row 16', 'row 17', 'row 18', 'row 19']);
    app.rerender(el(evs, false, 4));
    expect(show(app)).toEqual(['row 4', 'row 5', 'row 6', 'row 7', 'row 8']);
    app.rerender(el([...evs, ...events(3)], false, 4));
    expect(show(app)).toEqual(['row 4', 'row 5', 'row 6', 'row 7', '↓ 3 new']);
    app.rerender(el([...evs, ...events(3)], true, 0));
    expect(show(app)).toEqual(['row 18', 'row 19', 'row 0', 'row 1', 'row 2']);
    app.unmount();
  });
});
