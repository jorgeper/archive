import net from 'node:net';
import { AndoError, type ErrorCode, type Frame, type Push, type Response, PROTOCOL_VERSION } from '@ando/protocol';
import { FrameParser, encodeFrame } from '../../src/framing.js';

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isPush = (f: Frame): f is Push => isObject(f) && 'push' in f;
const isResponse = (f: Frame): f is Response => isObject(f) && 'ok' in f && 'id' in f;

export function errorFrom(res: Extract<Response, { ok: false }>): AndoError {
  return new AndoError(res.error.code as ErrorCode, res.error.message, res.error.details);
}

/** Minimal NDJSON client for the supervisor tests. Pushes may arrive before the response that created them. */
export class TestClient {
  readonly pushes: Push[] = [];
  readonly closed: Promise<void>;
  private readonly pending = new Map<string, Pending>();
  private readonly parser = new FrameParser();
  private next = 1;
  private onFrame: ((f: Frame) => void) | null = null;

  private constructor(private readonly socket: net.Socket) {
    this.closed = new Promise((resolve) => socket.once('close', () => resolve()));
    socket.on('data', (chunk: Buffer) => {
      for (const f of this.parser.push(chunk)) this.handle(f);
    });
    socket.on('error', () => {
      // close follows; pending calls are rejected there
    });
    socket.on('close', () => {
      for (const p of this.pending.values()) p.reject(new AndoError('E_SERVER_UNAVAILABLE', 'connection closed'));
      this.pending.clear();
    });
  }

  static connect(socketPath: string, client = 'test', protocol: number = PROTOCOL_VERSION): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPath);
      const c = new TestClient(socket);
      const fail = (): void => reject(new AndoError('E_SERVER_UNAVAILABLE', 'closed before hello_ok'));
      socket.once('close', fail);
      c.onFrame = (f) => {
        c.onFrame = null;
        socket.off('close', fail);
        if (isObject(f) && 'hello_ok' in f) resolve(c);
        else {
          reject(isResponse(f) && !f.ok ? errorFrom(f) : new Error(`unexpected first frame ${JSON.stringify(f)}`));
          socket.destroy();
        }
      };
      socket.once('connect', () => socket.write(encodeFrame({ hello: 1, protocol, client })));
    });
  }

  call(method: string, params: unknown, opts: { idempotencyKey?: string } = {}): Promise<unknown> {
    const id = String(this.next++);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const req = opts.idempotencyKey === undefined
        ? { id, method, params }
        : { id, method, params, idempotency_key: opts.idempotencyKey };
      this.socket.write(encodeFrame(req));
    });
  }

  async waitForPush(pred: (p: Push) => boolean, ms = 2000): Promise<Push> {
    const deadline = Date.now() + ms;
    for (;;) {
      const hit = this.pushes.find(pred);
      if (hit !== undefined) return hit;
      if (Date.now() > deadline) throw new Error(`waitForPush timed out after ${ms} ms`);
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  /** Stops reading from the socket so the server's outbound queue backs up. */
  pause(): void {
    this.socket.pause();
  }

  resume(): void {
    this.socket.resume();
  }

  end(): void {
    this.socket.end();
  }

  private handle(f: Frame): void {
    if (this.onFrame !== null) {
      this.onFrame(f);
      return;
    }
    if (isPush(f)) {
      this.pushes.push(f);
      return;
    }
    if (isResponse(f)) {
      const p = this.pending.get(f.id);
      if (p === undefined) return;
      this.pending.delete(f.id);
      if (f.ok) p.resolve(f.result);
      else p.reject(errorFrom(f));
    }
  }
}
