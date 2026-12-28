import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  type AgentDefinition,
  AgentDefinitionSchema,
  type AgentRecord,
  AndoError,
  isId,
  NameSchema,
  newId,
} from '@ando/protocol';
import { z } from 'zod';
import type { Database } from '../db/database.js';
import { readYaml, writeFileAtomic, writeYamlAtomic } from '../fs/atomic.js';
import type { AndoHome } from '../home.js';
import { nowIso } from '../time.js';

export type AgentRef = string;

const MetaSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().min(1),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
type Meta = z.infer<typeof MetaSchema>;

function parseDefinition(input: unknown): AgentDefinition {
  const result = AgentDefinitionSchema.safeParse(input);
  if (result.success) return result.data;
  const first = result.error.issues[0];
  const where = first === undefined ? 'invalid' : `${first.path.join('.') || '<root>'}: ${first.message}`;
  throw new AndoError('E_VALIDATION', where, { issues: result.error.issues });
}

/** Disk (`agents/<id>/{agent,meta}.yaml`) is canonical; `agent_index` is a name -> id cache. */
export class AgentRegistry {
  constructor(
    private readonly home: AndoHome,
    private readonly db: Database,
    private readonly writeYaml: (file: string, value: unknown) => void = writeYamlAtomic,
  ) {
    this.reconcile();
  }

  create(definition: unknown): AgentRecord {
    const def = parseDefinition(definition);
    this.assertNameFree(def.name);
    const now = nowIso();
    return this.write({ id: newId('ag'), version: 1, created_at: now, updated_at: now }, def);
  }

  list(): AgentRecord[] {
    const rows = this.db.raw.prepare('SELECT id FROM agent_index ORDER BY name').all() as { id: string }[];
    const out: AgentRecord[] = [];
    for (const r of rows) {
      try {
        out.push(this.load(r.id));
      } catch {
        // unloadable agents are reported by reconcile().invalid
      }
    }
    return out;
  }

  get(ref: AgentRef): AgentRecord {
    return this.load(this.resolveId(ref));
  }

  update(ref: AgentRef, definition: unknown): AgentRecord {
    const def = parseDefinition(definition);
    const current = this.get(ref);
    if (def.name !== current.definition.name) this.assertNameFree(def.name);
    return this.write(
      {
        id: current.id,
        version: current.version + 1,
        created_at: current.created_at,
        updated_at: nowIso(),
      },
      def,
    );
  }

  clone(sourceRef: AgentRef, newName: string): AgentRecord {
    const name = NameSchema.safeParse(newName);
    if (!name.success) {
      throw new AndoError('E_VALIDATION', `name: ${name.error.issues[0]?.message ?? 'invalid'}`, {
        issues: name.error.issues,
      });
    }
    const source = this.get(sourceRef);
    return this.create({ ...source.definition, name: name.data });
  }

  archive(ref: AgentRef): { id: string; archived_to: string } {
    const id = this.resolveId(ref);
    const target = path.join(this.home.archive, 'agents', id);
    if (existsSync(target)) {
      throw new AndoError('E_CONFLICT', `archive target already exists: ${target}`, { id, path: target });
    }
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    renameSync(this.dir(id), target);
    this.db.raw.prepare('DELETE FROM agent_index WHERE id = ?').run(id);
    return { id, archived_to: target };
  }

  reconcile(): { indexed: number; invalid: Array<{ path: string; error: string }> } {
    const invalid: Array<{ path: string; error: string }> = [];
    const valid: Array<{ meta: Meta; name: string }> = [];
    const seen = new Map<string, string>();
    const entries = existsSync(this.home.agents) ? readdirSync(this.home.agents, { withFileTypes: true }) : [];
    for (const entry of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      const dir = path.join(this.home.agents, entry.name);
      try {
        for (const f of ['agent.yaml', 'meta.yaml']) {
          if (!existsSync(path.join(dir, f))) throw new Error(`missing ${f}`);
        }
        const def = readYaml(path.join(dir, 'agent.yaml'), AgentDefinitionSchema);
        const meta = readYaml(path.join(dir, 'meta.yaml'), MetaSchema);
        if (meta.id !== entry.name) {
          throw new Error(`meta.yaml id ${meta.id} does not match directory ${entry.name}`);
        }
        const other = seen.get(def.name);
        if (other !== undefined) throw new Error(`name ${def.name} already used by ${other}`);
        seen.set(def.name, entry.name);
        valid.push({ meta, name: def.name });
      } catch (err) {
        invalid.push({ path: dir, error: err instanceof Error ? err.message : String(err) });
      }
    }
    this.db.transaction(() => {
      this.db.raw.prepare('DELETE FROM agent_index').run();
      const insert = this.db.raw.prepare(
        'INSERT INTO agent_index (id, name, version, updated_at) VALUES (?, ?, ?, ?)',
      );
      for (const { meta, name } of valid) insert.run(meta.id, name, meta.version, meta.updated_at);
    });
    return { indexed: valid.length, invalid };
  }

  private dir(id: string): string {
    return path.join(this.home.agents, id);
  }

  private assertNameFree(name: string): void {
    const id = this.idByName(name);
    if (id !== undefined) {
      throw new AndoError('E_CONFLICT', `agent name already in use: ${name}`, { name, existing_id: id });
    }
  }

  private idByName(name: string): string | undefined {
    const row = this.db.raw.prepare('SELECT id FROM agent_index WHERE name = ?').get(name) as
      | { id: string }
      | undefined;
    return row?.id;
  }

  private resolveId(ref: AgentRef): string {
    if (isId(ref, 'ag')) {
      if (existsSync(path.join(this.dir(ref), 'agent.yaml'))) return ref;
    } else {
      const id = this.idByName(ref);
      if (id !== undefined) return id;
    }
    throw new AndoError('E_NOT_FOUND', `agent not found: ${ref}`, { ref });
  }

  private load(id: string): AgentRecord {
    const dir = this.dir(id);
    let definition: AgentDefinition;
    let meta: Meta;
    try {
      definition = readYaml(path.join(dir, 'agent.yaml'), AgentDefinitionSchema);
      meta = readYaml(path.join(dir, 'meta.yaml'), MetaSchema);
    } catch (err) {
      const cause = err instanceof Error ? err.message : String(err);
      throw new AndoError('E_VALIDATION', `agent ${id} is unreadable: ${cause}`, { path: dir, cause });
    }
    return { id, version: meta.version, created_at: meta.created_at, updated_at: meta.updated_at, definition };
  }

  private write(meta: Meta, definition: AgentDefinition): AgentRecord {
    const dir = this.dir(meta.id);
    const files = [path.join(dir, 'agent.yaml'), path.join(dir, 'meta.yaml')] as const;
    const previous = files.map((f) => (existsSync(f) ? readFileSync(f) : undefined));
    const isNew = !existsSync(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      this.writeYaml(files[0], definition);
      this.writeYaml(files[1], meta);
    } catch (err) {
      // keep the pair consistent: remove a half-created agent, or restore the previous files
      if (isNew) rmSync(dir, { recursive: true, force: true });
      else
        files.forEach((f, i) => {
          const old = previous[i];
          if (old !== undefined) writeFileAtomic(f, old);
        });
      throw err;
    }
    this.db.raw
      .prepare(
        `INSERT INTO agent_index (id, name, version, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, version = excluded.version, updated_at = excluded.updated_at`,
      )
      .run(meta.id, definition.name, meta.version, meta.updated_at);
    return { ...meta, definition };
  }
}
