import { describe, expect, it } from 'vitest';
import { expandAlias, parseComposer, slashMenu } from '../src/tabs/sessions/slash.js';

const RUNTIME = ['/deep-research', '/ando-ses-0123456789abcdef:note-taking', '/cc-plugin-x:tidy', '/__remote-workflow', '/compact', '/clear'];

describe('slashMenu', () => {
  it("lists the composer's commands, then the session's pinned skills under their short names, then the rest; internal commands hidden", () => {
    const names = slashMenu('/', RUNTIME)?.map((e) => [e.name, e.what ?? '']);
    expect(names).toEqual([
      ['/interrupt', 'cancel the running turn'],
      ['/stop', 'stop the session (asks first)'],
      ['/help', 'this list'],
      ['/note-taking', 'skill'],
      ['/deep-research', ''],
      ['/cc-plugin-x:tidy', ''],
      ['/compact', ''],
      ['/clear', ''],
    ]);
  });

  it('filters by the typed prefix and is null for anything but one /word', () => {
    expect(slashMenu('/no', RUNTIME)?.map((e) => e.name)).toEqual(['/note-taking']);
    expect(slashMenu('/c', RUNTIME)?.map((e) => e.name)).toEqual(['/cc-plugin-x:tidy', '/compact', '/clear']);
    expect(slashMenu('/zzz', RUNTIME)).toEqual([]);
    expect(slashMenu('/compact now', RUNTIME)).toBeNull();
    expect(slashMenu('//x', RUNTIME)).toBeNull();
    expect(slashMenu('hello', RUNTIME)).toBeNull();
    expect(slashMenu('/\nx', RUNTIME)).toBeNull();
  });
});

describe('expandAlias', () => {
  it("replaces a leading pinned-skill short name with the runtime's full command, arguments kept", () => {
    expect(expandAlias('/note-taking', RUNTIME)).toBe('/ando-ses-0123456789abcdef:note-taking');
    expect(expandAlias('/note-taking  summarise today', RUNTIME)).toBe('/ando-ses-0123456789abcdef:note-taking  summarise today');
    expect(expandAlias('/note-taking\nmore', RUNTIME)).toBe('/ando-ses-0123456789abcdef:note-taking\nmore');
  });

  it('leaves everything else alone: other commands, a longer word, text that is not a command, an exact runtime name', () => {
    expect(expandAlias('/compact', RUNTIME)).toBe('/compact');
    expect(expandAlias('/note-takings', RUNTIME)).toBe('/note-takings');
    expect(expandAlias('see /note-taking', RUNTIME)).toBe('see /note-taking');
    expect(expandAlias('/ando-ses-0123456789abcdef:note-taking', RUNTIME)).toBe('/ando-ses-0123456789abcdef:note-taking');
    // A runtime that also has a bare /note-taking wins: no rewrite.
    expect(expandAlias('/note-taking', [...RUNTIME, '/note-taking'])).toBe('/note-taking');
  });
});

describe('parseComposer', () => {
  it("sends any /command that is not the composer's own as typed", () => {
    expect(parseComposer('/compact')).toEqual({ kind: 'send', text: '/compact' });
    expect(parseComposer('  /interrupt')).toEqual({ kind: 'interrupt' });
    expect(parseComposer('//x')).toEqual({ kind: 'send', text: '/x' });
    expect(parseComposer('  \n')).toBeNull();
  });
});
