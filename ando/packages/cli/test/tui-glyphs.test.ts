import type { ExecutionState, SessionListItem, TaskStatus } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { sortSessions, stateGlyph } from '../src/ui/tui/glyphs.js';

const item = (id: string, execution_state: ExecutionState, updated_at: string, task_status: TaskStatus = 'open', pending_inputs = 0): SessionListItem =>
  ({ id, execution_state, task_status, updated_at, pending_inputs }) as SessionListItem;

describe('stateGlyph', () => {
  it.each([
    ['running', '●'],
    ['waiting_for_input', '◐'],
    ['idle', '○'],
    ['created', '○'],
    ['stopped', '■'],
    ['interrupted', '■'],
    ['failed', '✕'],
    ['recovery_required', '✕'],
  ] as Array<[ExecutionState, string]>)('%s → %s', (state, glyph) => {
    expect(stateGlyph({ execution_state: state, task_status: 'open' })).toBe(glyph);
  });

  it('a completed task is ✓ whatever its execution state', () => {
    expect(stateGlyph({ execution_state: 'idle', task_status: 'completed' })).toBe('✓');
    expect(stateGlyph({ execution_state: 'failed', task_status: 'completed' })).toBe('✓');
  });
});

describe('sortSessions', () => {
  const rows = [
    item('done-new', 'idle', '2026-11-08T10:09:00Z', 'completed'),
    item('stopped', 'stopped', '2026-11-08T10:08:00Z'),
    item('idle-old', 'idle', '2026-11-08T10:01:00Z'),
    item('failed', 'failed', '2026-11-08T10:07:00Z'),
    item('waiting', 'waiting_for_input', '2026-11-08T10:02:00Z'),
    item('created', 'created', '2026-11-08T10:06:00Z'),
    item('running', 'running', '2026-11-08T10:03:00Z'),
    item('done-old', 'running', '2026-11-08T10:00:00Z', 'completed'),
    item('interrupted', 'interrupted', '2026-11-08T10:04:00Z'),
    item('recovery', 'recovery_required', '2026-11-08T10:05:00Z'),
  ];

  it('sortSessions puts needs-you first, then running, and completed last; hideCompleted hides them', () => {
    expect(sortSessions(rows, false).map((r) => r.id)).toEqual([
      'waiting',
      'running',
      'created',
      'interrupted',
      'idle-old',
      'stopped',
      'failed',
      'recovery',
      'done-new',
      'done-old',
    ]);
    expect(sortSessions(rows, true).map((r) => r.id)).toEqual([
      'waiting',
      'running',
      'created',
      'interrupted',
      'idle-old',
      'stopped',
      'failed',
      'recovery',
    ]);
  });

  it('a waiting session sorts above a running one, which sorts above idle, stopped and completed', () => {
    const board = [
      item('completed', 'idle', '2026-11-08T10:05:00Z', 'completed'),
      item('stopped', 'stopped', '2026-11-08T10:04:00Z'),
      item('idle', 'idle', '2026-11-08T10:03:00Z'),
      item('running', 'running', '2026-11-08T10:02:00Z'),
      item('waiting', 'waiting_for_input', '2026-11-08T10:01:00Z'),
    ];
    expect(sortSessions(board, false).map((r) => r.id)).toEqual(['waiting', 'running', 'idle', 'stopped', 'completed']);
    // A pending input needs you even before the state flips to waiting_for_input.
    const asking = item('asking', 'running', '2026-11-08T10:00:00Z', 'open', 1);
    expect(sortSessions([...board, asking], false).map((r) => r.id)).toEqual(['waiting', 'asking', 'running', 'idle', 'stopped', 'completed']);
  });

  it('does not mutate its input', () => {
    const copy = [...rows];
    sortSessions(rows, true);
    expect(rows).toEqual(copy);
  });
});
