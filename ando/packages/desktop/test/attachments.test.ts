// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  attachmentName,
  decideResize,
  fileToAttachment,
  formatBytes,
  imageFiles,
  type ImageTools,
  RESIZE_OVER_BYTES,
  RESIZE_OVER_EDGE,
  TARGET_EDGE,
  toTurnAttachment,
} from '../src/tabs/sessions/attachments.js';

const file = (name: string, type: string, bytes = 16): File => new File([new Uint8Array(bytes)], name, { type });

/** Image tools that never decode: a fixed size, a scale that returns `scaled`, and base64 of the blob's bytes. */
function tools(size: { width: number; height: number }, scaled?: Blob): ImageTools & { scaledTo: number[] } {
  const t = {
    scaledTo: [] as number[],
    probe: async () => size,
    scale: async (_f: Blob, edge: number) => {
      t.scaledTo.push(edge);
      return scaled ?? new Blob([new Uint8Array(8)], { type: 'image/png' });
    },
    toDataUrl: async (b: Blob) => `data:${b.type};base64,${Buffer.from(await b.arrayBuffer()).toString('base64')}`,
  };
  return t;
}

/** A DataTransfer-shaped object: `items` the way the clipboard gives them, `files` the way a drop does. */
const transfer = (files: File[], withItems = true): DataTransfer =>
  ({
    items: withItems ? files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })) : undefined,
    files,
    types: files.length > 0 ? ['Files'] : ['text/plain'],
  }) as unknown as DataTransfer;

describe('imageFiles', () => {
  it('keeps the image files of a paste (items) or a drop (files only), in order, and nothing else', () => {
    const png = file('a.png', 'image/png');
    const txt = file('notes.txt', 'text/plain');
    const webp = file('b.webp', 'image/webp');
    expect(imageFiles(transfer([txt, png, webp]))).toEqual([png, webp]);
    expect(imageFiles(transfer([png, txt], false))).toEqual([png]);
    expect(imageFiles(transfer([file('x.svg', 'image/svg+xml'), file('d.pdf', 'application/pdf')]))).toEqual([]);
    expect(imageFiles(null)).toEqual([]);
  });
});

describe('formatBytes', () => {
  it('B, KB, MB with one decimal', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(950)).toBe('950 B');
    expect(formatBytes(48_000)).toBe('47 KB');
    expect(formatBytes(1_300_000)).toBe('1.2 MB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB');
  });
});

describe('decideResize', () => {
  it('leaves a small image alone', () => {
    expect(decideResize(1200, 800, 300_000)).toBeNull();
    expect(decideResize(RESIZE_OVER_EDGE, 10, RESIZE_OVER_BYTES)).toBeNull();
  });
  it('shrinks a large image to the target edge', () => {
    expect(decideResize(4000, 2000, 300_000)).toEqual({ edge: TARGET_EDGE });
    expect(decideResize(100, 2001, 300_000)).toEqual({ edge: TARGET_EDGE });
  });
  it('re-encodes a heavy image at its own size when that is already within the target', () => {
    expect(decideResize(1000, 500, RESIZE_OVER_BYTES + 1)).toEqual({ edge: 1000 });
    expect(decideResize(1800, 500, RESIZE_OVER_BYTES + 1)).toEqual({ edge: TARGET_EDGE });
  });
});

describe('attachmentName', () => {
  it('names a clipboard image pasted-<n>.<ext> and keeps a dropped file name', () => {
    expect(attachmentName(file('image.png', 'image/png'), 3)).toBe('pasted-3.png');
    expect(attachmentName(file('', 'image/jpeg'), 1)).toBe('pasted-1.jpg');
    expect(attachmentName(file('Screenshot 2026-11-10.png', 'image/png'), 1)).toBe('Screenshot 2026-11-10.png');
  });
});

describe('fileToAttachment', () => {
  it('reads a small image as base64 with a data URL thumbnail, without scaling', async () => {
    const f = new File([Buffer.from('hello png')], 'image.png', { type: 'image/png' });
    const t = tools({ width: 800, height: 600 });
    const a = await fileToAttachment(f, 1, t);
    expect(a).toMatchObject({ kind: 'image', media_type: 'image/png', name: 'pasted-1.png', bytes: 9, data: Buffer.from('hello png').toString('base64') });
    expect(a.url).toBe(`data:image/png;base64,${a.data}`);
    expect(t.scaledTo).toEqual([]);
    expect(toTurnAttachment(a)).toEqual({ kind: 'image', media_type: 'image/png', name: 'pasted-1.png', data: a.data });
  });

  it('scales a large image first and attaches the scaled bytes under their type', async () => {
    const f = file('big.png', 'image/png', 100);
    const scaled = new Blob([Buffer.from('jpeg!')], { type: 'image/jpeg' });
    const t = tools({ width: 5000, height: 3000 }, scaled);
    const a = await fileToAttachment(f, 1, t);
    expect(t.scaledTo).toEqual([TARGET_EDGE]);
    expect(a).toMatchObject({ media_type: 'image/jpeg', name: 'big.png', bytes: 5, data: Buffer.from('jpeg!').toString('base64') });
  });

  it('refuses an image still over 5 MB after scaling, and a non-image type', async () => {
    const huge = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/png' });
    await expect(fileToAttachment(file('huge.png', 'image/png', 10), 1, tools({ width: 9000, height: 9000 }, huge))).rejects.toThrow(
      'huge.png is 5 MB; images may be at most 5 MB',
    );
    await expect(fileToAttachment(file('d.pdf', 'application/pdf'), 1, tools({ width: 1, height: 1 }))).rejects.toThrow('d.pdf is not a PNG, JPEG, GIF or WebP');
  });
});
