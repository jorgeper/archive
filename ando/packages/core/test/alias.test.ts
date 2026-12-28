import { isId, newId } from '@ando/protocol';

describe('workspace alias', () => {
  it('resolves @ando/protocol to source without a build', () => {
    expect(isId(newId('ag'), 'ag')).toBe(true);
  });
});
