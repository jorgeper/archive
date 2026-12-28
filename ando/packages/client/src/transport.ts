/**
 * A line-oriented connection to the supervisor. `send` takes one complete NDJSON line (trailing `\n` included);
 * `onFrame` receives each incoming line already `JSON.parse`d. `onClose` may fire more than once and after `close()`.
 */
export type Transport = {
  send(line: string): void;
  close(): void;
  onFrame(cb: (frame: unknown) => void): void;
  onClose(cb: (reason: string) => void): void;
};
