import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Harness, startHarness } from './helpers/cli-harness.js';

describe('ando ui', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('refuses without a TTY: exit 5, E_VALIDATION naming the interactive terminal', async () => {
    const r = await h.runCli(['ui']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('E_VALIDATION');
    expect(r.stderr).toContain('interactive terminal');
    expect(r.stderr).toContain('ando session list');
    expect(r.stdout).toBe('');
  });

  it('refuses --json the same way', async () => {
    const r = await h.runCli(['ui', '--json']);
    expect(r.code).toBe(5);
    expect(r.stderr).toContain('E_VALIDATION');
    expect(r.stderr).toContain('interactive terminal');
  });
});
