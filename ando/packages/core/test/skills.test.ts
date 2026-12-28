import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256Dir } from '../src/fs/atomic.js';
import { SkillRegistry } from '../src/skills/registry.js';
import { withTmpHome } from './helpers/tmp-home.js';

const example = path.resolve(import.meta.dirname, '../../../examples/skills/note-taking');

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

function tmpSkill(name: string, body = 'x'): { dir: string; cleanup: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), 'ando-skill-'));
  const dir = path.join(root, name);
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n${body}\n`);
  return { dir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe('SkillRegistry', () => {
  it('adds, conflicts, replaces, copies, removes', async () => {
    await withTmpHome((home) => {
      const reg = new SkillRegistry(home);
      const rec = reg.add('note-taking', example);
      expect(rec.files).toEqual(['SKILL.md', 'references/format.md']);
      expect(rec.sha256).toBe(sha256Dir(rec.path));
      expect(rec.path).toBe(path.join(home.skills, 'note-taking'));
      expect(code(() => reg.add('note-taking', example))).toBe('E_CONFLICT');

      const copy = tmpSkill('note-taking', 'one');
      try {
        cpSync(path.join(example, 'references'), path.join(copy.dir, 'references'), { recursive: true });
        const first = reg.add('note-taking', copy.dir, { replace: true });
        writeFileSync(path.join(copy.dir, 'SKILL.md'), '---\nname: note-taking\ndescription: d\n---\ntwo\n');
        const second = reg.add('note-taking', copy.dir, { replace: true });
        expect(second.sha256).not.toBe(first.sha256);
      } finally {
        copy.cleanup();
      }

      expect(reg.list().map((s) => s.name)).toEqual(['note-taking']);
      const dest = path.join(home.root, 'snap', 'a', 'note-taking');
      const { sha256 } = reg.copyTo('note-taking', dest);
      expect(sha256).toBe(reg.get('note-taking').sha256);
      expect(readFileSync(path.join(dest, 'references/format.md'), 'utf8')).toContain('Title');

      reg.remove('note-taking');
      expect(code(() => reg.get('note-taking'))).toBe('E_NOT_FOUND');
      expect(code(() => reg.remove('note-taking'))).toBe('E_NOT_FOUND');
    });
  });

  it('rejects invalid sources and leaves nothing behind', async () => {
    await withTmpHome((home) => {
      const reg = new SkillRegistry(home);
      const root = mkdtempSync(path.join(tmpdir(), 'ando-skill-'));
      try {
        mkdirSync(path.join(root, 'empty'));
        expect(code(() => reg.add('empty', path.join(root, 'empty')))).toBe('E_VALIDATION');
        expect(code(() => reg.add('../evil', example))).toBe('E_VALIDATION');
        expect(code(() => reg.add('missing', path.join(root, 'nope')))).toBe('E_VALIDATION');
        const other = tmpSkill('other');
        expect(code(() => reg.add('note-taking', other.dir))).toBe('E_VALIDATION');
        other.cleanup();
        const big = tmpSkill('big');
        writeFileSync(path.join(big.dir, 'blob.bin'), Buffer.alloc(5 * 1024 * 1024 + 1));
        expect(code(() => reg.add('big', big.dir))).toBe('E_VALIDATION');
        big.cleanup();
        expect(existsSync(path.join(home.skills, 'big'))).toBe(false);
        expect(reg.list()).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it('skips node_modules and .git', async () => {
    await withTmpHome((home) => {
      const reg = new SkillRegistry(home);
      const s = tmpSkill('skipper');
      try {
        mkdirSync(path.join(s.dir, 'node_modules'));
        writeFileSync(path.join(s.dir, 'node_modules', 'x.js'), 'x');
        mkdirSync(path.join(s.dir, '.git'));
        writeFileSync(path.join(s.dir, '.git', 'HEAD'), 'x');
        expect(reg.add('skipper', s.dir).files).toEqual(['SKILL.md']);
      } finally {
        s.cleanup();
      }
    });
  });

  it('keeps the old skill when the replace rename fails', async () => {
    await withTmpHome((home) => {
      const before = new SkillRegistry(home).add('note-taking', example);
      let calls = 0;
      const reg = new SkillRegistry(home, (from, to) => {
        calls += 1;
        if (calls === 2) throw new Error('boom');
        renameSync(from, to);
      });
      expect(() => reg.add('note-taking', example, { replace: true })).toThrow('boom');
      expect(reg.get('note-taking').sha256).toBe(before.sha256);
      expect(readdirSync(home.skills)).toEqual(['note-taking']);
    });
  });

  it('keeps the old skill when the first (backup) rename fails', async () => {
    await withTmpHome((home) => {
      const before = new SkillRegistry(home).add('note-taking', example);
      const reg = new SkillRegistry(home, () => {
        throw new Error('first boom');
      });
      expect(() => reg.add('note-taking', example, { replace: true })).toThrow('first boom');
      expect(reg.get('note-taking').sha256).toBe(before.sha256);
      expect(readdirSync(home.skills)).toEqual(['note-taking']);
    });
  });

  it('copyTo requires a free destination and matches the registry hash', async () => {
    await withTmpHome((home) => {
      const reg = new SkillRegistry(home);
      reg.add('note-taking', example);
      const dest = path.join(home.root, 'snap');
      mkdirSync(dest);
      writeFileSync(path.join(dest, 'stale.txt'), 's');
      expect(code(() => reg.copyTo('note-taking', dest))).toBe('E_CONFLICT');
      const fresh = path.join(home.root, 'snap2');
      mkdirSync(fresh);
      expect(reg.copyTo('note-taking', fresh).sha256).toBe(reg.get('note-taking').sha256);
      expect(readdirSync(home.root).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
    });
  });

  it('parses CRLF frontmatter', async () => {
    await withTmpHome((home) => {
      const s = tmpSkill('crlf');
      try {
        writeFileSync(path.join(s.dir, 'SKILL.md'), '---\r\nname: crlf\r\ndescription: d\r\n---\r\nbody\r\n');
        expect(new SkillRegistry(home).add('crlf', s.dir).description).toBe('d');
      } finally {
        s.cleanup();
      }
    });
  });
});
