import { buildProgram } from '@ando/cli';
import { describe, expect, it } from 'vitest';
import { cliCommandNames, PARITY } from '../src/actions/parity.js';
import { findAction } from '../src/actions/registry.js';

describe('CLI parity', () => {
  it('every CLI command has a parity entry and every entry is a CLI command', () => {
    const names = cliCommandNames(buildProgram({ isTTY: false }));
    const keys = Object.keys(PARITY);
    const missing = names.filter((n) => !keys.includes(n));
    const stale = keys.filter((k) => !names.includes(k));
    expect({ missing, stale }, `CLI commands without a desktop path: [${missing.join(', ')}]; PARITY keys that are not CLI commands: [${stale.join(', ')}]`).toEqual({
      missing: [],
      stale: [],
    });
    expect(names).toContain('session attach');
    expect(names).toContain('attach');
  });

  it('action entries name registered actions', () => {
    for (const [key, p] of Object.entries(PARITY)) if (p.kind === 'action') expect(() => findAction(p.id), key).not.toThrow();
  });

  it('refused entries carry a reason and views say where', () => {
    for (const [key, p] of Object.entries(PARITY)) {
      if (p.kind === 'refused') expect(p.reason.trim(), key).not.toBe('');
      if (p.kind === 'view') expect(p.where.trim(), key).not.toBe('');
    }
    expect(PARITY['init']).toEqual({ kind: 'refused', reason: 'the app does not create Ando homes; run ando init' });
    expect(PARITY['approval respond']).toEqual({ kind: 'action', id: 'inbox.allow' });
  });
});
