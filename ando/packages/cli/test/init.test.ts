import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runCli } from './helpers/cli-harness.js';
import { withTmpHome } from './helpers/tmp-home.js';

describe('ando init', () => {
  it('--json reports the home and what it created; a second run creates nothing', () =>
    withTmpHome(
      async (home) => {
        const first = await runCli(['init', '--json'], { home });
        expect(first.code).toBe(0);
        expect(first.stderr).toBe('');
        const a = JSON.parse(first.stdout) as { home: string; created: string[] };
        expect(a.home).toBe(home.root);
        expect(a.created).toContain(home.configPath);
        expect(existsSync(home.configPath)).toBe(true);

        const second = await runCli(['init', '--json'], { home });
        expect(second.code).toBe(0);
        expect(JSON.parse(second.stdout)).toEqual({ home: home.root, created: [] });
      },
      { init: false },
    ));

  it('human output shows the banner and the created paths, with zero ANSI codes when color is off', () =>
    withTmpHome(
      async (home) => {
        const r = await runCli(['init'], { home });
        expect(r.code).toBe(0);
        expect(r.stdout).toContain('local-first agent sessions');
        expect(r.stdout).toContain(home.configPath);
        expect(r.stdout).not.toMatch(/\u001b\[/);
        const again = await runCli(['init'], { home });
        expect(again.stdout).toContain('already initialized');
      },
      { init: false },
    ));

  it('--home overrides ANDO_HOME', () =>
    withTmpHome(
      async (home) => {
        const other = `${home.root}-other`;
        const r = await runCli(['--home', other, 'init', '--json'], { home });
        expect(r.code).toBe(0);
        expect((JSON.parse(r.stdout) as { home: string }).home).toBe(other);
      },
      { init: false },
    ));
});
