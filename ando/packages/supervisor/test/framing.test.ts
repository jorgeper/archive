import { describe, expect, it } from 'vitest';
import { FrameParser, encodeFrame } from '../src/framing.js';

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'other';
  }
  return undefined;
};

describe('framing', () => {
  it('encodes one JSON object per line', () => {
    expect(encodeFrame({ id: '1', ok: true, result: null })).toBe('{"id":"1","ok":true,"result":null}\n');
  });

  it('reassembles frames split across chunks and keeps the partial tail', () => {
    const p = new FrameParser();
    const wire = encodeFrame({ id: '1', method: 'a', params: {} }) + encodeFrame({ id: '2', method: 'b', params: {} });
    const cut = 7;
    expect(p.push(Buffer.from(wire.slice(0, cut)))).toEqual([]);
    expect(p.push(Buffer.from(wire.slice(cut, -3)))).toEqual([{ id: '1', method: 'a', params: {} }]);
    expect(p.push(Buffer.from(wire.slice(-3)))).toEqual([{ id: '2', method: 'b', params: {} }]);
  });

  it('handles multi-byte characters split across chunks', () => {
    const p = new FrameParser();
    const bytes = Buffer.from(encodeFrame({ id: '1', ok: true, result: 'héllo ✓' }));
    expect(p.push(bytes.subarray(0, 32))).toEqual([]);
    expect(p.push(bytes.subarray(32))).toEqual([{ id: '1', ok: true, result: 'héllo ✓' }]);
  });

  it('rejects invalid JSON with E_VALIDATION', () => {
    expect(codeOf(() => new FrameParser().push(Buffer.from('{nope}\n')))).toBe('E_VALIDATION');
  });

  it('rejects a line longer than 32 MB (room for image attachments) even before its newline arrives', () => {
    const p = new FrameParser();
    expect(p.push(Buffer.alloc(16 * 1024 * 1024, 0x61))).toEqual([]);
    expect(codeOf(() => p.push(Buffer.alloc(16 * 1024 * 1024 + 1, 0x61)))).toBe('E_VALIDATION');
  });
});
