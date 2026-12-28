import { describe, expect, expectTypeOf, it } from 'vitest';
import { ChangeSchema, type Change, type Push } from '../src/index.js';

const valid = { kind: 'agent', op: 'created', id: 'ag_x', name: 'a', ts: '2026-11-08T00:00:00.000Z' };

describe('ChangeSchema', () => {
  it('parses a valid change', () => {
    expect(ChangeSchema.parse(valid)).toEqual(valid);
  });
  it('rejects an unknown op', () => {
    expect(() => ChangeSchema.parse({ ...valid, op: 'archived' })).toThrow();
  });
  it('rejects an extra key', () => {
    expect(() => ChangeSchema.parse({ ...valid, extra: 1 })).toThrow();
  });
});

describe('Push change variant', () => {
  it('accepts a change push frame', () => {
    const change: Change = { kind: 'session', op: 'updated', id: null, name: 's', ts: '2026-11-08T00:00:00.000Z' };
    const p: Push = { push: 'change', subscription: 's', change };
    expectTypeOf(p).toMatchTypeOf<Push>();
    expect(p.push).toBe('change');
  });
});
