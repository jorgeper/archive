import { AndoError, type Frame } from '@ando/protocol';

/** Longest accepted line, newline excluded. */
export const MAX_FRAME_BYTES = 32 * 1024 * 1024;

export function encodeFrame(f: Frame): string {
  return `${JSON.stringify(f)}\n`;
}

/**
 * Splits an NDJSON byte stream into parsed frames. Bytes are buffered (not decoded per chunk) so a
 * multi-byte character split across chunks survives. Throws `E_VALIDATION` on oversized or invalid lines.
 */
export class FrameParser {
  private pending: Buffer[] = [];
  private pendingBytes = 0;

  push(chunk: Buffer): Frame[] {
    const frames: Frame[] = [];
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, start);
      if (nl === -1) break;
      const part = chunk.subarray(start, nl);
      this.checkSize(part.length);
      const line = this.pending.length === 0 ? part : Buffer.concat([...this.pending, part]);
      this.pending = [];
      this.pendingBytes = 0;
      start = nl + 1;
      if (line.length > 0) frames.push(parseLine(line));
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start);
      this.checkSize(rest.length);
      this.pending.push(Buffer.from(rest));
      this.pendingBytes += rest.length;
    }
    return frames;
  }

  private checkSize(extra: number): void {
    if (this.pendingBytes + extra > MAX_FRAME_BYTES) {
      throw new AndoError('E_VALIDATION', 'frame too large', { max_bytes: MAX_FRAME_BYTES });
    }
  }
}

function parseLine(line: Buffer): Frame {
  try {
    return JSON.parse(line.toString('utf8')) as Frame;
  } catch {
    throw new AndoError('E_VALIDATION', 'invalid frame');
  }
}
