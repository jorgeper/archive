import { useSyncExternalStore } from 'react';
import type { DesktopModel } from '../model/model.js';
import type { DesktopSnapshot } from '../model/snapshot.js';

/** The model's current snapshot; re-renders on every patch (the snapshot is immutable, so React compares by identity). */
export function useSnapshot(model: Pick<DesktopModel, 'subscribe' | 'getSnapshot'>): DesktopSnapshot {
  return useSyncExternalStore(model.subscribe, model.getSnapshot);
}
