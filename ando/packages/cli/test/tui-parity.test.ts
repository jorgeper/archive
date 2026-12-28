import { describe, expect, it } from 'vitest';
import { findAction } from '../src/ui/tui/actions/registry.js';
import { cliCommandNames, PARITY } from '../src/ui/tui/actions/parity.js';
import { refusalFor } from '../src/ui/tui/commands.js';
import { buildProgram } from '../src/program.js';

describe('CLI parity', () => {
  it('every CLI command has a parity entry', () => {
    const names = cliCommandNames(buildProgram({}));
    const keys = Object.keys(PARITY);
    const missing = names.filter((n) => !keys.includes(n));
    const stale = keys.filter((k) => !names.includes(k));
    expect({ missing, stale }, `CLI commands without a UI path: [${missing.join(', ')}]; PARITY keys that are not CLI commands: [${stale.join(', ')}]`).toEqual({
      missing: [],
      stale: [],
    });
    expect(names).toContain('session attach');
    expect(names).toContain('attach');
    expect(names).not.toContain('session events');
  });

  it('action entries name registered actions', () => {
    for (const [key, p] of Object.entries(PARITY)) if (p.kind === 'action') expect(() => findAction(p.id), key).not.toThrow();
  });

  it('refused entries are refused by the runner', () => {
    for (const [key, p] of Object.entries(PARITY)) if (p.kind === 'refused') expect(typeof refusalFor(key.split(' ')), key).toBe('string');
  });
});
