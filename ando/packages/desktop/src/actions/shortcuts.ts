import type { Key } from './registry.js';

export type Platform = 'macos' | 'windows' | 'linux';

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

const MODIFIERS = new Set(['Meta', 'Control', 'Shift', 'Alt', 'AltGraph', 'CapsLock', 'Fn', 'OS', 'Hyper', 'Super']);

/**
 * The registry `Key` of a keydown: `Mod` is ⌘ on macOS and Ctrl elsewhere (the other one is spelled `Ctrl` /
 * `Meta`). A bare letter keeps its case (`a`, `A`); with a modifier it is upper-case and Shift is spelled
 * (`Mod+Shift+N`). A printable non-letter already carries Shift (`?`); a named key spells it (`Shift+Enter`).
 * Null for a bare modifier.
 */
export function keyOf(e: KeyEventLike, platform: Platform): Key | null {
  if (MODIFIERS.has(e.key)) return null;
  const mac = platform === 'macos';
  const mod = mac ? e.metaKey : e.ctrlKey;
  const parts: string[] = [];
  if (mod) parts.push('Mod');
  if (mac && e.ctrlKey) parts.push('Ctrl');
  if (!mac && e.metaKey) parts.push('Meta');
  if (e.altKey) parts.push('Alt');
  const key = e.key === ' ' ? 'Space' : e.key;
  const letter = /^[a-z]$/i.test(key);
  const named = key.length > 1;
  if (letter && parts.length === 0) return key;
  if (e.shiftKey && (letter || named)) parts.push('Shift');
  parts.push(letter ? key.toUpperCase() : key);
  return parts.join('+');
}

const MAC_GLYPH: Record<string, string> = { Mod: '⌘', Ctrl: '⌃', Meta: '⌘', Alt: '⌥', Shift: '⇧', Backspace: '⌫', Delete: '⌦', Tab: '⇥' };
const OTHER_NAME: Record<string, string> = { Meta: 'Win' };
const ANY_GLYPH: Record<string, string> = { Enter: '⏎', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

/** How a key reads in menus and the strip: `⌘K`, `⌘⇧N`, `⌘⌫` on macOS; `Ctrl+K`, `Ctrl+Shift+N` elsewhere; `⏎`, `Esc`. */
export function displayKey(key: Key, platform: Platform): string {
  // `Mod++` would be a `+` key; split off the last part by hand so it survives.
  const parts = key.length > 1 && key.endsWith('+') ? [...key.slice(0, -2).split('+'), '+'] : key.split('+');
  if (platform === 'macos') return parts.map((p) => ANY_GLYPH[p] ?? MAC_GLYPH[p] ?? p).join('');
  return parts.map((p) => ANY_GLYPH[p] ?? (p === 'Mod' ? 'Ctrl' : (OTHER_NAME[p] ?? p))).join('+');
}

/** Inputs whose single-letter keys are not text (a checkbox's Space toggles it, its letters are free). */
const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** Whether `el` takes typed text (a text input, a textarea, a select or contenteditable): single-letter keys do not fire there. */
export function isTypingTarget(el: EventTarget | null): boolean {
  if (el === null || typeof el !== 'object' || !('tagName' in el)) return false;
  const node = el as HTMLElement;
  const tag = String(node.tagName).toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NON_TEXT_INPUTS.has(((node as HTMLInputElement).type || 'text').toLowerCase());
  if (node.isContentEditable === true) return true;
  const editable = typeof node.getAttribute === 'function' ? node.getAttribute('contenteditable') : null;
  return editable !== null && editable !== 'false';
}
