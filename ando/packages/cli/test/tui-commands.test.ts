import { fileURLToPath } from 'node:url';
import { AndoError } from '@ando/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '../src/client/connection.js';
import { refusalFor, runCommand, tokenize } from '../src/ui/tui/commands.js';
import { type Harness, startHarness } from './helpers/cli-harness.js';

const LIBRARIAN = fileURLToPath(new URL('../../../examples/agents/librarian.yaml', import.meta.url));
const NOTE_TAKING = fileURLToPath(new URL('../../../examples/skills/note-taking', import.meta.url));

describe('tokenize', () => {
  it('keeps quoted strings intact', () => {
    expect(tokenize(`session create --agent a --task "file my notes" --workspace '/tmp/x y'`)).toEqual([
      'session', 'create', '--agent', 'a', '--task', 'file my notes', '--workspace', '/tmp/x y',
    ]);
  });
  it('handles escapes', () => {
    expect(tokenize('a\\ b')).toEqual(['a b']);
    expect(tokenize(String.raw`say "a \"q\" \\ b" 'c\d'`)).toEqual(['say', 'a "q" \\ b', 'c\\d']);
  });
  it('drops a leading ando', () => {
    expect(tokenize('ando agent list')).toEqual(['agent', 'list']);
  });
  it('throws E_VALIDATION on an unterminated quote', () => {
    try {
      tokenize('x "abc');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AndoError);
      expect((err as AndoError).code).toBe('E_VALIDATION');
    }
  });
});

describe('refusalFor', () => {
  it('allows ordinary commands', () => {
    expect(refusalFor(['agent', 'list'])).toBeNull();
    expect(refusalFor(['session', 'send', 'ses_1', 'hi'])).toBeNull();
    expect(refusalFor(['memory', 'write', 'k', '--agent', 'a', '--file', 'f'])).toBeNull();
    expect(refusalFor(['memory', 'write', 'k', '--agent', 'a', '--file=f'])).toBeNull();
    expect(refusalFor(['--json', 'agent', 'list'])).toBeNull();
    expect(refusalFor(['session', '--json', 'list'])).toBeNull();
  });
  it.each([
    [['ui']],
    [['attach', 'x']],
    [['session', 'attach', 'x']],
    [['init']],
    [['server', 'stop']],
    [['session', 'observe', 'x', '--follow']],
    [['session', 'send', 'x', 'hi', '--follow']],
    [['events', '--follow']],
    [['memory', 'write', 'k', '--agent', 'a']],
    [['--json', 'attach', 'x']],
    [['--no-color', 'init']],
    [['--json', 'server', 'stop']],
    [['--home', '/x', 'events', '--follow']],
    [['--home=/x', 'events', '--follow']],
    [['--json', 'ui']],
  ])('refuses %j', (argv) => {
    expect(refusalFor(argv)).toEqual(expect.any(String));
  });
});

describe('refusalFor with global options between group and subcommand', () => {
  it.each([
    [['session', '--json', 'observe', 'ses_x', '--follow'], ['session', 'observe', 'ses_x', '--follow']],
    [['server', '--no-color', 'stop'], ['server', 'stop']],
    [['session', '--no-autostart', 'send', 'ses_x', 'hi', '--follow'], ['session', 'send', 'ses_x', 'hi', '--follow']],
    [['session', '--home', '/x', 'observe', 'ses_x', '--follow'], ['session', 'observe', 'ses_x', '--follow']],
    [['server', '--home=/x', 'stop'], ['server', 'stop']],
    [['session', '--request-id', 'k', 'attach', 'ses_x'], ['session', 'attach', 'ses_x']],
  ])('refuses %j like the plain form', (argv, plain) => {
    const expected = refusalFor(plain);
    expect(expected).toEqual(expect.any(String));
    expect(refusalFor(argv)).toBe(expected);
  });
});

describe('runCommand', () => {
  let h: Harness;
  let client: Client;
  beforeAll(async () => {
    h = await startHarness();
    expect((await h.runCli(['skill', 'add', 'note-taking', '--path', NOTE_TAKING])).code).toBe(0);
    expect((await h.runCli(['agent', 'create', 'librarian', '--from', LIBRARIAN])).code).toBe(0);
    client = await Client.connect(h.home, { autostart: false, clientName: 'test' });
  });
  afterAll(async () => {
    client.close();
    await h.close();
  });
  const deps = () => ({ client, home: h.home, env: process.env });

  it('runs the real program over the injected client and captures output', async () => {
    const r = await runCommand('agent list', deps());
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('librarian');
    expect(r.stderr).toBe('');
    await expect(client.call('server.status', {})).resolves.toBeDefined();
    const bad = await runCommand('agent show nope', deps());
    expect(bad.code).toBe(3);
    expect(bad.stderr).toContain('error[E_NOT_FOUND]');
  });
  it('refuses without running the program', async () => {
    const r = await runCommand('attach x', deps());
    expect(r.refused).not.toBeNull();
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
  });
  it('reports a tokenizer error as a usage error', async () => {
    const r = await runCommand('agent "list', deps());
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error[E_VALIDATION]');
  });
  it('--json does not strip colour from later commands or touch process.env.NO_COLOR', async () => {
    const before = process.env['NO_COLOR'];
    delete process.env['NO_COLOR'];
    try {
      await runCommand('agent list --json', deps());
      const r = await runCommand('agent list', deps());
      expect(/\u001b\[/.test(r.stdout)).toBe(true);
      expect(process.env['NO_COLOR']).toBeUndefined();
    } finally {
      if (before !== undefined) process.env['NO_COLOR'] = before;
    }
  });
  it('colours output even without a TTY', async () => {
    const r = await runCommand('agent list', deps());
    expect(/\u001b\[/.test(r.stdout)).toBe(true);
  });
});
