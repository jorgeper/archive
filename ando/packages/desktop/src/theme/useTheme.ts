import { createContext, createElement, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocalStorage } from '../hooks/useLocalStorage.js';
import { applyTheme } from './apply.js';
import {
  DEFAULT_CHOICE,
  THEMES,
  resolveVariant,
  type ThemeChoice,
  type ThemeTokens,
} from './tokens.js';

const KEY = 'ando.theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';

type ThemeContextValue = { choice: ThemeChoice; tokens: ThemeTokens; setChoice(c: ThemeChoice): void };

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isChoice(v: unknown): v is ThemeChoice {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return (
    THEMES.some((t) => t.id === c.theme) &&
    (c.variant === 'dark' || c.variant === 'light' || c.variant === 'system')
  );
}

function systemDark(): boolean {
  return window.matchMedia?.(DARK_QUERY).matches ?? true;
}

/** Holds the theme choice (persisted under `ando.theme`), applies tokens to the document root, follows the OS for "system". */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, store] = useLocalStorage<ThemeChoice>(KEY, DEFAULT_CHOICE, isChoice);
  const [dark, setDark] = useState(systemDark);

  useEffect(() => {
    const mq = window.matchMedia?.(DARK_QUERY);
    if (!mq) return;
    const on = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  const theme = THEMES.find((t) => t.id === choice.theme) ?? THEMES[0]!;
  const tokens = theme[resolveVariant(choice, dark)];

  // Layout effect: tokens are on the root before the first paint.
  useLayoutEffect(() => {
    applyTheme(tokens, document.documentElement);
  }, [tokens]);

  const setChoice = useCallback((c: ThemeChoice) => store(c), [store]);
  const value = useMemo(() => ({ choice, tokens, setChoice }), [choice, tokens, setChoice]);
  return createElement(ThemeContext.Provider, { value }, children);
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}
