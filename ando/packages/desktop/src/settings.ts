import { useSyncExternalStore } from 'react';

/** How the agent's Markdown is drawn in the log: like Claude Code's terminal, or like a document. */
export type MarkdownStyle = 'terminal' | 'document';
export const MARKDOWN_STYLES: ReadonlyArray<{ id: MarkdownStyle; label: string }> = [
  { id: 'terminal', label: 'Terminal (like Claude Code)' },
  { id: 'document', label: 'Document' },
];

/** The app's own settings (spec §11.2, plan D5), kept in localStorage under `ando.settings`. */
export type Settings = { notifications: boolean; home: string | null; markdown: MarkdownStyle };

export const SETTINGS_KEY = 'ando.settings';
export const DEFAULT_SETTINGS: Settings = { notifications: true, home: null, markdown: 'terminal' };

export const isMarkdownStyle = (v: unknown): v is MarkdownStyle => MARKDOWN_STYLES.some((s) => s.id === v);

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(SETTINGS_KEY);
  } catch {
    return null;
  }
}

/** The stored settings; a missing, unreadable or partly invalid entry falls back field by field to the defaults. */
export function loadSettings(): Settings {
  try {
    const raw = readRaw();
    if (raw === null) return { ...DEFAULT_SETTINGS };
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return { ...DEFAULT_SETTINGS };
    const o = v as Record<string, unknown>;
    return {
      notifications: typeof o.notifications === 'boolean' ? o.notifications : DEFAULT_SETTINGS.notifications,
      home: typeof o.home === 'string' && o.home !== '' ? o.home : null,
      markdown: isMarkdownStyle(o.markdown) ? o.markdown : DEFAULT_SETTINGS.markdown,
    };
  } catch {
    // storage blocked or corrupt JSON: the defaults
    return { ...DEFAULT_SETTINGS };
  }
}

const listeners = new Set<() => void>();

/** Stores `s` and tells `useSettings` readers; storage full or blocked is ignored (the setting applies until the app closes). */
export function saveSettings(s: Settings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ notifications: s.notifications, home: s.home, markdown: s.markdown }));
  } catch {
    // nothing to do: the in-memory value still applies
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** One object per distinct stored string, so the store's snapshot is stable between saves. */
let cache: { raw: string | null; value: Settings } | null = null;
function snapshot(): Settings {
  const raw = readRaw();
  if (cache === null || cache.raw !== raw) cache = { raw, value: loadSettings() };
  return cache.value;
}

/** The settings as a store: the component re-renders when `saveSettings` runs. */
export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
