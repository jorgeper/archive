import { newId, isId } from '../src/index.js';

describe('ids', () => {
  it('newId produces prefixed crockford base32', () => {
    expect(newId('ag')).toMatch(/^ag_[0-9a-hjkmnp-tv-z]{16}$/);
  });
  it('ids are unique', () => {
    const set = new Set(Array.from({ length: 1000 }, () => newId('ses')));
    expect(set.size).toBe(1000);
  });
  it('isId checks prefix and shape', () => {
    expect(isId(newId('ag'), 'ag')).toBe(true);
    expect(isId('ses_x', 'ag')).toBe(false);
    expect(isId(newId('ses'), 'ag')).toBe(false);
  });
});
