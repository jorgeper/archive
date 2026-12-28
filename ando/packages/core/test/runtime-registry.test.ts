import { describe, expect, it } from 'vitest';
import { type RuntimeAdapter, RuntimeRegistry } from '../src/index.js';

const adapter = (name: 'fake' | 'claude-code'): RuntimeAdapter => ({ name }) as RuntimeAdapter;

describe('RuntimeRegistry', () => {
  it('throws E_UNSUPPORTED for unknown harness', () => {
    try {
      new RuntimeRegistry().get('fake');
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ code: 'E_UNSUPPORTED', details: { harness: 'fake' } });
    }
  });
  it('registers, replaces duplicates and lists names', () => {
    const reg = new RuntimeRegistry();
    const a = adapter('fake');
    const b = adapter('fake');
    reg.register(a);
    reg.register(b);
    reg.register(adapter('claude-code'));
    expect(reg.get('fake')).toBe(b);
    expect(reg.names()).toEqual(['fake', 'claude-code']);
  });
});
