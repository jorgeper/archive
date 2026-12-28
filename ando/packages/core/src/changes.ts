import type { Change } from '@ando/protocol';
import { nowIso } from './time.js';

/** In-process fan-out of registry and session mutations. Listener throws never reach the emitter. */
export class ChangeFeed {
  private readonly listeners = new Set<(c: Change) => void>();

  subscribe(fn: (c: Change) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  emit(c: Omit<Change, 'ts'>): Change {
    const change: Change = { ...c, ts: nowIso() };
    for (const fn of [...this.listeners]) {
      try {
        fn(change);
      } catch {
        // A misbehaving listener must never break the emitter or other listeners.
      }
    }
    return change;
  }
}
