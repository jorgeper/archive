import { describe, expect, it } from 'vitest';
import { ConfigSchema, TRANSITIONS } from '../src/index.js';

describe('TRANSITIONS', () => {
  it('maps the legal moves and leaves send on a busy session undefined', () => {
    expect(TRANSITIONS.running.turn_success).toBe('idle');
    expect(TRANSITIONS.idle.send).toBe('running');
    expect(TRANSITIONS.running.send).toBeUndefined();
  });
});

describe('ConfigSchema', () => {
  it('fills the defaults', () => {
    expect(ConfigSchema.parse({ schema_version: 1 })).toEqual({
      schema_version: 1,
      max_concurrent_sessions: 3,
      worker_idle_timeout_seconds: 900,
      default_harness: 'claude-code',
    });
  });
  it('rejects an unknown key', () => {
    expect(ConfigSchema.safeParse({ schema_version: 1, bogus: 1 }).success).toBe(false);
  });
});
