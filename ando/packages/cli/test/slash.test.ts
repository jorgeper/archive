import { describe, expect, it } from 'vitest';
import { parseComposerInput } from '../src/ui/attach/slash.js';

describe('parseComposerInput', () => {
  it('recognizes the four slash commands', () => {
    expect(parseComposerInput('/detach')).toEqual({ kind: 'detach' });
    expect(parseComposerInput('/interrupt')).toEqual({ kind: 'interrupt' });
    expect(parseComposerInput('/stop')).toEqual({ kind: 'stop' });
    expect(parseComposerInput('/help')).toEqual({ kind: 'help' });
  });

  it('"//x" escapes a message that starts with a slash', () => {
    expect(parseComposerInput('//x')).toEqual({ kind: 'message', text: '/x' });
    expect(parseComposerInput('//detach now')).toEqual({ kind: 'message', text: '/detach now' });
  });

  it('an unknown slash command shows help', () => {
    expect(parseComposerInput('/unknown')).toEqual({ kind: 'help' });
    expect(parseComposerInput('/detach please')).toEqual({ kind: 'help' });
  });

  it('anything else is a message', () => {
    expect(parseComposerInput('hello there')).toEqual({ kind: 'message', text: 'hello there' });
    expect(parseComposerInput('a/b')).toEqual({ kind: 'message', text: 'a/b' });
  });

  it('trims surrounding whitespace; empty input is an empty message', () => {
    expect(parseComposerInput('  /detach \n')).toEqual({ kind: 'detach' });
    expect(parseComposerInput('  hi  ')).toEqual({ kind: 'message', text: 'hi' });
    expect(parseComposerInput('')).toEqual({ kind: 'message', text: '' });
    expect(parseComposerInput('   ')).toEqual({ kind: 'message', text: '' });
  });
});
