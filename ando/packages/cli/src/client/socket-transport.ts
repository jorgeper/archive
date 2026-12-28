import type net from 'node:net';
import type { Transport } from '@ando/client';
import { FrameParser } from '@ando/supervisor';

/** `Transport` over a Node `net.Socket`: NDJSON parsed with `FrameParser`; a bad frame closes with `bad frame`. */
export class SocketTransport implements Transport {
  private readonly parser = new FrameParser();
  private readonly frameCbs: Array<(frame: unknown) => void> = [];
  private readonly closeCbs: Array<(reason: string) => void> = [];
  private closedReason: string | undefined;

  constructor(private readonly socket: net.Socket) {
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', (err: Error) => this.finish(`error: ${err.message}`));
    socket.on('close', () => this.finish('closed'));
  }

  send(line: string): void {
    if (this.closedReason !== undefined) return;
    this.socket.write(line);
  }

  close(): void {
    this.closeWith('closed');
  }

  onFrame(cb: (frame: unknown) => void): void {
    this.frameCbs.push(cb);
  }

  onClose(cb: (reason: string) => void): void {
    if (this.closedReason !== undefined) cb(this.closedReason);
    else this.closeCbs.push(cb);
  }

  private onData(chunk: Buffer): void {
    let frames: unknown[];
    try {
      frames = this.parser.push(chunk);
    } catch {
      this.closeWith('bad frame');
      return;
    }
    for (const f of frames) {
      if (this.closedReason !== undefined) return;
      for (const cb of this.frameCbs) cb(f);
    }
  }

  private closeWith(reason: string): void {
    if (this.closedReason !== undefined) return;
    this.socket.end();
    this.socket.destroy();
    this.finish(reason);
  }

  private finish(reason: string): void {
    if (this.closedReason !== undefined) return;
    this.closedReason = reason;
    for (const cb of this.closeCbs) cb(reason);
  }
}
