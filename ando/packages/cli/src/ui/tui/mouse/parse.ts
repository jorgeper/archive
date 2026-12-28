export type MouseEvent = {
  kind: 'down' | 'up' | 'drag' | 'wheel';
  button: 'left' | 'middle' | 'right' | 'none';
  x: number;
  y: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  dy: number;
};

export const ENABLE_MOUSE = '\x1b[?1002h\x1b[?1006h';
export const DISABLE_MOUSE = '\x1b[?1006l\x1b[?1002l';

const SGR = /\x1b\[<(\d+);(\d+);(\d+)([mM])/g;
const PARTIAL = /\x1b\[<[\d;]*$/;
const BUTTONS = ['left', 'middle', 'right', 'none'] as const;

/** Parses SGR (1006) mouse reports. x and y are 0-based. `rest` is a trailing incomplete sequence, to prepend to the next chunk. */
export function parseSgrMouse(buf: string): { events: MouseEvent[]; rest: string } {
  const events: MouseEvent[] = [];
  let end = 0;
  for (const m of buf.matchAll(SGR)) {
    end = (m.index ?? 0) + m[0].length;
    const code = Number(m[1]);
    const shift = (code & 4) !== 0;
    const base = { x: Number(m[2]) - 1, y: Number(m[3]) - 1, shift, alt: (code & 8) !== 0, ctrl: (code & 16) !== 0 };
    if (code & 64) {
      const step = shift ? 1 : 3;
      events.push({ ...base, kind: 'wheel', button: 'none', dy: (code & 1) === 0 ? -step : step });
      continue;
    }
    const kind = m[4] === 'm' ? 'up' : (code & 32) !== 0 ? 'drag' : 'down';
    events.push({ ...base, kind, button: BUTTONS[code & 3] ?? 'none', dy: 0 });
  }
  const rest = PARTIAL.exec(buf.slice(end))?.[0] ?? '';
  return { events, rest };
}
