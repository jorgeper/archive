import fs from 'node:fs';
import path from 'node:path';
import { AgentDefinitionSchema, AndoError } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agents/registry.js';
import { Database } from '../src/db/database.js';
import { readYaml, writeYamlAtomic } from '../src/fs/atomic.js';
import type { AndoHome } from '../src/home.js';
import { withTmpHome } from './helpers/tmp-home.js';

const def = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema_version: 1,
  name,
  system_prompt: 'You help.',
  model: { default: 'claude-sonnet-5-5' },
  ...extra,
});

const setup = async (fn: (home: AndoHome, reg: AgentRegistry, db: Database) => void | Promise<void>): Promise<void> =>
  withTmpHome(async (home) => {
    const db = Database.open(home.dbPath);
    try {
      await fn(home, new AgentRegistry(home, db), db);
    } finally {
      db.close();
    }
  });

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (err) {
    return err instanceof AndoError ? err.code : 'other';
  }
  return undefined;
};

describe('AgentRegistry', () => {
  it('creates, lists and gets agents', () =>
    setup((home, reg) => {
      const rec = reg.create(def('alpha'));
      expect(rec.id).toMatch(/^ag_/);
      expect(rec.version).toBe(1);
      expect(fs.existsSync(path.join(home.agents, rec.id, 'agent.yaml'))).toBe(true);
      expect(fs.existsSync(path.join(home.agents, rec.id, 'meta.yaml'))).toBe(true);
      expect(reg.list()).toHaveLength(1);
      expect(reg.get('alpha')).toEqual(reg.get(rec.id));
      expect(reg.get('alpha').definition.memory.access).toBe('read-write');
    }));

  it('rejects conflicts and invalid definitions without touching disk', () =>
    setup((home, reg) => {
      reg.create(def('alpha'));
      expect(codeOf(() => reg.create(def('alpha')))).toBe('E_CONFLICT');
      expect(codeOf(() => reg.create(def('a/b')))).toBe('E_VALIDATION');
      expect(codeOf(() => reg.create(def('beta', { bogus: 1 })))).toBe('E_VALIDATION');
      expect(fs.readdirSync(home.agents)).toHaveLength(1);
    }));

  it('get misses throw E_NOT_FOUND', () =>
    setup((_home, reg) => {
      expect(codeOf(() => reg.get('nope'))).toBe('E_NOT_FOUND');
      expect(codeOf(() => reg.get('ag_aaaaaaaaaaaaaaaa'))).toBe('E_NOT_FOUND');
    }));

  it('update bumps version and keeps created_at, allows free rename', async () => {
    await setup(async (_home, reg) => {
      const a = reg.create(def('alpha'));
      reg.create(def('beta'));
      await new Promise((r) => setTimeout(r, 5));
      const u = reg.update('alpha', def('gamma', { description: 'x' }));
      expect(u.version).toBe(2);
      expect(u.id).toBe(a.id);
      expect(u.created_at).toBe(a.created_at);
      expect(u.updated_at > a.updated_at).toBe(true);
      expect(reg.get('gamma').definition.description).toBe('x');
      expect(codeOf(() => reg.get('alpha'))).toBe('E_NOT_FOUND');
      expect(codeOf(() => reg.update('gamma', def('beta')))).toBe('E_CONFLICT');
      expect(reg.update('gamma', def('gamma')).version).toBe(3);
    });
  });

  it('clone copies the definition under a new name and id', () =>
    setup((home, reg) => {
      const a = reg.create(def('alpha', { skills: ['s1'] }));
      const c = reg.clone('alpha', 'alpha-2');
      expect(c.id).not.toBe(a.id);
      expect(c.version).toBe(1);
      expect(c.definition).toEqual({ ...a.definition, name: 'alpha-2' });
      expect(fs.existsSync(path.join(home.memory, c.id))).toBe(false);
      expect(codeOf(() => reg.clone('alpha', 'A/B'))).toBe('E_VALIDATION');
      expect(codeOf(() => reg.clone('alpha', 'alpha-2'))).toBe('E_CONFLICT');
    }));

  it('archive moves the directory and frees the name', () =>
    setup((home, reg) => {
      const a = reg.create(def('alpha'));
      const out = reg.archive('alpha');
      expect(out.id).toBe(a.id);
      expect(out.archived_to).toBe(path.join(home.archive, 'agents', a.id));
      expect(fs.existsSync(path.join(home.archive, 'agents', a.id, 'agent.yaml'))).toBe(true);
      expect(fs.existsSync(path.join(home.agents, a.id))).toBe(false);
      expect(codeOf(() => reg.get('alpha'))).toBe('E_NOT_FOUND');
      expect(reg.create(def('alpha')).id).not.toBe(a.id);
    }));

  it('reconcile indexes hand-written agents and reports invalid ones', () =>
    setup((home, reg, db) => {
      const good = 'ag_manual0000000001';
      const meta = { id: good, version: 3, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z' };
      fs.mkdirSync(path.join(home.agents, good));
      writeYamlAtomic(path.join(home.agents, good, 'agent.yaml'), def('manual'));
      writeYamlAtomic(path.join(home.agents, good, 'meta.yaml'), meta);
      const bad = 'ag_broken0000000001';
      fs.mkdirSync(path.join(home.agents, bad));
      fs.writeFileSync(path.join(home.agents, bad, 'agent.yaml'), 'name: [unclosed');
      fs.writeFileSync(path.join(home.agents, bad, 'meta.yaml'), 'x: 1');
      reg.create(def('alpha'));

      const r = reg.reconcile();
      expect(r.indexed).toBe(2);
      expect(r.invalid).toHaveLength(1);
      expect(r.invalid[0]?.path).toBe(path.join(home.agents, bad));
      expect(reg.list().map((a) => a.definition.name)).toEqual(['alpha', 'manual']);
      expect(reg.get('manual').version).toBe(3);

      fs.rmSync(path.join(home.agents, good), { recursive: true });
      reg.reconcile();
      expect(db.raw.prepare('SELECT COUNT(*) AS n FROM agent_index').get()).toEqual({ n: 1 });
    }));

  it('reconcile reports directories missing a file', () =>
    setup((home, reg) => {
      const id = 'ag_nometa00000000001';
      fs.mkdirSync(path.join(home.agents, id));
      writeYamlAtomic(path.join(home.agents, id, 'agent.yaml'), def('nometa'));
      const r = reg.reconcile();
      expect(r.indexed).toBe(0);
      expect(r.invalid).toEqual([{ path: path.join(home.agents, id), error: 'missing meta.yaml' }]);
    }));

  it('a failed write leaves no half-created or half-updated agent', () =>
    withTmpHome((home) => {
      const db = Database.open(home.dbPath);
      try {
        let failOn = 2;
        let calls = 0;
        const flaky = (file: string, value: unknown): void => {
          if (++calls === failOn) throw new Error('disk full');
          writeYamlAtomic(file, value);
        };
        const reg = new AgentRegistry(home, db, flaky);
        expect(() => reg.create(def('alpha'))).toThrow('disk full');
        expect(fs.readdirSync(home.agents)).toEqual([]);
        expect(reg.list()).toEqual([]);

        failOn = -1;
        const a = reg.create(def('alpha'));
        calls = 0;
        failOn = 2;
        expect(() => reg.update('alpha', def('alpha', { description: 'new' }))).toThrow('disk full');
        expect(reg.get('alpha')).toEqual(a);
      } finally {
        db.close();
      }
    }));

  it('a corrupt agent does not break the registry', () =>
    setup((home, reg) => {
      const a = reg.create(def('alpha'));
      reg.create(def('beta'));
      fs.writeFileSync(path.join(home.agents, a.id, 'agent.yaml'), 'name: [unclosed');
      expect(reg.list().map((x) => x.definition.name)).toEqual(['beta']);
      for (const fn of [() => reg.get('alpha'), () => reg.get(a.id), () => reg.update(a.id, def('alpha'))]) {
        try {
          fn();
          expect.unreachable();
        } catch (err) {
          expect(err).toBeInstanceOf(AndoError);
          expect((err as AndoError).code).toBe('E_VALIDATION');
          expect((err as AndoError).details).toHaveProperty('path');
        }
      }
      expect(reg.reconcile().invalid).toHaveLength(1);
    }));

  it('example agent files parse', () => {
    for (const f of ['johnny', 'librarian']) {
      const file = path.resolve(import.meta.dirname, '../../../examples/agents', `${f}.yaml`);
      expect(readYaml(file, AgentDefinitionSchema).name).toBe(f);
    }
    const j = readYaml(path.resolve(import.meta.dirname, '../../../examples/agents/johnny.yaml'), AgentDefinitionSchema);
    expect(j.description).toBe('iPhone implementation specialist');
    expect(j.system_prompt).toBe(
      'Implement iPhone features using project conventions.\nValidate platform assumptions and report evidence.\n',
    );
    expect(j.model).toEqual({ default: 'claude-sonnet-5-5', fallback: 'error' });
    expect(j.skills).toEqual(['ios-development']);
    expect(j.mcp_servers).toEqual(['project-tools']);
    expect(j.memory.access).toBe('read-write');
    expect(j.permissions).toEqual({ mode: 'ask', disallowed_tools: [] });
  });
});
