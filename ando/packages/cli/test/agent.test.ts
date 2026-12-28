import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));

describe('ando agent', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('create --json prints the record with an id', async () => {
    const r = await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN, '--json']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const rec = JSON.parse(r.stdout) as { id: string; definition: { name: string } };
    expect(rec.id).toMatch(/\S/);
    expect(rec.definition.name).toBe('librarian');
  });

  it('list --json is an array of one', async () => {
    const r = await h.runCli(['agent', 'list', '--json']);
    expect(r.code).toBe(0);
    const list = JSON.parse(r.stdout) as unknown[];
    expect(list).toHaveLength(1);
  });

  it('list human output is a table with the agent', async () => {
    const r = await h.runCli(['agent', 'list']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/NAME\s+ID\s+VERSION\s+MODEL\s+MODE/);
    expect(r.stdout).toMatch(/librarian\s+\S+\s+1\s+claude-sonnet-5-5\s+ask/);
    expect(r.stdout).not.toMatch(/\u001b\[/);
  });

  it('show human output contains the name and model', async () => {
    const r = await h.runCli(['agent', 'show', 'librarian']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('librarian');
    expect(r.stdout).toContain('claude-sonnet-5-5');
    expect(r.stdout).toContain('read-write');
    expect(r.stdout).toContain('librarian for a personal notes folder');
    expect(r.stdout).not.toMatch(/\u001b\[/);
  });

  it('create rejects a file whose name differs from NAME with E_VALIDATION', async () => {
    const r = await h.runCli(['agent', 'create', 'other', '--from', LIBRARIAN]);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('error[E_VALIDATION]');
  });

  it('create sets the name from NAME when the file has none', async () => {
    const file = path.join(h.home.root, 'noname.yaml');
    writeFileSync(file, 'schema_version: 1\nsystem_prompt: You help.\nmodel:\n  default: claude-sonnet-5-5\n');
    const r = await h.runCli(['agent', 'create', 'helper', '--from', file, '--json']);
    expect(r.code).toBe(0);
    expect((JSON.parse(r.stdout) as { definition: { name: string } }).definition.name).toBe('helper');
  });

  it('create with a missing file: exit 3', async () => {
    const r = await h.runCli(['agent', 'create', 'x', '--from', path.join(h.home.root, 'missing.yaml')]);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('error[E_NOT_FOUND]');
  });

  it('create with invalid YAML: exit 5 and a single-line error', async () => {
    const file = path.join(h.home.root, 'bad.yaml');
    writeFileSync(file, 'name: x\nsystem_prompt: [unclosed\nmodel: {\n');
    const r = await h.runCli(['agent', 'create', 'x', '--from', file]);
    expect(r.code).toBe(5);
    const lines = r.stderr.trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^error\[E_VALIDATION\]: .*is not valid YAML: \S/);
    const json = await h.runCli(['agent', 'create', 'x', '--from', file, '--json']);
    const e = JSON.parse(json.stderr) as { error: { details: { yaml_error: string; line_pos?: unknown } } };
    expect(e.error.details.yaml_error).toContain('\n');
    expect(e.error.details.line_pos).toBeDefined();
  });

  it('update and clone', async () => {
    const file = path.join(h.home.root, 'helper2.yaml');
    writeFileSync(file, 'schema_version: 1\nname: helper\nsystem_prompt: You help more.\nmodel:\n  default: claude-sonnet-5-5\n');
    const u = await h.runCli(['agent', 'update', 'helper', '--from', file, '--json', '--request-id', 'req-1']);
    expect(u.code).toBe(0);
    expect((JSON.parse(u.stdout) as { version: number }).version).toBe(2);
    const c = await h.runCli(['agent', 'clone', 'helper', 'helper-copy']);
    expect(c.code).toBe(0);
    expect(c.stdout).toContain('helper-copy');
    const del = await h.runCli(['agent', 'delete', 'helper-copy', '--yes', '--json']);
    expect(del.code).toBe(0);
    const del2 = await h.runCli(['agent', 'delete', 'helper', '--yes']);
    expect(del2.code).toBe(0);
  });

  it('delete without --yes when non-interactive: exit 5, E_CONFIRMATION_REQUIRED with a hint', async () => {
    const r = await h.runCli(['agent', 'delete', 'librarian']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('E_CONFIRMATION_REQUIRED');
    expect(r.stderr).toContain('hint: re-run with --yes');
    expect(r.stdout).toBe('');
  });

  it('delete --yes archives the agent and lists what was retained', async () => {
    const r = await h.runCli(['agent', 'delete', 'librarian', '--yes']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('archived to');
    expect(r.stdout).toContain('sessions');
    const list = await h.runCli(['agent', 'list', '--json']);
    expect(JSON.parse(list.stdout)).toEqual([]);
  });

  it('show of an unknown agent: exit 3, error[E_NOT_FOUND]', async () => {
    const r = await h.runCli(['agent', 'show', 'nope']);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('error[E_NOT_FOUND]');
  });

  it('unknown command: exit 2 with usage on stderr', async () => {
    const r = await h.runCli(['frobnicate']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('frobnicate');
    expect(r.stderr).toContain('Usage');
    expect(r.stdout).toBe('');
  });
});
