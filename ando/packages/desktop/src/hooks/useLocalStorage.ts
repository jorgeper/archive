import { useCallback, useState } from 'react';

/** State persisted as JSON under `key`; a missing, unreadable or invalid entry falls back to `initial`. */
export function useLocalStorage<T>(
  key: string,
  initial: T,
  isValid: (v: unknown) => v is T = (v): v is T => v !== undefined,
): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (isValid(parsed)) return parsed;
      }
    } catch {
      // storage blocked or corrupt JSON: use the default
    }
    return initial;
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // storage full or blocked: the in-memory value still applies
      }
    },
    [key],
  );
  return [value, set];
}
