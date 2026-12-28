import { describe, expect, it } from 'vitest';
import { parseSgrMouse } from '../src/ui/tui/mouse/parse.js';

describe('parseSgrMouse', () => {
  it('left down/up at (5,3) gives 0-based (4,2)', () => {
    const { events, rest } = parseSgrMouse('\x1b[<0;5;3M\x1b[<0;5;3m');
    expect(rest).toBe('');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ kind: 'down', button: 'left', x: 4, y: 2 });
    expect(events[1]).toMatchObject({ kind: 'up', button: 'left', x: 4, y: 2 });
  });

  it('right button and modifiers', () => {
    expect(parseSgrMouse('\x1b[<2;1;1M').events[0]).toMatchObject({ button: 'right', shift: false });
    expect(parseSgrMouse('\x1b[<4;1;1M').events[0]).toMatchObject({ button: 'left', shift: true });
    expect(parseSgrMouse('\x1b[<8;1;1M').events[0]).toMatchObject({ button: 'left', alt: true });
    expect(parseSgrMouse('\x1b[<16;1;1M').events[0]).toMatchObject({ button: 'left', ctrl: true });
  });

  it('drag is button+32', () => {
    expect(parseSgrMouse('\x1b[<32;9;9M').events[0]).toMatchObject({ kind: 'drag', button: 'left', x: 8, y: 8 });
  });

  it('wheel up/down with dy ±3, ±1 with shift', () => {
    expect(parseSgrMouse('\x1b[<64;1;1M').events[0]).toMatchObject({ kind: 'wheel', button: 'none', dy: -3 });
    expect(parseSgrMouse('\x1b[<65;1;1M').events[0]).toMatchObject({ kind: 'wheel', dy: 3 });
    expect(parseSgrMouse('\x1b[<68;1;1M').events[0]).toMatchObject({ kind: 'wheel', dy: -1 });
    expect(parseSgrMouse('\x1b[<69;1;1M').events[0]).toMatchObject({ kind: 'wheel', dy: 1 });
  });

  it('non-mouse bytes are ignored and a split sequence is kept as rest', () => {
    const r = parseSgrMouse('abc\x1b[<0;5;3M\x1b[<0;7');
    expect(r.events).toHaveLength(1);
    expect(r.rest).toBe('\x1b[<0;7');
    expect(parseSgrMouse('\x1b[A')).toEqual({ events: [], rest: '' });
  });
});
