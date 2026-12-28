import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';
import { AndoError, isId, type MemoryEntry } from '@ando/protocol';
import { z } from 'zod';
import { sha256Hex, writeFileAtomic } from '../fs/atomic.js';
import type { AndoHome } from '../home.js';
import { nowIso } from '../time.js';

export const MemoryKeySchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,80}$/);

export type { MemoryEntry } from '@ando/protocol';

type Manifest = { schema_version: 1; entries: Record<string, MemoryEntry> };

const EntrySchema = z.object({
  key: MemoryKeySchema,
  revision: z.number().int().min(1),
  sha256: z.string(),
  bytes: z.number().int().min(0),
  created_at: z.string(),
  updated_at: z.string(),
  source_session_id: z.string().nullable(),
});
const ManifestSchema = z.object({ schema_version: z.literal(1), entries: z.record(z.string(), EntrySchema) });

const MAX_SEARCH_BYTES = 5 * 1024 * 1024;

function validAgentId(agentId: string): string {
  if (!isId(agentId, 'ag')) {
    throw new AndoError('E_VALIDATION', `Invalid agent id "${agentId}"`, { agent_id: agentId });
  }
  return agentId;
}

/** Reads at most `max` bytes from the start of a file. */
function readPrefix(file: string, max: number): Buffer {
  const buf = Buffer.alloc(max);
  const fd = openSync(file, 'r');
  try {
    let got = 0;
    while (got < max) {
      const n = readSync(fd, buf, got, max - got, got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

function validKey(key: string): string {
  if (!MemoryKeySchema.safeParse(key).success) {
    throw new AndoError('E_VALIDATION', `Invalid memory key "${key}"`, { key });
  }
  return key;
}

/**
 * Per-agent markdown notes: `<home.memory>/<agentId>/<key>.md` plus a `manifest.json` index.
 * All methods are synchronous; the supervisor is the single writer, so no locking is needed.
 */
export class MemoryStore {
  constructor(private readonly home: AndoHome) {}

  list(agentId: string): MemoryEntry[] {
    const manifest = this.load(validAgentId(agentId));
    return Object.keys(manifest.entries)
      .sort()
      .map((k) => manifest.entries[k] as MemoryEntry);
  }

  read(agentId: string, key: string): { entry: MemoryEntry; content: string } {
    const id = validAgentId(agentId);
    const k = validKey(key);
    const entry = this.load(id).entries[k];
    if (entry === undefined) throw new AndoError('E_NOT_FOUND', `Memory not found: ${k}`, { key: k });
    const file = this.contentFile(id, k);
    if (!existsSync(file)) throw new AndoError('E_NOT_FOUND', `Memory content missing: ${k}`, { key: k });
    return { entry, content: readFileSync(file, 'utf8') };
  }

  write(
    agentId: string,
    key: string,
    content: string,
    opts: { expectedRevision?: number; sourceSessionId?: string } = {},
  ): MemoryEntry {
    const id = validAgentId(agentId);
    const k = validKey(key);
    const manifest = this.load(id);
    const existing = manifest.entries[k];
    const expected = opts.expectedRevision;
    if (existing === undefined) {
      if (expected !== undefined && expected !== 0) {
        throw new AndoError('E_CONFLICT', `Memory ${k} does not exist; expected revision ${expected}`, {
          key: k,
          current_revision: 0,
        });
      }
    } else if (expected !== existing.revision) {
      throw new AndoError('E_CONFLICT', `Memory ${k} is at revision ${existing.revision}`, {
        key: k,
        current_revision: existing.revision,
      });
    }
    const now = nowIso();
    const entry: MemoryEntry = {
      key: k,
      revision: (existing?.revision ?? 0) + 1,
      sha256: sha256Hex(content),
      bytes: Buffer.byteLength(content, 'utf8'),
      created_at: existing?.created_at ?? now,
      updated_at: now,
      source_session_id: opts.sourceSessionId ?? null,
    };
    mkdirSync(this.dir(id), { recursive: true, mode: 0o700 });
    // Content first, manifest second: a crash in between leaves an orphan .md that list() ignores.
    writeFileAtomic(this.contentFile(id, k), content);
    const next: Manifest = { schema_version: 1, entries: { ...manifest.entries, [k]: entry } };
    writeFileAtomic(this.manifestFile(id), `${JSON.stringify(next, null, 2)}\n`);
    return entry;
  }

  search(agentId: string, query: string, opts: { limit?: number } = {}): Array<{ key: string; line: number; text: string }> {
    const id = validAgentId(agentId);
    const limit = opts.limit ?? 50;
    if (query === '' || limit <= 0) return [];
    const needle = query.toLowerCase();
    const hits: Array<{ key: string; line: number; text: string }> = [];
    let scanned = 0;
    for (const entry of this.list(id)) {
      const remaining = MAX_SEARCH_BYTES - scanned;
      if (remaining <= 0) break;
      const file = this.contentFile(id, entry.key);
      if (!existsSync(file)) continue;
      const buf = readPrefix(file, Math.min(entry.bytes, remaining));
      scanned += buf.length;
      const lines = buf.toString('utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        const text = (lines[i] as string).trim();
        if (text.toLowerCase().includes(needle)) {
          hits.push({ key: entry.key, line: i + 1, text });
          if (hits.length >= limit) return hits;
        }
      }
    }
    return hits;
  }

  overview(agentId: string, maxChars = 2000): string {
    const max = Math.max(1, maxChars);
    const id = validAgentId(agentId);
    const entries = this.list(id);
    if (entries.length === 0) return '';
    const lines = [`# Memory for ${id}`];
    for (const e of entries) {
      const file = this.contentFile(id, e.key);
      const content = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const first = content.split('\n').find((l) => l.trim() !== '')?.trim() ?? '(empty)';
      lines.push(`- ${e.key} (updated ${e.updated_at}): ${first}`);
    }
    const out = lines.join('\n');
    return out.length > max ? `${out.slice(0, max - 1)}…` : out;
  }

  private load(agentId: string): Manifest {
    const file = this.manifestFile(agentId);
    if (!existsSync(file)) return { schema_version: 1, entries: {} };
    try {
      return ManifestSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    } catch (err) {
      const cause = err instanceof Error ? err.message : String(err);
      throw new AndoError('E_VALIDATION', `Unreadable memory manifest ${file}: ${cause}`, { path: file });
    }
  }

  private dir(agentId: string): string {
    return path.join(this.home.memory, agentId);
  }

  private manifestFile(agentId: string): string {
    return path.join(this.dir(agentId), 'manifest.json');
  }

  private contentFile(agentId: string, key: string): string {
    return path.join(this.dir(agentId), `${key}.md`);
  }
}
