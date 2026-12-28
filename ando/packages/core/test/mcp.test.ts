import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { McpDefinitionSchema } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { readYaml } from '../src/fs/atomic.js';
import { McpRegistry, requiredEnvNames } from '../src/mcp/registry.js';
import { withTmpHome } from './helpers/tmp-home.js';

const examples = path.resolve(import.meta.dirname, '../../../examples/mcp');

const stdio = {
  schema_version: 1,
  type: 'stdio',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
  env: { PROJECT_TOKEN: { from_env: 'ANDO_PROJECT_TOKEN' } },
};

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

describe('McpRegistry', () => {
  it('adds a stdio definition and round-trips via get', () =>
    withTmpHome((home) => {
      const reg = new McpRegistry(home);
      const rec = reg.add('project-tools', stdio);
      expect(rec.path).toBe(path.join(home.mcp, 'project-tools.yaml'));
      expect(existsSync(rec.path)).toBe(true);
      expect(reg.get('project-tools')).toEqual(rec);
      expect(rec.definition).toEqual(stdio);
    }));

  it('rejects literal env values', () =>
    withTmpHome((home) => {
      const reg = new McpRegistry(home);
      expect(code(() => reg.add('x', { ...stdio, env: { X: 'literal' } }))).toBe('E_VALIDATION');
      expect(existsSync(path.join(home.mcp, 'x.yaml'))).toBe(false);
    }));

  it('keeps a shell-looking command as literal fields', () =>
    withTmpHome((home) => {
      const reg = new McpRegistry(home);
      const rec = reg.add('sh', { schema_version: 1, type: 'stdio', command: 'sh -c "echo hi"', args: ['a'] });
      const got = reg.get('sh').definition;
      expect(rec.definition).toEqual(got);
      expect(got).toMatchObject({ command: 'sh -c "echo hi"', args: ['a'] });
    }));

  it('rejects invalid names before touching paths', () =>
    withTmpHome((home) => {
      const reg = new McpRegistry(home);
      expect(code(() => reg.add('a/b', stdio))).toBe('E_VALIDATION');
      expect(code(() => reg.get('../x'))).toBe('E_VALIDATION');
      expect(code(() => reg.remove('a/b'))).toBe('E_VALIDATION');
    }));

  it('conflicts unless replace is set', () =>
    withTmpHome((home) => {
      const reg = new McpRegistry(home);
      reg.add('s', stdio);
      expect(code(() => reg.add('s', stdio))).toBe('E_CONFLICT');
      const next = { ...stdio, command: 'node' };
      expect(reg.add('s', next, { replace: true }).definition).toMatchObject({ command: 'node' });
    }));

  it('lists sorted and skips invalid files', () =>
    withTmpHome((home) => {
      const reg = new McpRegistry(home);
      reg.add('b', stdio);
      reg.add('a', stdio);
      writeFileSync(path.join(home.mcp, 'bad.yaml'), 'type: nope\n');
      expect(reg.list().map((r) => r.name)).toEqual(['a', 'b']);
    }));

  it('get surfaces a hand-edited invalid file as an AndoError', () =>
    withTmpHome((home) => {
      const reg = new McpRegistry(home);
      writeFileSync(path.join(home.mcp, 'bad.yaml'), 'type: nope\n');
      expect(code(() => reg.get('bad'))).toBe('E_VALIDATION');
    }));

  it('removes, then get is E_NOT_FOUND', () =>
    withTmpHome((home) => {
      const reg = new McpRegistry(home);
      reg.add('s', stdio);
      reg.remove('s');
      expect(code(() => reg.get('s'))).toBe('E_NOT_FOUND');
      expect(code(() => reg.remove('s'))).toBe('E_NOT_FOUND');
    }));

  it('requiredEnvNames returns sorted unique names', () => {
    const def = McpDefinitionSchema.parse(stdio);
    expect(requiredEnvNames(def)).toEqual(['ANDO_PROJECT_TOKEN']);
    const http = McpDefinitionSchema.parse({
      schema_version: 1,
      type: 'http',
      url: 'https://x.example/mcp',
      headers: { B: { from_env: 'Z' }, A: { from_env: 'Z' }, C: { from_env: 'M' } },
    });
    expect(requiredEnvNames(http)).toEqual(['M', 'Z']);
  });

  it('example files parse', () => {
    for (const f of ['project-tools.yaml', 'docs-http.yaml']) {
      expect(() => readYaml(path.join(examples, f), McpDefinitionSchema)).not.toThrow();
    }
  });
});
