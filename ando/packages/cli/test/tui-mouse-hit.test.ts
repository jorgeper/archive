import { describe, expect, it } from 'vitest';
import { hitTest } from '../src/ui/tui/mouse/hit.js';

describe('hitTest', () => {
  it('picks the innermost box', () => {
    const outer = { id: 'outer', x: 0, y: 0, width: 80, height: 24 };
    const inner = { id: 'inner', x: 10, y: 5, width: 20, height: 3 };
    expect(hitTest([outer, inner], 12, 6)).toBe(inner);
    expect(hitTest([inner, outer], 12, 6)).toBe(inner);
    expect(hitTest([outer, inner], 0, 0)).toBe(outer);
    expect(hitTest([outer, inner], 90, 0)).toBeNull();
  });

  it('offsetY is carried through without changing containment', () => {
    const box = { id: 's', x: 0, y: 0, width: 10, height: 10, offsetY: 5 };
    expect(hitTest([box], 9, 9)).toBe(box);
    expect(hitTest([box], 10, 9)).toBeNull();
    expect(hitTest([box], 1, 1)?.offsetY).toBe(5);
  });
});
