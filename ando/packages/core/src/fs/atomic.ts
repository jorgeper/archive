import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { AndoError } from '@ando/protocol';
import { parse, stringify } from 'yaml';
import type { z } from 'zod';

export function writeFileAtomic(filePath: string, data: string | Buffer, mode?: number): void {
  const tmp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const fd = openSync(tmp, 'wx', mode ?? 0o666);
    try {
      const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
      let offset = 0;
      while (offset < buf.length) offset += writeSync(fd, buf, offset);
      fsyncSync(fd);
      if (mode !== undefined) fchmodSync(fd, mode);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, filePath);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // temp file may not exist
    }
    throw err;
  }
}

export function writeYamlAtomic(filePath: string, value: unknown): void {
  writeFileAtomic(filePath, stringify(value));
}

export function readYaml<T>(filePath: string, schema: z.ZodType<T>): T {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AndoError('E_NOT_FOUND', `File not found: ${filePath}`, { path: filePath });
    }
    throw err;
  }
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err);
    throw new AndoError('E_VALIDATION', `Invalid YAML syntax in ${filePath}: ${cause}`, {
      path: filePath,
      cause,
    });
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    const where = first === undefined ? '' : ` (${first.path.join('.') || '<root>'}: ${first.message})`;
    throw new AndoError('E_VALIDATION', `Invalid content in ${filePath}${where}`, {
      path: filePath,
      issues: result.error.issues,
    });
  }
  return result.data;
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function listFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listFiles(dir, childRel));
    else if (entry.isFile()) out.push(childRel);
  }
  return out;
}

function walkDirs(dir: string, visit: (p: string, isDir: boolean) => void): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDirs(p, visit);
      visit(p, true);
    } else if (!entry.isSymbolicLink()) visit(p, false);
  }
  visit(dir, true);
}

/**
 * Makes a tree read-only (files 0444, directories 0555) so that accidental writes into it fail loudly.
 * Symlinks are left alone. Undo with `removeTree` or `unlockTree`.
 */
export function lockTree(dir: string): void {
  walkDirs(dir, (p, isDir) => chmodSync(p, isDir ? 0o555 : 0o444));
}

/** Restores owner write permission on a tree locked with `lockTree` (directories 0755, files 0644). */
export function unlockTree(dir: string): void {
  if (!existsSync(dir)) return;
  // Parents must be writable before their children can be chmodded on some filesystems, so go top-down first.
  chmodSync(dir, 0o755);
  walkDirs(dir, (p, isDir) => chmodSync(p, isDir ? 0o755 : 0o644));
}

/** `rm -rf` that also removes trees locked with `lockTree`; a missing path is not an error. */
export function removeTree(dir: string): void {
  let st: ReturnType<typeof lstatSync> | undefined;
  try {
    st = lstatSync(dir);
  } catch {
    return;
  }
  if (st.isDirectory()) unlockTree(dir);
  rmSync(dir, { recursive: true, force: true });
}

export function sha256Dir(dir: string): string {
  const hash = createHash('sha256');
  for (const rel of listFiles(dir).sort()) {
    const content = readFileSync(path.join(dir, rel));
    hash.update(`${rel}\0${content.length}\0`);
    hash.update(content);
  }
  return hash.digest('hex');
}
