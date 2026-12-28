import { describe, expect, it } from 'vitest';
import { clip, layout, MIN_COLUMNS, MIN_ROWS } from '../src/ui/tui/layout.js';

describe('tui layout', () => {
  it('uses a 30-column sidebar below 120 columns and 40% from there', () => {
    expect(layout(100, 30, 3)).toEqual({ sidebar: 30, detail: 70, body: 25, ticker: 3 });
    expect(layout(119, 30, 3).sidebar).toBe(30);
    expect(layout(120, 40, 10)).toEqual({ sidebar: 48, detail: 72, body: 28, ticker: 10 });
  });

  it('never returns a negative body and exports the minimum size', () => {
    expect(layout(80, 4, 10).body).toBe(0);
    expect([MIN_COLUMNS, MIN_ROWS]).toEqual([80, 24]);
  });

  it('clips with an ellipsis', () => {
    expect(clip('abcdef', 4)).toBe('abc…');
    expect(clip('abc', 4)).toBe('abc');
    expect(clip('abc', 0)).toBe('');
  });
});
