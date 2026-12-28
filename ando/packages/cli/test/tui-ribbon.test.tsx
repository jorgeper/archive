import { vi } from 'vitest';

// Chalk decides its colour level when it is first imported; force truecolor for this file so the brand gradient's
// ANSI codes (and so its motion) show in the frames. Restored after.
const previous = vi.hoisted(() => {
  const before = process.env.FORCE_COLOR;
  process.env.FORCE_COLOR = '3';
  return before;
});

import { render } from 'ink-testing-library';
import { afterAll, describe, expect, it } from 'vitest';
import { Ribbon } from '../src/ui/tui/Ribbon.js';
import { GRUVBOX } from '../src/ui/theme.js';

/** The truecolor SGR for `hex`, e.g. `38;2;R;G;Bm`. */
const fg = (hex: string): string => `38;2;${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(';')}m`;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterAll(() => {
  if (previous === undefined) delete process.env.FORCE_COLOR;
  else process.env.FORCE_COLOR = previous;
});

describe('Ribbon', () => {
  it('inactive renders a dim static line and emits no ANSI without colour', async () => {
    const plain = render(<Ribbon width={12} active={false} color={false} />);
    expect(plain.lastFrame()).toBe('─'.repeat(12));
    const active = render(<Ribbon width={12} active color={false} />);
    await sleep(200);
    expect(active.lastFrame()).toBe('─'.repeat(12));
    expect(active.frames.some((f) => f.includes('\u001b['))).toBe(false);

    const dim = render(<Ribbon width={12} active={false} color />);
    const f = dim.lastFrame() ?? '';
    expect(f.replace(ANSI, '')).toBe('━'.repeat(12));
    expect(f).toContain(`\u001b[${fg(GRUVBOX.gray)}`);
    await sleep(200);
    expect(dim.frames.length).toBe(1);
    plain.unmount();
    active.unmount();
    dim.unmount();
  });

  it('active with colour changes between two frames', async () => {
    const app = render(<Ribbon width={20} active color />);
    await sleep(200);
    expect(app.frames.length).toBeGreaterThanOrEqual(3);
    expect(app.frames.at(-1)).not.toBe(app.frames.at(-3));
    expect((app.lastFrame() ?? '').replace(ANSI, '')).toBe('━'.repeat(20));
    app.unmount();
  });
});
