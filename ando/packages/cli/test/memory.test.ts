import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));

describe('ando memory', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
    await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN]);
  });
  afterAll(async () => {
    await h.close();
  });

  it('write via stdin then read prints the content exactly', async () => {
    const w = await h.runCli(['memory', 'write', '--agent', 'librarian', 'todo'], { stdin: 'remember the milk\nline two\n' });
    expect(w.stderr).toBe('');
    expect(w.code).toBe(0);
    expect(w.stdout).toContain('memory todo written (revision 1)');
    const r = await h.runCli(['memory', 'read', '--agent', 'librarian', 'todo']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('remember the milk\nline two\n');
    const j = await h.runCli(['memory', 'read', '--agent', 'librarian', 'todo', '--json']);
    const res = JSON.parse(j.stdout) as { entry: { key: string }; content: string };
    expect(res.entry.key).toBe('todo');
    expect(res.content).toBe('remember the milk\nline two\n');
  });

  it('a second write with a stale expected revision is E_CONFLICT with a hint', async () => {
    const r = await h.runCli(['memory', 'write', '--agent', 'librarian', 'todo', '--expected-revision', '0'], { stdin: 'x' });
    expect(r.code).toBe(4);
    expect(r.stderr).toContain('E_CONFLICT');
    expect(r.stderr).toContain('current revision 1');
    expect(r.stderr).toContain('--expected-revision 1');
  });

  it('write without --expected-revision conflicts on an existing key', async () => {
    const r = await h.runCli(['memory', 'write', '--agent', 'librarian', 'todo'], { stdin: 'again' });
    expect(r.code).toBe(4);
    expect(r.stderr).toContain('E_CONFLICT');
    expect(r.stderr).toContain('current revision 1');
  });

  it('write with the right revision and from --file', async () => {
    const file = path.join(h.home.root, 'in.md');
    writeFileSync(file, 'from a file\n');
    const w = await h.runCli(['memory', 'write', '--agent', 'librarian', 'todo', '--file', file, '--expected-revision', '1']);
    expect(w.code).toBe(0);
    expect(w.stdout).toContain('(revision 2)');
  });

  it('empty stdin without --file is E_VALIDATION', async () => {
    const r = await h.runCli(['memory', 'write', '--agent', 'librarian', 'empty.md'], { stdin: '' });
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('content is required (pass --file or pipe stdin)');
  });

  it('a TTY stdin without --file fails promptly with E_VALIDATION', async () => {
    const tty = Object.assign(new Readable({ read() {} }), { isTTY: true });
    const started = Date.now();
    const r = await h.runCli(['memory', 'write', '--agent', 'librarian', 'tty-key'], { stdin: tty });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('E_VALIDATION');
    expect(r.stderr).toContain('--file');
  });

  it('--request-id makes a repeated write idempotent', async () => {
    const args = ['memory', 'write', '--agent', 'librarian', 'idem', '--request-id', 'req-1'];
    const a = await h.runCli(args, { stdin: 'one' });
    const b = await h.runCli(args, { stdin: 'one' });
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(a.stdout).toContain('(revision 1)');
    expect(b.stdout).toContain('(revision 1)');
    const l = await h.runCli(['memory', 'list', '--agent', 'librarian', '--json']);
    expect((JSON.parse(l.stdout) as Array<{ key: string }>).filter((e) => e.key === 'idem')).toHaveLength(1);
  });

  it('list shows the key; --json is an array', async () => {
    const r = await h.runCli(['memory', 'list', '--agent', 'librarian']);
    expect(r.stdout).toMatch(/KEY\s+REV\s+BYTES\s+UPDATED/);
    expect(r.stdout).toContain('todo');
    const j = await h.runCli(['memory', 'list', '--agent', 'librarian', '--json']);
    expect(Array.isArray(JSON.parse(j.stdout))).toBe(true);
  });

  it('search finds the key', async () => {
    const r = await h.runCli(['memory', 'search', '--agent', 'librarian', 'file', '--limit', '5']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/todo:1\s+from a file/);
    const j = await h.runCli(['memory', 'search', '--agent', 'librarian', 'file', '--json']);
    expect((JSON.parse(j.stdout) as Array<{ key: string }>)[0]?.key).toBe('todo');
  });
});
