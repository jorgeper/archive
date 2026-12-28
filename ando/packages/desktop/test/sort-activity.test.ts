import type { AndoEvent } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { activityFor } from '../src/model/activity.js';
import { sortSessions } from '../src/model/sort.js';
import { inputRequest, sessionItem } from './helpers/fixtures.js';

const NOW = Date.parse('2026-11-08T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

const tool = (sessionId: string, seq: number, tool_name: string, input: Record<string, unknown>): { ev: AndoEvent; agent: string } => ({
  agent: 'librarian',
  ev: { schema_version: 1, id: `evt_${seq}`, seq, session_id: sessionId, turn_id: 'trn_1', ts: ago(1000), type: 'tool.started', payload: { tool_name, input } },
});

describe('sortSessions', () => {
  const needs = sessionItem({ id: 'needs', execution_state: 'waiting_for_input', pending_inputs: 1, updated_at: ago(9000) });
  const running = sessionItem({ id: 'running', execution_state: 'running', updated_at: ago(8000) });
  const idleOld = sessionItem({ id: 'idle-old', execution_state: 'idle', updated_at: ago(7000) });
  const idleNew = sessionItem({ id: 'idle-new', execution_state: 'interrupted', updated_at: ago(1000) });
  const ended = sessionItem({ id: 'ended', execution_state: 'failed', updated_at: ago(500) });
  const done = sessionItem({ id: 'done', execution_state: 'idle', task_status: 'completed', updated_at: ago(100) });
  const all = [done, ended, idleOld, running, idleNew, needs];

  it('sorts needs-you, running, idle, ended, completed and hides completed under active', () => {
    expect(sortSessions(all, 'active').map((s) => s.id)).toEqual(['needs', 'running', 'idle-new', 'idle-old', 'ended']);
    // A copy: the input order is untouched.
    expect(all[0]?.id).toBe('done');
  });

  it("'done' shows only completed; 'all' shows everything", () => {
    expect(sortSessions(all, 'done').map((s) => s.id)).toEqual(['done']);
    expect(sortSessions(all, 'all').map((s) => s.id)).toEqual(['needs', 'running', 'idle-new', 'idle-old', 'ended', 'done']);
  });
});

describe('activityFor', () => {
  it('activity: pending permission → needs you · permission: Bash (waiting, not live)', () => {
    const item = sessionItem({ execution_state: 'waiting_for_input', pending_inputs: 1 });
    expect(activityFor(item, [inputRequest()], [], NOW)).toEqual({ text: 'needs you · permission: Bash', tone: 'waiting', live: false });
  });

  it('activity: running with a tool start → the tool line, live true; running without one → thinking', () => {
    const item = sessionItem({ id: 'ses_a', execution_state: 'running', last_turn: { id: 'trn_1', status: 'active', started_at: ago(5000), ended_at: null } });
    const recent = [tool('ses_other', 1, 'Read', { file_path: 'x.ts' }), tool('ses_a', 2, 'Read', { file_path: 'keys.ts' }), tool('ses_other', 3, 'Bash', { command: 'ls' })];
    expect(activityFor(item, [], recent, NOW)).toEqual({ text: '⚙ Read keys.ts', tone: 'muted', live: true });
    expect(activityFor(item, [], [], NOW)).toEqual({ text: 'thinking', tone: 'muted', live: true });
  });

  it('activity: idle with a last turn → idle · last turn 14m ago (dim)', () => {
    const item = sessionItem({ execution_state: 'idle', last_turn: { id: 'trn_1', status: 'success', started_at: ago(15 * 60_000), ended_at: ago(14 * 60_000) } });
    expect(activityFor(item, [], [], NOW)).toEqual({ text: 'idle · last turn 14m ago', tone: 'dim', live: false });
  });

  it('activity: failed → failed · <reason> (failed tone)', () => {
    const item = sessionItem({ execution_state: 'failed', state_reason: 'worker\nexited (code 1)' });
    expect(activityFor(item, [], [], NOW)).toEqual({ text: 'failed · worker exited (code 1)', tone: 'failed', live: false });
  });
});
