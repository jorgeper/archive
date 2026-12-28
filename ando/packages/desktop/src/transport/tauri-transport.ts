import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Transport } from './transport.js';

type LinesEvent = { conn_id: number; lines: string[] };
type ClosedEvent = { conn_id: number; reason: string };

/**
 * Opens the supervisor socket through the Rust `connect` command. Rust emits `ando://lines` (batched NDJSON lines)
 * and `ando://closed` for every connection, so each event is filtered by `conn_id`.
 */
export async function connectTauri(socketPath: string): Promise<Transport> {
  const frameCbs: Array<(frame: unknown) => void> = [];
  const closeCbs: Array<(reason: string) => void> = [];
  let connId: number | undefined;
  let closedReason: string | undefined;
  // Events can arrive between `connect` spawning the reader and its id reaching us; they wait here.
  const early: Array<() => void> = [];

  const finish = (reason: string): void => {
    if (closedReason !== undefined) return;
    closedReason = reason;
    unlistenLines();
    unlistenClosed();
    for (const cb of closeCbs) cb(reason);
  };

  const onLines = (e: LinesEvent): void => {
    for (const line of e.lines) {
      if (closedReason !== undefined) return;
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        void invoke('close', { connId: e.conn_id });
        finish('malformed frame');
        return;
      }
      for (const cb of frameCbs) cb(frame);
    }
  };

  const unlistenLines = await listen<LinesEvent>('ando://lines', ({ payload }) => {
    if (connId === undefined) early.push(() => payload.conn_id === connId && onLines(payload));
    else if (payload.conn_id === connId) onLines(payload);
  });
  const unlistenClosed = await listen<ClosedEvent>('ando://closed', ({ payload }) => {
    if (connId === undefined) early.push(() => payload.conn_id === connId && finish(payload.reason));
    else if (payload.conn_id === connId) finish(payload.reason);
  });

  try {
    connId = await invoke<number>('connect', { path: socketPath });
  } catch (err) {
    unlistenLines();
    unlistenClosed();
    throw err;
  }
  for (const replay of early.splice(0)) replay();

  return {
    send(line) {
      if (closedReason !== undefined) return;
      invoke('send', { connId, line }).catch((err: unknown) => finish(`send failed: ${String(err)}`));
    },
    close() {
      if (closedReason !== undefined) return;
      void invoke('close', { connId });
      finish('closed');
    },
    onFrame(cb) {
      frameCbs.push(cb);
    },
    onClose(cb) {
      if (closedReason !== undefined) cb(closedReason);
      else closeCbs.push(cb);
    },
  };
}
