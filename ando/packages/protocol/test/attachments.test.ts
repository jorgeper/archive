import { describe, expect, it } from 'vitest';
import { base64Bytes, imageExtension, MAX_ATTACHMENTS_PER_TURN, TurnAttachmentSchema, TurnAttachmentsSchema } from '../src/index.js';

const png = { kind: 'image', media_type: 'image/png', name: 'shot.png', data: 'iVBORw0KGgo=' };

describe('TurnAttachmentSchema', () => {
  it('accepts a base64 image', () => {
    expect(TurnAttachmentSchema.parse(png)).toEqual(png);
  });
  it('rejects a media type outside the four image types', () => {
    expect(() => TurnAttachmentSchema.parse({ ...png, media_type: 'application/pdf' })).toThrow();
  });
  it('rejects data that is not base64', () => {
    expect(() => TurnAttachmentSchema.parse({ ...png, data: 'not base64!' })).toThrow(/base64/);
  });
  it('rejects data over the size limit', () => {
    const big = 'A'.repeat(Math.ceil((5 * 1024 * 1024) / 3) * 4 + 4);
    expect(() => TurnAttachmentSchema.parse({ ...png, data: big })).toThrow(/5 MB/);
  });
  it('rejects more than the per-turn maximum', () => {
    expect(() => TurnAttachmentsSchema.parse(Array.from({ length: MAX_ATTACHMENTS_PER_TURN + 1 }, () => png))).toThrow(/at most 10/);
    expect(TurnAttachmentsSchema.parse([])).toEqual([]);
  });
});

describe('base64Bytes', () => {
  it('counts decoded bytes from the length and padding', () => {
    expect(base64Bytes(Buffer.from('abc').toString('base64'))).toBe(3);
    expect(base64Bytes(Buffer.from('abcd').toString('base64'))).toBe(4);
    expect(base64Bytes(Buffer.from('abcde').toString('base64'))).toBe(5);
  });
});

describe('imageExtension', () => {
  it('maps media types to extensions', () => {
    expect(imageExtension('image/png')).toBe('png');
    expect(imageExtension('image/jpeg')).toBe('jpg');
    expect(imageExtension('image/webp')).toBe('webp');
  });
});
