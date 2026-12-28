import { IMAGE_MEDIA_TYPES, type ImageMediaType, imageExtension, MAX_ATTACHMENT_BYTES, type TurnAttachment } from '@ando/protocol';

/** An image waiting in the composer: what goes on the wire plus what the chip shows. */
export type PendingAttachment = TurnAttachment & {
  /** Unique within the composer (chips' keys and removal). */
  id: number;
  bytes: number;
  /** A `data:` URL for the thumbnail. */
  url: string;
};

/** An image whose long edge is over this is scaled down before it is attached. */
export const RESIZE_OVER_EDGE = 2000;
/** The long edge a scaled image gets (the Messages API's recommended maximum). */
export const TARGET_EDGE = 1568;
/** An image over this many bytes is re-encoded even when its edges are fine. */
export const RESIZE_OVER_BYTES = 4 * 1024 * 1024;

const isImageType = (t: string): t is ImageMediaType => (IMAGE_MEDIA_TYPES as readonly string[]).includes(t);

/** The image files of a paste or drop, in order; anything else (text, other files) is ignored. */
export function imageFiles(dt: DataTransfer | null): File[] {
  if (dt === null) return [];
  const out: File[] = [];
  const seen = new Set<File>();
  const items = dt.items === undefined ? [] : [...dt.items];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const f = item.getAsFile();
    if (f !== null && isImageType(f.type) && !seen.has(f)) {
      seen.add(f);
      out.push(f);
    }
  }
  if (out.length === 0 && dt.files !== undefined) for (const f of [...dt.files]) if (isImageType(f.type)) out.push(f);
  return out;
}

/** 0 → "0 B", 950 → "950 B", 48_000 → "47 KB", 1_300_000 → "1.2 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

/**
 * Whether an image of `width`×`height` and `bytes` is scaled before it is attached, and to what long edge:
 * null leaves it as it is. Over the edge limit it shrinks to `TARGET_EDGE`; over the byte limit it is re-encoded,
 * at its own size when that is already within the target.
 */
export function decideResize(width: number, height: number, bytes: number): { edge: number } | null {
  const long = Math.max(width, height);
  if (long > RESIZE_OVER_EDGE) return { edge: TARGET_EDGE };
  if (bytes > RESIZE_OVER_BYTES) return { edge: Math.min(long, TARGET_EDGE) };
  return null;
}

/** A name for a pasted image, which the clipboard calls `image.png`: `pasted-<n>.<ext>`; a dropped file keeps its name. */
export function attachmentName(file: File, n: number): string {
  const type = isImageType(file.type) ? file.type : 'image/png';
  return file.name === '' || /^image\.(png|jpe?g|gif|webp)$/i.test(file.name) ? `pasted-${n}.${imageExtension(type)}` : file.name;
}

/** The browser pieces, injectable for tests (jsdom decodes no images). */
export type ImageTools = {
  /** The image's pixel size. */
  probe(file: Blob): Promise<{ width: number; height: number }>;
  /** The image scaled so its long edge is `edge`: PNG, or JPEG when PNG is still over `RESIZE_OVER_BYTES`. */
  scale(file: Blob, edge: number): Promise<Blob>;
  /** The blob as a `data:` URL. */
  toDataUrl(file: Blob): Promise<string>;
};

const loadBitmap = async (file: Blob): Promise<ImageBitmap> => createImageBitmap(file);

const canvasBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> =>
  new Promise((resolve, reject) => canvas.toBlob((b) => (b === null ? reject(new Error('could not encode the image')) : resolve(b)), type, quality));

export const browserImageTools: ImageTools = {
  async probe(file) {
    const bmp = await loadBitmap(file);
    try {
      return { width: bmp.width, height: bmp.height };
    } finally {
      bmp.close();
    }
  },
  async scale(file, edge) {
    const bmp = await loadBitmap(file);
    try {
      const k = Math.min(1, edge / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bmp.width * k));
      canvas.height = Math.max(1, Math.round(bmp.height * k));
      const ctx = canvas.getContext('2d');
      if (ctx === null) throw new Error('could not scale the image');
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const png = await canvasBlob(canvas, 'image/png');
      return png.size > RESIZE_OVER_BYTES ? canvasBlob(canvas, 'image/jpeg', 0.85) : png;
    } finally {
      bmp.close();
    }
  },
  toDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error ?? new Error('could not read the image'));
      r.readAsDataURL(file);
    });
  },
};

let nextId = 1;

/**
 * `file` as a pending attachment: scaled first when `decideResize` says so, then read as base64. Throws with a
 * readable message when the result is still over `MAX_ATTACHMENT_BYTES` or the type is not an image type.
 */
export async function fileToAttachment(file: File, n: number, tools: ImageTools = browserImageTools): Promise<PendingAttachment> {
  if (!isImageType(file.type)) throw new Error(`${file.name || 'the clipboard image'} is not a PNG, JPEG, GIF or WebP`);
  const name = attachmentName(file, n);
  let blob: Blob = file;
  const { width, height } = await tools.probe(file);
  const resize = decideResize(width, height, file.size);
  if (resize !== null) blob = await tools.scale(file, resize.edge);
  if (blob.size > MAX_ATTACHMENT_BYTES) throw new Error(`${name} is ${formatBytes(blob.size)}; images may be at most ${formatBytes(MAX_ATTACHMENT_BYTES)}`);
  const url = await tools.toDataUrl(blob);
  const comma = url.indexOf(',');
  const media_type = blob.type === '' ? file.type : blob.type;
  if (comma < 0 || !isImageType(media_type)) throw new Error(`could not read ${name}`);
  return { kind: 'image', media_type, name, data: url.slice(comma + 1), id: nextId++, bytes: blob.size, url };
}

/** The wire shape of a pending attachment (its chip-only fields dropped). */
export const toTurnAttachment = ({ kind, media_type, name, data }: PendingAttachment): TurnAttachment => ({ kind, media_type, name, data });
