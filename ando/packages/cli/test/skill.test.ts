import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));

describe('ando skill', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('add registers the skill from a directory', async () => {
    const r = await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING]);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('skill note-taking added');
    expect(r.stdout).toMatch(/sha256 [0-9a-f]{8}/);
  });

  it('add again without --replace conflicts, with --replace succeeds', async () => {
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(4);
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING, '--replace'])).code).toBe(0);
  });

  it('list --json has sha256', async () => {
    const r = await h.runCli(['skill', 'list', '--json']);
    expect(r.code).toBe(0);
    const rows = JSON.parse(r.stdout) as Array<{ name: string; sha256: string }>;
    expect(rows[0]?.name).toBe('note-taking');
    expect(rows[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('list human is a table', async () => {
    const r = await h.runCli(['skill', 'list']);
    expect(r.stdout).toMatch(/NAME\s+DESCRIPTION\s+SHA256/);
    expect(r.stdout).toContain('note-taking');
  });

  it('show prints a panel with files', async () => {
    const r = await h.runCli(['skill', 'show', 'note-taking']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('SKILL.md');
    expect(r.stdout).toContain('sha256');
  });

  it('remove is refused while an agent references it', async () => {
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN])).code).toBe(0);
    const r = await h.runCli(['skill', 'remove', 'note-taking']);
    expect(r.code).toBe(4);
    expect(r.stderr).toContain('E_REFERENCED');
    expect(r.stderr).toContain('librarian');
    expect(r.stderr).toContain('referenced by agents: librarian');
  });

  it('remove succeeds once unreferenced', async () => {
    expect((await h.runCli(['agent', 'delete', 'librarian', '--yes'])).code).toBe(0);
    const r = await h.runCli(['skill', 'remove', 'note-taking']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('removed');
  });
});
