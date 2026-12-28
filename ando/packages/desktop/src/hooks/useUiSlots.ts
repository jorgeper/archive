import { createContext, useContext, useEffect, useRef } from 'react';
import type { UiSlots } from '../ui-controls.js';

export type SlotRegistry = { current: UiSlots; register(slots: UiSlots): () => void };

/** A registry the shell reads its `UiSlots` from; each `register` returns its own unregister. */
export function createSlotRegistry(): SlotRegistry {
  const registry: SlotRegistry = {
    current: {},
    register(slots) {
      registry.current = { ...registry.current, ...slots };
      return () => {
        const next = { ...registry.current } as Record<string, unknown>;
        for (const [k, fn] of Object.entries(slots)) if (next[k] === fn) delete next[k];
        registry.current = next as UiSlots;
      };
    },
  };
  return registry;
}

export const UiSlotsContext = createContext<SlotRegistry | null>(null);

/**
 * Provides `UiControls` members from a tab (e.g. the Agents tab's `saveAgentForm`) while it is mounted. The latest
 * render's functions are always the ones called, so they may close over state.
 */
export function useUiSlots(slots: UiSlots): void {
  const registry = useContext(UiSlotsContext);
  const latest = useRef(slots);
  latest.current = slots;
  const keys = Object.keys(slots).sort().join(',');
  useEffect(() => {
    if (registry === null) return;
    const wrappers = Object.fromEntries(
      keys
        .split(',')
        .filter((k) => k !== '')
        .map((k) => [k, (...args: unknown[]) => (latest.current as Record<string, (...a: unknown[]) => unknown>)[k]?.(...args)]),
    ) as UiSlots;
    return registry.register(wrappers);
  }, [registry, keys]);
}
