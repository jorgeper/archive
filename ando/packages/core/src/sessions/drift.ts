import { existsSync } from 'node:fs';
import path from 'node:path';
import type { SessionSnapshot, SkillDrift } from '@ando/protocol';
import { sha256Dir } from '../fs/atomic.js';

export type { SkillDrift } from '@ando/protocol';

/**
 * Compares each pinned skill copy under `sessionDir` with the checksum recorded at create time.
 * `actual` is null when the copy is missing. Empty when everything still matches.
 */
export function skillDrift(sessionDir: string, snapshot: SessionSnapshot): SkillDrift[] {
  const out: SkillDrift[] = [];
  for (const k of snapshot.skills) {
    const dir = path.join(sessionDir, k.dir);
    const actual = existsSync(dir) ? sha256Dir(dir) : null;
    if (actual !== k.sha256) out.push({ name: k.name, expected: k.sha256, actual });
  }
  return out;
}

export const driftNote = (d: SkillDrift): string =>
  d.actual === null
    ? `skill ${d.name}: pinned copy is missing (expected ${d.expected.slice(0, 12)})`
    : `skill ${d.name}: pinned copy differs from its snapshot (expected ${d.expected.slice(0, 12)}, found ${d.actual.slice(0, 12)})`;
