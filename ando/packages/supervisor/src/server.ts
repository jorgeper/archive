import fs from 'node:fs';
import net from 'node:net';
import type { AndoApp } from '@ando/core';
import { AndoError, type Frame, type Hello, PROTOCOL_VERSION, type Push, type Request, type Response } from '@ando/protocol';
import { FrameParser, encodeFrame } from './framing.js';
import { type LogFn, type Router, createRouter } from './router.js';
import { ConnectionSubscriptions } from './subscriptions.js';

export type SupervisorServerOptions = {
  socketPath: string;
  /** Reported in `hello_ok.server_version`. */
  version: string;
  log?: LogFn;
  /** Per-connection outbound frames not yet accepted by the socket (default 2000). */
  maxQueuedFrames?: number;
  /** Per-connection outbound bytes not yet accepted by the socket (default 8 MB). */
  maxQueuedBytes?: number;
  /** A connection that sends no valid hello within this many ms is ended (default 5000). */
  handshakeTimeoutMs?: number;
  /** On `win32` the endpoint is a named pipe, not a file: no lstat/rm/chmod of it (default `process.platform`). */
  platform?: NodeJS.Platform;
};

export const DEFAULT_MAX_QUEUED_FRAMES = 2000;
export const DEFAULT_MAX_QUEUED_BYTES = 8 * 1024 * 1024;
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5000;
/** How long a connection being closed with final frames may take to flush them. */
const FINAL_FRAME_GRACE_MS = 1000;
/** A replay waits while at least this many frames are queued (capped at a quarter of the frame limit). */
const REPLAY_LOW_WATER = 256;
/** Fraction of `maxQueuedBytes` a replay may fill before it waits for the socket to drain. */
const REPLAY_LOW_WATER_BYTES_DIVISOR = 4;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function asHello(f: unknown): Hello | null {
  if (!isObject(f) || f['hello'] !== 1 || f['protocol'] !== PROTOCOL_VERSION) return null;
  const client = f['client'];
  return typeof client === 'string' && client !== '' ? (f as Hello) : null;
}

function asRequest(f: unknown): Request | null {
  if (!isObject(f) || typeof f['id'] !== 'string' || typeof f['method'] !== 'string') return null;
  const key = f['idempotency_key'];
  if (key !== undefined && (typeof key !== 'string' || key === '')) return null;
  return f as Request;
}

const errorResponse = (id: string, err: AndoError): Response => ({ id, ok: false, error: err.toJSON() });

class Connection {
  client: string | null = null;
  readonly subscriptions: ConnectionSubscriptions;
  readonly closed: Promise<void>;
  private readonly parser = new FrameParser();
  private writeQueue: string[] = [];
  private queuedBytes = 0;
  private awaitingDrain = false;
  private dead = false;
  private graceTimer: NodeJS.Timeout | null = null;
  private handshakeTimer: NodeJS.Timeout | null;
  private readonly lowWater: number;
  private readonly lowWaterBytes: number;
  private waiters: Array<() => void> = [];

  constructor(
    readonly id: number,
    readonly socket: net.Socket,
    private readonly owner: SupervisorServer,
    private readonly limits: { frames: number; bytes: number },
    handshakeTimeoutMs: number,
  ) {
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (this.client !== null) return;
      owner.log('warn', `connection ${this.label}: handshake timeout`);
      this.fatal(errorResponse('?', new AndoError('E_VALIDATION', 'handshake timeout')));
    }, handshakeTimeoutMs);
    this.handshakeTimer.unref();
    this.lowWater = Math.max(1, Math.min(REPLAY_LOW_WATER, Math.floor(limits.frames / 4)));
    this.lowWaterBytes = Math.max(1, Math.floor(limits.bytes / REPLAY_LOW_WATER_BYTES_DIVISOR));
    this.subscriptions = new ConnectionSubscriptions(
      owner.app,
      {
        send: (push) => this.write(push),
        writable: () => this.writable(),
        waitWritable: () => this.waitWritable(),
        overflow: () => this.dropSlowConsumer(),
      },
      limits,
    );
    this.closed = new Promise((resolve) => socket.once('close', () => resolve()));
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', (err) => owner.log('info', `connection ${this.label} error: ${err.message}`));
    socket.once('close', () => this.onClose());
  }

  get label(): string {
    return this.client ?? `#${this.id}`;
  }

  /** Queues a frame; false once the connection is gone or has just been dropped for overflowing. */
  write(frame: Frame): boolean {
    if (this.dead) return false;
    const data = encodeFrame(frame);
    const bytes = Buffer.byteLength(data);
    if (this.writeQueue.length + 1 > this.limits.frames || this.queuedBytes + bytes > this.limits.bytes) {
      this.dropSlowConsumer();
      return false;
    }
    this.writeQueue.push(data);
    this.queuedBytes += bytes;
    this.pump();
    return true;
  }

  /**
   * True when a replay may queue another frame now: both the frame and the byte low-water marks hold.
   * Also true once dead, so waiting replays wake and stop.
   */
  writable(): boolean {
    return this.dead || (this.writeQueue.length < this.lowWater && this.queuedBytes < this.lowWaterBytes);
  }

  waitWritable(): Promise<void> {
    if (this.writable()) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  destroy(): void {
    this.markDead();
    this.socket.destroy();
  }

  private pump(): void {
    while (!this.awaitingDrain && !this.dead) {
      const data = this.writeQueue.shift();
      if (data === undefined) break;
      this.queuedBytes -= Buffer.byteLength(data);
      if (!this.socket.write(data)) {
        this.awaitingDrain = true;
        this.socket.once('drain', () => {
          this.awaitingDrain = false;
          this.pump();
        });
      }
    }
    this.wake();
  }

  private wake(): void {
    if (this.waiters.length === 0 || !this.writable()) return;
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  /** Stops all queueing and subscriptions; wakes any replay waiting on the queue so it can stop. */
  private markDead(): void {
    this.dead = true;
    this.subscriptions.closeAll();
    this.writeQueue = [];
    this.queuedBytes = 0;
    this.wake();
  }

  private dropSlowConsumer(): void {
    if (this.dead) return;
    const subscriptions = this.subscriptions.ids();
    this.owner.log('warn', `slow_consumer: disconnecting ${this.label}`, { client: this.label, subscriptions });
    this.closeWith(subscriptions.map((subscription): Push => ({ push: 'subscription.ended', subscription, reason: 'slow_consumer' })));
  }

  /** Sends one last frame (dropping anything still queued), then closes. */
  private fatal(frame: Frame): void {
    if (this.dead) return;
    this.closeWith([frame]);
  }

  /**
   * Drops the queue, ends the socket with `frames` (best effort), and destroys it once they are flushed or
   * after a short grace period: a peer that never reads cannot hold the connection open.
   */
  private closeWith(frames: Frame[]): void {
    this.markDead();
    this.graceTimer = setTimeout(() => this.socket.destroy(), FINAL_FRAME_GRACE_MS);
    this.graceTimer.unref();
    this.socket.end(frames.map(encodeFrame).join(''), () => this.socket.destroy());
  }

  private onData(chunk: Buffer): void {
    if (this.dead) return;
    let frames: Frame[];
    try {
      frames = this.parser.push(chunk);
    } catch (err) {
      const error = err instanceof AndoError ? err : new AndoError('E_VALIDATION', 'invalid frame');
      this.owner.log('warn', `connection ${this.label}: ${error.message}`);
      this.fatal(errorResponse('?', error));
      return;
    }
    for (const frame of frames) {
      if (this.dead) return;
      this.onFrame(frame);
    }
  }

  /** `frame` is whatever JSON the peer sent; nothing about its shape is trusted. */
  private onFrame(frame: unknown): void {
    if (this.client === null) {
      const hello = asHello(frame);
      if (hello === null) {
        const got = isObject(frame) ? frame['protocol'] : undefined;
        this.fatal(
          errorResponse(
            '?',
            new AndoError('E_PROTOCOL_VERSION', `Expected hello with protocol ${PROTOCOL_VERSION}`, {
              expected: PROTOCOL_VERSION,
              ...(typeof got === 'number' ? { received: got } : {}),
            }),
          ),
        );
        return;
      }
      this.clearHandshakeTimer();
      this.client = `${hello.client}#${this.id}`;
      this.write({ hello_ok: true, protocol: PROTOCOL_VERSION, server_version: this.owner.version, pid: process.pid });
      this.owner.log('info', `client connected: ${this.client}`);
      return;
    }
    const req = asRequest(frame);
    if (req === null) {
      const id = isObject(frame) && typeof frame['id'] === 'string' ? frame['id'] : '?';
      this.write(errorResponse(id, new AndoError('E_VALIDATION', 'invalid request frame')));
      return;
    }
    void this.handle(req, this.client);
  }

  private async handle(req: Request, client: string): Promise<void> {
    let res: Response;
    try {
      const result = await this.owner.router.dispatch(req, { client, subscriptions: this.subscriptions });
      res = { id: req.id, ok: true, result };
    } catch (err) {
      res = errorResponse(req.id, err instanceof AndoError ? err : new AndoError('E_INTERNAL', 'internal error'));
    }
    try {
      this.write(res);
    } catch (err) {
      // e.g. a result JSON.stringify cannot encode (BigInt, cycles)
      const message = err instanceof Error ? err.message : String(err);
      this.owner.log('error', `cannot encode response to ${req.method}: ${message}`, { method: req.method, client });
      this.write(errorResponse(req.id, new AndoError('E_INTERNAL', `cannot encode result: ${message}`)));
    }
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer === null) return;
    clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
  }

  private onClose(): void {
    if (this.graceTimer !== null) clearTimeout(this.graceTimer);
    this.clearHandshakeTimer();
    this.markDead();
    this.owner.forget(this);
    if (this.client !== null) {
      try {
        this.owner.app.onClientDisconnect(this.client);
      } catch (err) {
        this.owner.log('error', `onClientDisconnect failed for ${this.client}`, {
          message: err instanceof Error ? err.message : String(err),
        });
      }
      this.owner.log('info', `client disconnected: ${this.client}`);
    }
  }
}

/** NDJSON-over-Unix-socket front door of the supervisor: handshake, routing, subscriptions, backpressure. */
export class SupervisorServer {
  readonly router: Router;
  readonly log: LogFn;
  readonly version: string;
  private readonly server: net.Server;
  private readonly live = new Set<Connection>();
  private readonly limits: { frames: number; bytes: number };
  private readonly handshakeTimeoutMs: number;
  private nextConnId = 1;
  private listening = false;
  private closing = false;

  constructor(
    readonly app: AndoApp,
    private readonly opts: SupervisorServerOptions,
  ) {
    this.log = opts.log ?? (() => {});
    this.version = opts.version;
    this.limits = {
      frames: opts.maxQueuedFrames ?? DEFAULT_MAX_QUEUED_FRAMES,
      bytes: opts.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES,
    };
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.router = createRouter(app, { log: this.log });
    this.server = net.createServer((socket) => {
      if (this.closing) {
        socket.destroy();
        return;
      }
      this.live.add(new Connection(this.nextConnId++, socket, this, this.limits, this.handshakeTimeoutMs));
    });
    this.server.on('error', (err) => this.log('error', `server error: ${err.message}`));
  }

  get connections(): number {
    return this.live.size;
  }

  async listen(): Promise<void> {
    const { socketPath } = this.opts;
    const isFile = this.socketIsFile();
    try {
      if (isFile && fs.lstatSync(socketPath).isSocket()) fs.rmSync(socketPath, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => reject(err);
      this.server.once('error', onError);
      this.server.listen(socketPath, () => {
        this.server.off('error', onError);
        resolve();
      });
    });
    this.listening = true;
    if (isFile) fs.chmodSync(socketPath, 0o600);
    this.log('info', `listening on ${socketPath}`);
  }

  /** Stops accepting first, then drops every connection, then removes the socket file. */
  async close(): Promise<void> {
    this.closing = true;
    const wasListening = this.listening;
    this.listening = false;
    const stopped = wasListening ? new Promise<void>((resolve) => this.server.close(() => resolve())) : Promise.resolve();
    const conns = [...this.live];
    for (const c of conns) c.destroy();
    await Promise.all(conns.map((c) => c.closed));
    await stopped;
    if (wasListening && this.socketIsFile()) fs.rmSync(this.opts.socketPath, { force: true });
  }

  /** A Unix socket is a file to replace, chmod and remove; a Windows named pipe is not. */
  private socketIsFile(): boolean {
    return (this.opts.platform ?? process.platform) !== 'win32';
  }

  /** @internal Called by a connection once its socket has closed. */
  forget(conn: Connection): void {
    this.live.delete(conn);
  }
}
