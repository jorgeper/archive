import net from 'node:net';
import { DEFAULT_CONNECT_TIMEOUT_MS, ProtocolClient } from '@ando/client';
import type { AndoHome } from '@ando/core';
import { ensureSupervisor } from './autostart.js';
import { SocketTransport } from './socket-transport.js';

export { DEFAULT_CONNECT_TIMEOUT_MS };

/** The CLI's supervisor client: `ProtocolClient` over the Unix socket, with optional supervisor autostart. */
export class Client extends ProtocolClient {
  private constructor(private readonly socket: net.Socket) {
    super(new SocketTransport(socket));
  }

  /** Ensures a supervisor is running (optionally starting it), then connects and completes the hello handshake. */
  static async connect(
    home: AndoHome,
    opts: { autostart: boolean; clientName: string; timeoutMs?: number },
  ): Promise<Client> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    await ensureSupervisor(home, { autostart: opts.autostart, timeoutMs });
    const client = new Client(net.connect(home.socketPath()));
    try {
      await client.handshake(opts.clientName, timeoutMs);
    } catch (err) {
      client.close();
      throw err;
    }
    return client;
  }

  /** Test hook: drops the socket abruptly, the way a lost connection would (no `end`, unlike `close`). */
  destroySocket(): void {
    this.socket.destroy();
  }
}
