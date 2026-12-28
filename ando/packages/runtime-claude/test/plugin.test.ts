import fs from 'node:fs';
import path from 'node:path';
import { pluginName, writeSessionPlugin } from '../src/index.js';
import { makePrepared, makeSessionDir, makeTmpDir } from './fixtures.js';

let tmp: string;
beforeEach(() => {
  tmp = makeTmpDir();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('pluginName', () => {
  it('builds a kebab-case name from the session id', () => {
    expect(pluginName('ses_abc')).toBe('ando-ses-abc');
  });
});

describe('writeSessionPlugin', () => {
  it('writes plugin.json and links each skill into the plugin', () => {
    const prep = makePrepared({ session_dir: makeSessionDir(tmp) });
    const dir = writeSessionPlugin(prep);
    expect(dir).toBe(path.join(prep.session_dir, 'plugin'));
    const manifest = JSON.parse(fs.readFileSync(path.join(dir!, '.claude-plugin', 'plugin.json'), 'utf8'));
    expect(manifest).toEqual({ name: 'ando-ses-0123456789abcdef' });
    expect(fs.existsSync(path.join(dir!, 'skills', 'note-taking', 'SKILL.md'))).toBe(true);
    expect(fs.readlinkSync(path.join(dir!, 'skills', 'note-taking'))).toBe('../../skills/note-taking');
  });

  it('is idempotent and leaves the source skill intact', () => {
    const prep = makePrepared({ session_dir: makeSessionDir(tmp) });
    writeSessionPlugin(prep);
    const dir = writeSessionPlugin(prep);
    expect(fs.existsSync(path.join(dir!, 'skills', 'note-taking', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(prep.session_dir, 'skills', 'note-taking', 'SKILL.md'))).toBe(true);
  });

  it('copies the skill when symlinking fails', () => {
    const prep = makePrepared({ session_dir: makeSessionDir(tmp) });
    vi.spyOn(fs, 'symlinkSync').mockImplementation(() => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    });
    const dir = writeSessionPlugin(prep);
    const linked = path.join(dir!, 'skills', 'note-taking');
    expect(fs.lstatSync(linked).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(linked, 'SKILL.md'), 'utf8')).toContain('name: note-taking');
  });

  it('returns null and writes nothing when there are no skills', () => {
    const sessionDir = path.join(tmp, 'session');
    fs.mkdirSync(sessionDir);
    const prep = makePrepared({ session_dir: sessionDir, snapshot: { skills: [] } });
    expect(writeSessionPlugin(prep)).toBeNull();
    expect(fs.existsSync(path.join(sessionDir, 'plugin'))).toBe(false);
  });
});
