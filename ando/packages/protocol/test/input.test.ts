import { InputResponseSchema } from '../src/index.js';

describe('InputResponseSchema', () => {
  it('accepts permission allow, remember defaults false', () => {
    const r = InputResponseSchema.parse({ kind: 'permission', behavior: 'allow' });
    expect(r).toMatchObject({ kind: 'permission', remember: false });
  });
  it('accepts question answers of string and string[]', () => {
    expect(() => InputResponseSchema.parse({ kind: 'question', answers: { a: 'x', b: ['y', 'z'] } })).not.toThrow();
  });
  it('rejects bad behavior', () => {
    expect(() => InputResponseSchema.parse({ kind: 'permission', behavior: 'maybe' })).toThrow();
  });
});
