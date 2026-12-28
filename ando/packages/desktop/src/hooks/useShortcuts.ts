import { useEffect, useRef } from 'react';
import { keyFor, runAction, type ActionContext } from '../actions/registry.js';
import { isTypingTarget, keyOf, type Platform } from '../actions/shortcuts.js';

/** Elements whose Enter and Space are their own (a button clicks, a link follows). */
const ownsActivation = (el: EventTarget | null): boolean => {
  if (el === null || typeof el !== 'object' || !('tagName' in el)) return false;
  const tag = String((el as HTMLElement).tagName).toUpperCase();
  return tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY';
};

/** macOS's text-editing chords (⌘⌫ deletes to the line start, ⌘⌦ to its end): a text field keeps them. */
const EDITING_KEYS: ReadonlySet<string> = new Set(['Mod+Backspace', 'Mod+Delete']);

/**
 * Window keydown → `keyOf` → `keyFor` → `runAction` (which opens the action's form or confirm when it has one).
 * In a text field (and on a focused button for Enter/Space) only `Mod+…` and `Escape` fire; elsewhere every key
 * does. A text field never runs a destructive action: `Mod+Backspace` / `Mod+Delete` stay the field's editing
 * keys, and an action that is `danger` or asks first (`confirm`) does not run from there. While an overlay is open
 * only `Mod+…` and `Escape` reach the registry: the overlay owns the rest. A key a component already handled
 * (`defaultPrevented`) is left alone.
 */
export function useShortcuts(ctx: () => ActionContext, platform: Platform): void {
  const latest = useRef(ctx);
  latest.current = ctx;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return;
      const key = keyOf(e, platform);
      if (key === null) return;
      const always = key.startsWith('Mod+') || key === 'Escape';
      const typing = isTypingTarget(e.target);
      if (!always) {
        if (typing) return;
        if ((key === 'Enter' || key === 'Space') && ownsActivation(e.target)) return;
      }
      if (typing && EDITING_KEYS.has(key)) return;
      const c = latest.current();
      if (!always && c.ui.overlayOpen()) return;
      const action = keyFor(c, key);
      if (action === null) return;
      if (typing && (action.danger === true || action.confirm !== undefined)) return;
      e.preventDefault();
      void runAction(action, c);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [platform]);
}
