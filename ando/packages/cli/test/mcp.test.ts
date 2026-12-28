import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '../src/client/connection.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const STDIO = fileURLToPath(new URL('../../../examples/mcp/project-tools.yaml', import.meta.url));
const HTTP = fileURLToPath(new URL('../../../examples/mcp/docs-http.yaml', import.meta.url));

describe('ando mcp', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('add registers stdio and http definitions', async () => {
    const a = await h.runCli(['mcp', 'add', 'project-tools', '--from', STDIO]);
    expect(a.stderr).toBe('');
    expect(a.code).toBe(0);
    expect(a.stdout).toContain('mcp server project-tools added');
    expect((await h.runCli(['mcp', 'add', 'docs', '--from', HTTP])).code).toBe(0);
    expect((await h.runCli(['mcp', 'add', 'docs', '--from', HTTP])).code).toBe(4);
    expect((await h.runCli(['mcp', 'add', 'docs', '--from', HTTP, '--replace'])).code).toBe(0);
  });

  it('add of a missing file is E_NOT_FOUND', async () => {
    const r = await h.runCli(['mcp', 'add', 'x', '--from', '/nonexistent/x.yaml']);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain('E_NOT_FOUND');
  });

  it('show lists env names as unset when not in the environment', async () => {
    const r = await h.runCli(['mcp', 'show', 'project-tools']);
    expect(r.stdout).toContain('npx');
    expect(r.stdout).toMatch(/ANDO_PROJECT_TOKEN\s+unset/);
  });

  it('show reports env presence from the supervisor', async () => {
    const def = path.join(h.home.root, 'env-probe.yaml');
    writeFileSync(
      def,
      'schema_version: 1\ntype: stdio\ncommand: npx\nargs: [probe]\nenv:\n  A: { from_env: TOKEN_A }\n  B: { from_env: TOKEN_B }\n',
    );
    expect((await h.runCli(['mcp', 'add', 'env-probe', '--from', def])).code).toBe(0);
    const secret = 'super-secret-value';
    process.env['TOKEN_A'] = secret;
    try {
      const r = await h.runCli(['mcp', 'show', 'env-probe']);
      expect(r.code).toBe(0);
      expect(r.stdout).toMatch(/TOKEN_A\s+set/);
      expect(r.stdout).toMatch(/TOKEN_B\s+unset/);
      expect(r.stdout).not.toContain(secret);
      const j = await h.runCli(['mcp', 'show', 'env-probe', '--json']);
      expect(j.stdout).not.toContain(secret);
      const rec = JSON.parse(j.stdout) as { env_present: Record<string, boolean>; env_status: Array<{ var: string; set: boolean }> };
      expect(rec.env_present).toEqual({ TOKEN_A: true, TOKEN_B: false });
      expect(rec.env_status).toEqual([
        { var: 'TOKEN_A', set: true },
        { var: 'TOKEN_B', set: false },
      ]);
    } finally {
      delete process.env['TOKEN_A'];
    }
    const help = await h.runCli(['mcp', 'show', '--help']);
    expect(help.stdout.replace(/\s+/g, ' ')).toContain("supervisor's environment");
    expect((await h.runCli(['mcp', 'remove', 'env-probe'])).code).toBe(0);
  });

  it('show of an http server prints the url and header vars', async () => {
    const r = await h.runCli(['mcp', 'show', 'docs']);
    expect(r.stdout).toContain('https://docs.example.com/mcp');
    expect(r.stdout).toContain('DOCS_API_KEY');
  });

  it('list shows type, target and env count', async () => {
    const r = await h.runCli(['mcp', 'list']);
    expect(r.stdout).toMatch(/NAME\s+TYPE\s+TARGET\s+ENV/);
    expect(r.stdout).toMatch(/project-tools\s+stdio\s+npx .*\s+1/);
    const j = await h.runCli(['mcp', 'list', '--json']);
    expect(JSON.parse(j.stdout)).toHaveLength(2);
  });

  it('remove deletes', async () => {
    const r = await h.runCli(['mcp', 'remove', 'docs']);
    expect(r.code).toBe(0);
    expect((await h.runCli(['mcp', 'show', 'docs'])).code).not.toBe(0);
  });

  it('mcp show against a Phase 1 supervisor: E_PROTOCOL_VERSION with the restart hint, no stack trace', async () => {
    /** Answers `method` with a Phase 1 shaped payload (or an unknown-method error) and everything else for real. */
  const asOldSupervisor = (method: string, answer: unknown): void => {
    const original = Client.prototype.call;
    vi.spyOn(Client.prototype, 'call').mockImplementation(async function (this: Client, m: string, params: unknown, opts?: { idempotencyKey?: string }) {
      if (m === method) {
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return original.call(this, m, params, opts);
    } as typeof Client.prototype.call);
  };
    asOldSupervisor('mcp.show', { name: 'whatever', path: '/p', definition: { type: 'http', url: 'u' } });
    try {
      const r = await h.runCli(['mcp', 'show', 'whatever']);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain('E_PROTOCOL_VERSION');
      expect(r.stderr).toContain('MCP env status');
      expect(r.stderr).toContain('ando server stop && ando server start');
      expect(r.stderr).not.toMatch(/\n\s+at /);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
