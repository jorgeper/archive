import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AndoError, newId } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agents/registry.js';
import { Database } from '../src/db/database.js';
import { sha256Hex } from '../src/fs/atomic.js';
import { MemoryStore } from '../src/memory/store.js';
import { withTmpHome } from './helpers/tmp-home.js';

const codeOf = (fn: () => unknown): { code?: string; details?: Record<string, unknown> } => {
  try {
    fn();
  } catch (err) {
    if (err instanceof AndoError) return { code: err.code, details: err.details as Record<string, unknown> };
    return { code: 'other' };
  }
  return {};
};

describe('MemoryStore', () => {
  it('writes new entries and enforces revisions', () =>
    withTmpHome((home) => {
      const store = new MemoryStore(home);
      const ag = newId('ag');
      const e1 = store.write(ag, 'notes', 'héllo', { sourceSessionId: 'ses_x' });
      expect(e1.revision).toBe(1);
      expect(e1.bytes).toBe(6);
      expect(e1.sha256).toBe(sha256Hex('héllo'));
      expect(e1.source_session_id).toBe('ses_x');
      expect(codeOf(() => store.write(ag, 'notes', 'b')).code).toBe('E_CONFLICT');
      const e2 = store.write(ag, 'notes', 'b', { expectedRevision: 1 });
      expect(e2.revision).toBe(2);
      expect(e2.created_at).toBe(e1.created_at);
      expect(e2.source_session_id).toBeNull();
      const stale = codeOf(() => store.write(ag, 'notes', 'c', { expectedRevision: 1 }));
      expect(stale.code).toBe('E_CONFLICT');
      expect(stale.details?.['current_revision']).toBe(2);
      expect(codeOf(() => store.write(ag, 'fresh', 'x', { expectedRevision: 3 })).code).toBe('E_CONFLICT');
      expect(store.write(ag, 'fresh', 'x', { expectedRevision: 0 }).revision).toBe(1);
      expect(store.read(ag, 'notes').content).toBe('b');
    }));

  it('lists, reads and validates', () =>
    withTmpHome((home) => {
      const store = new MemoryStore(home);
      const ag = newId('ag');
      expect(store.list(ag)).toEqual([]);
      expect(codeOf(() => store.read(ag, 'nope')).code).toBe('E_NOT_FOUND');
      expect(codeOf(() => store.write(ag, '../x', 'x')).code).toBe('E_VALIDATION');
      expect(codeOf(() => store.list('../evil')).code).toBe('E_VALIDATION');
      expect(codeOf(() => store.read('ag_bad', 'x')).details).toEqual({ agent_id: 'ag_bad' });
      store.write(ag, 'b', '1');
      store.write(ag, 'a', '2');
      expect(store.list(ag).map((e) => e.key)).toEqual(['a', 'b']);
    }));

  it('ignores orphan files and rejects a corrupt manifest', () =>
    withTmpHome((home) => {
      const store = new MemoryStore(home);
      const ag = newId('ag');
      store.write(ag, 'a', '1');
      writeFileSync(path.join(home.memory, ag, 'orphan.md'), 'x');
      expect(store.list(ag).map((e) => e.key)).toEqual(['a']);
      expect(store.search(ag, 'x')).toEqual([]);
      const manifest = path.join(home.memory, ag, 'manifest.json');
      writeFileSync(manifest, '{nope');
      const r = codeOf(() => store.list(ag));
      expect(r.code).toBe('E_VALIDATION');
      expect(r.details).toEqual({ path: manifest });
      expect(existsSync(manifest)).toBe(true);
    }));

  it('searches case-insensitively across files and respects limit', () =>
    withTmpHome((home) => {
      const store = new MemoryStore(home);
      const ag = newId('ag');
      store.write(ag, 'one', 'alpha\n  Deploy now  \n');
      store.write(ag, 'two', 'DEPLOY later');
      expect(store.search(ag, 'deploy')).toEqual([
        { key: 'one', line: 2, text: 'Deploy now' },
        { key: 'two', line: 1, text: 'DEPLOY later' },
      ]);
      expect(store.search(ag, 'deploy', { limit: 1 })).toHaveLength(1);
      expect(store.search(ag, '')).toEqual([]);
    }));

  it('stops scanning after 5 MB and honours limit 0', () =>
    withTmpHome((home) => {
      const store = new MemoryStore(home);
      const ag = newId('ag');
      store.write(ag, 'a-big', `${'x'.repeat(99)}\n`.repeat(55_000));
      store.write(ag, 'b-hit', 'needle');
      expect(store.search(ag, 'needle')).toEqual([]);
      expect(store.search(ag, 'x', { limit: 0 })).toEqual([]);
    }));

  it('builds an overview bounded by maxChars', () =>
    withTmpHome((home) => {
      const store = new MemoryStore(home);
      const ag = newId('ag');
      expect(store.overview(ag)).toBe('');
      const e = store.write(ag, 'k', '\n\nfirst line\nsecond');
      store.write(ag, 'e', '');
      const full = store.overview(ag);
      expect(full).toBe(
        `# Memory for ${ag}\n- e (updated ${store.list(ag)[0]?.updated_at}): (empty)\n- k (updated ${e.updated_at}): first line`,
      );
      const cut = store.overview(ag, 30);
      expect(cut).toHaveLength(30);
      expect(cut.endsWith('…')).toBe(true);
    }));

  it('is not copied by AgentRegistry.clone', () =>
    withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      try {
        const reg = new AgentRegistry(home, db);
        const src = reg.create({
          schema_version: 1,
          name: 'alpha',
          system_prompt: 'You help.',
          model: { default: 'claude-sonnet-5-5' },
        });
        const store = new MemoryStore(home);
        store.write(src.id, 'notes', 'keep');
        const clone = reg.clone('alpha', 'beta');
        expect(store.list(clone.id)).toEqual([]);
        expect(store.list(src.id).map((e) => e.key)).toEqual(['notes']);
      } finally {
        db.close();
      }
    }));
});
