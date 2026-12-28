import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { AndoError, NameSchema, type SkillRecord } from '@ando/protocol';
import { parse as parseYaml } from 'yaml';
import { sha256Dir } from '../fs/atomic.js';
import type { AndoHome } from '../home.js';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git']);

function validName(name: string): string {
  const parsed = NameSchema.safeParse(name);
  if (!parsed.success) {
    throw new AndoError('E_VALIDATION', `Invalid skill name "${name}": ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  }
  return parsed.data;
}

/** Relative file paths (sorted) of regular files under `dir`, skipping ignored dirs and symlinks. */
function walk(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...walk(dir, childRel));
    } else if (entry.isFile()) {
      out.push(childRel);
    }
  }
  return out.sort();
}

function readFrontmatter(skillMd: string): { name: unknown; description: unknown } {
  const text = readFileSync(skillMd, 'utf8').replace(/^﻿/, '');
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    throw new AndoError('E_VALIDATION', 'SKILL.md must start with a "---" frontmatter line');
  }
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end === -1) throw new AndoError('E_VALIDATION', 'SKILL.md frontmatter is not closed by a "---" line');
  let data: unknown;
  try {
    data = parseYaml(lines.slice(1, end).join('\n'));
  } catch (err) {
    throw new AndoError('E_VALIDATION', `SKILL.md frontmatter is not valid YAML: ${(err as Error).message}`);
  }
  const obj = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  return { name: obj.name, description: obj.description };
}

/** Skills live as directories at `<home.skills>/<name>`, each containing a `SKILL.md`. */
export class SkillRegistry {
  constructor(
    private readonly home: AndoHome,
    private readonly rename: (from: string, to: string) => void = renameSync,
  ) {}

  add(name: string, sourceDir: string, opts: { replace?: boolean } = {}): SkillRecord {
    const skillName = validName(name);
    const src = path.resolve(sourceDir);
    if (!existsSync(src) || !statSync(src).isDirectory()) {
      throw new AndoError('E_VALIDATION', `Skill source is not a directory: ${src}`);
    }
    const skillMd = path.join(src, 'SKILL.md');
    if (!existsSync(skillMd)) throw new AndoError('E_VALIDATION', `Skill source has no SKILL.md: ${src}`);
    const fm = readFrontmatter(skillMd);
    if (typeof fm.name !== 'string' || typeof fm.description !== 'string') {
      throw new AndoError('E_VALIDATION', 'SKILL.md frontmatter requires string "name" and "description"');
    }
    if (fm.name !== skillName) {
      throw new AndoError('E_VALIDATION', `SKILL.md frontmatter name "${fm.name}" does not match skill name "${skillName}"`);
    }
    const files = walk(src);
    for (const rel of files) {
      if (lstatSync(path.join(src, rel)).size > MAX_FILE_BYTES) {
        throw new AndoError('E_VALIDATION', `Skill file exceeds 5 MB: ${rel}`, { file: rel });
      }
    }
    const dest = path.join(this.home.skills, skillName);
    if (existsSync(dest) && opts.replace !== true) {
      throw new AndoError('E_CONFLICT', `Skill already exists: ${skillName}`);
    }
    mkdirSync(this.home.skills, { recursive: true });
    const tmp = mkdtempSync(path.join(this.home.skills, `.tmp-${skillName}-`));
    let backup: string | undefined;
    try {
      this.copyTree(src, tmp, files);
      if (existsSync(dest)) {
        const candidate = path.join(this.home.skills, `.bak-${skillName}-${randomBytes(6).toString('hex')}`);
        this.rename(dest, candidate);
        backup = candidate; // only set once dest has actually moved
      }
      this.rename(tmp, dest);
    } catch (err) {
      rmSync(tmp, { recursive: true, force: true });
      if (backup !== undefined && existsSync(backup)) {
        try {
          rmSync(dest, { recursive: true, force: true });
          renameSync(backup, dest);
        } catch (restoreErr) {
          if (err instanceof Error && err.cause === undefined) err.cause = restoreErr;
        }
      }
      throw err;
    }
    if (backup !== undefined) {
      try {
        rmSync(backup, { recursive: true, force: true });
      } catch {
        // the new skill is installed; a leftover backup is harmless
      }
    }
    return this.record(skillName, fm.description);
  }

  list(): SkillRecord[] {
    if (!existsSync(this.home.skills)) return [];
    const out: SkillRecord[] = [];
    for (const entry of readdirSync(this.home.skills, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      try {
        out.push(this.get(entry.name));
      } catch {
        // skip unreadable or malformed skill directories
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): SkillRecord {
    const skillName = validName(name);
    const dir = path.join(this.home.skills, skillName);
    if (!existsSync(path.join(dir, 'SKILL.md'))) throw new AndoError('E_NOT_FOUND', `Skill not found: ${skillName}`);
    const fm = readFrontmatter(path.join(dir, 'SKILL.md'));
    return this.record(skillName, typeof fm.description === 'string' ? fm.description : '');
  }

  remove(name: string): void {
    const skillName = validName(name);
    const dir = path.join(this.home.skills, skillName);
    if (!existsSync(dir)) throw new AndoError('E_NOT_FOUND', `Skill not found: ${skillName}`);
    rmSync(dir, { recursive: true, force: true });
  }

  copyTo(name: string, destDir: string): { sha256: string } {
    const skillName = validName(name);
    const dir = path.join(this.home.skills, skillName);
    if (!existsSync(dir)) throw new AndoError('E_NOT_FOUND', `Skill not found: ${skillName}`);
    const dest = path.resolve(destDir);
    if (existsSync(dest) && (!statSync(dest).isDirectory() || readdirSync(dest).length > 0)) {
      throw new AndoError('E_CONFLICT', `Destination exists and is not an empty directory: ${dest}`);
    }
    mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = mkdtempSync(path.join(path.dirname(dest), `.tmp-${path.basename(dest)}-`));
    try {
      this.copyTree(dir, tmp, walk(dir));
      this.rename(tmp, dest);
    } catch (err) {
      rmSync(tmp, { recursive: true, force: true });
      throw err;
    }
    return { sha256: sha256Dir(dest) };
  }

  private copyTree(src: string, dest: string, files: string[]): void {
    mkdirSync(dest, { recursive: true });
    for (const rel of files) {
      const target = path.join(dest, rel);
      mkdirSync(path.dirname(target), { recursive: true });
      cpSync(path.join(src, rel), target);
    }
  }

  private record(name: string, description: string): SkillRecord {
    const dir = path.join(this.home.skills, name);
    return { name, description, path: dir, sha256: sha256Dir(dir), files: walk(dir) };
  }
}
