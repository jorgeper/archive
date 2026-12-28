import { AndoError, ErrorCodes } from '../src/index.js';

describe('errors', () => {
  it('maps codes to exit codes', () => {
    expect(new AndoError('E_NOT_FOUND', 'x').exitCode).toBe(3);
    expect(new AndoError('E_INTERNAL', 'x').exitCode).toBe(1);
    expect(ErrorCodes.E_RUNTIME).toBe(8);
  });
  it('toJSON omits details when undefined', () => {
    const json = new AndoError('E_NOT_FOUND', 'x').toJSON();
    expect(json).toEqual({ code: 'E_NOT_FOUND', message: 'x' });
    expect('details' in json).toBe(false);
  });
  it('toJSON includes details when given', () => {
    expect(new AndoError('E_BUSY', 'b', { a: 1 }).toJSON().details).toEqual({ a: 1 });
  });
});
