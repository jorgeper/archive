import { describe, expect, it } from 'vitest';
import { banner } from '../src/ui/banner.js';
import { table } from '../src/ui/table.js';
import { makeTheme } from '../src/ui/theme.js';

const ANSI = /\u001b\[/;

describe('ui', () => {
  it('a colorless theme emits no ANSI codes; a colored one does', () => {
    const plain = makeTheme(false);
    const all = [plain.brand('x'), plain.ok('x'), plain.warn('x'), plain.err('x'), plain.dim('x'), plain.key('x'), plain.value('x'), plain.state('running'), plain.state('failed')];
    for (const s of all) expect(s).not.toMatch(ANSI);
    expect(makeTheme(true).state('running')).toMatch(ANSI);
  });

  it('banner: 3-line wordmark plus tagline and version; plain when color is off', () => {
    const b = banner('1.2.3', false);
    expect(b).not.toMatch(ANSI);
    expect(b).toContain('local-first agent sessions');
    expect(b).toContain('1.2.3');
    expect(banner('1.2.3', true)).toMatch(ANSI);
  });

  it('table pads columns to the widest cell and truncates at 60 chars', () => {
    const out = table(
      [
        { a: 'x', b: '1' },
        { a: 'longer', b: '22' },
        { a: 'y'.repeat(80), b: '3' },
      ],
      [
        { key: 'a', header: 'A' },
        { key: 'b', header: 'B', align: 'right' },
      ],
    );
    const lines = out.split('\n');
    expect(lines[0]).toBe(`A${' '.repeat(59)}   ${' '}B`);
    expect(lines[1]).toMatch(/^─+ +─+$/);
    expect(lines[2]).toBe(`x${' '.repeat(59)}   ${' '}1`);
    expect(lines[4]).toBe(`${'y'.repeat(59)}…   ${' '}3`);
    expect(out).not.toMatch(ANSI);
  });
});
