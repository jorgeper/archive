import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { AndoError, type McpDefinition, McpDefinitionSchema, type McpRecord, NameSchema } from '@ando/protocol';
import { readYaml, writeYamlAtomic } from '../fs/atomic.js';
import type { AndoHome } from '../home.js';

function validName(name: string): string {
  const parsed = NameSchema.safeParse(name);
  if (!parsed.success) {
    throw new AndoError('E_VALIDATION', `Invalid MCP server name "${name}": ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  }
  return parsed.data;
}

function parseDefinition(input: unknown): McpDefinition {
  const result = McpDefinitionSchema.safeParse(input);
  if (result.success) return result.data;
  const first = result.error.issues[0];
  const where = first === undefined ? 'invalid' : `${first.path.join('.') || '<root>'}: ${first.message}`;
  throw new AndoError('E_VALIDATION', where, { issues: result.error.issues });
}

/** Sorted, de-duplicated environment variable names a definition reads via `from_env`. */
export function requiredEnvNames(def: McpDefinition): string[] {
  const refs = def.type === 'stdio' ? def.env : def.headers;
  return [...new Set(Object.values(refs).map((r) => r.from_env))].sort();
}

/** MCP server definitions live as `<home.mcp>/<name>.yaml`. */
export class McpRegistry {
  constructor(private readonly home: AndoHome) {}

  add(name: string, definition: unknown, opts: { replace?: boolean } = {}): McpRecord {
    const mcpName = validName(name);
    const def = parseDefinition(definition);
    const file = this.file(mcpName);
    if (existsSync(file) && opts.replace !== true) {
      throw new AndoError('E_CONFLICT', `MCP server already exists: ${mcpName}`, { name: mcpName });
    }
    writeYamlAtomic(file, def);
    return { name: mcpName, definition: def, path: file };
  }

  list(): McpRecord[] {
    if (!existsSync(this.home.mcp)) return [];
    const out: McpRecord[] = [];
    for (const entry of readdirSync(this.home.mcp, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.yaml')) continue;
      try {
        out.push(this.get(entry.name.slice(0, -'.yaml'.length)));
      } catch {
        // skip unreadable or invalid definition files
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): McpRecord {
    const mcpName = validName(name);
    const file = this.file(mcpName);
    if (!existsSync(file)) throw new AndoError('E_NOT_FOUND', `MCP server not found: ${mcpName}`, { name: mcpName });
    return { name: mcpName, definition: readYaml(file, McpDefinitionSchema), path: file };
  }

  remove(name: string): void {
    const mcpName = validName(name);
    const file = this.file(mcpName);
    if (!existsSync(file)) throw new AndoError('E_NOT_FOUND', `MCP server not found: ${mcpName}`, { name: mcpName });
    rmSync(file);
  }

  private file(name: string): string {
    return path.join(this.home.mcp, `${name}.yaml`);
  }
}
