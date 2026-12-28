// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { displayKey, isTypingTarget, keyOf } from '../src/actions/shortcuts.js';

const ev = (key: string, mods: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe('shortcuts', () => {
  it('keyOf maps Mod to meta on macOS and ctrl elsewhere', () => {
    expect(keyOf(ev('k', { metaKey: true }), 'macos')).toBe('Mod+K');
    expect(keyOf(ev('k', { ctrlKey: true }), 'linux')).toBe('Mod+K');
    expect(keyOf(ev('k', { ctrlKey: true }), 'windows')).toBe('Mod+K');
    // Ctrl on macOS is not Mod.
    expect(keyOf(ev('k', { ctrlKey: true }), 'macos')).toBe('Ctrl+K');
    expect(keyOf(ev('N', { metaKey: true, shiftKey: true }), 'macos')).toBe('Mod+Shift+N');
    expect(keyOf(ev('n', { ctrlKey: true, shiftKey: true }), 'linux')).toBe('Mod+Shift+N');
    expect(keyOf(ev('Backspace', { metaKey: true }), 'macos')).toBe('Mod+Backspace');
    expect(keyOf(ev('1', { metaKey: true }), 'macos')).toBe('Mod+1');
    expect(keyOf(ev('.', { metaKey: true }), 'macos')).toBe('Mod+.');
  });

  it('keyOf keeps letter case, names keys and ignores bare modifiers', () => {
    expect(keyOf(ev('K', { shiftKey: true }), 'macos')).toBe('K');
    expect(keyOf(ev('a'), 'macos')).toBe('a');
    expect(keyOf(ev('Enter'), 'macos')).toBe('Enter');
    expect(keyOf(ev('Enter', { shiftKey: true }), 'macos')).toBe('Shift+Enter');
    expect(keyOf(ev('Escape'), 'linux')).toBe('Escape');
    expect(keyOf(ev('/'), 'macos')).toBe('/');
    expect(keyOf(ev('?', { shiftKey: true }), 'macos')).toBe('?');
    for (const key of ['Meta', 'Control', 'Shift', 'Alt']) expect(keyOf(ev(key, { metaKey: key === 'Meta', shiftKey: key === 'Shift' }), 'macos')).toBeNull();
  });

  it('displayKey uses macOS glyphs there and Ctrl+ elsewhere', () => {
    expect(displayKey('Mod+K', 'macos')).toBe('⌘K');
    expect(displayKey('Mod+K', 'windows')).toBe('Ctrl+K');
    expect(displayKey('Mod+Backspace', 'macos')).toBe('⌘⌫');
    expect(displayKey('Mod+Backspace', 'linux')).toBe('Ctrl+Backspace');
    expect(displayKey('Mod+Shift+N', 'macos')).toBe('⌘⇧N');
    expect(displayKey('Mod+Shift+N', 'linux')).toBe('Ctrl+Shift+N');
    expect(displayKey('Enter', 'macos')).toBe('⏎');
    expect(displayKey('Enter', 'linux')).toBe('⏎');
    expect(displayKey('Escape', 'macos')).toBe('Esc');
    expect(displayKey('a', 'macos')).toBe('a');
    expect(displayKey('/', 'linux')).toBe('/');
  });

  it('isTypingTarget is true for text inputs, textareas and contenteditable', () => {
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    expect(isTypingTarget(document.createElement('input'))).toBe(true);
    const box = document.createElement('input');
    box.type = 'checkbox';
    expect(isTypingTarget(box)).toBe(false);
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    expect(isTypingTarget(editable)).toBe(true);
    expect(isTypingTarget(document.createElement('div'))).toBe(false);
    expect(isTypingTarget(document.createElement('button'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
