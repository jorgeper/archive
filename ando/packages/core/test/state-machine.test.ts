import { AndoError, type ExecutionState } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { type SessionAction, transition } from '../src/index.js';

const ACTIONS: SessionAction[] = [
  'send', 'turn_success', 'turn_error', 'input_requested', 'input_resolved',
  'interrupt', 'stop', 'resume', 'worker_exit', 'supervisor_restart',
];

// Literal copy of the spec table. '' = E_STATE, 'BUSY' = E_BUSY.
const TABLE: Record<ExecutionState, string[]> = {
  //                       send       ok      err      inreq     inres      int            stop       resume  wexit     restart
  created:            ['running', '', '', '', '', '', '', 'idle', '', 'created'],
  idle:               ['running', '', '', '', '', '', 'stopped', '', 'stopped', 'stopped'],
  running:            ['BUSY', 'idle', 'failed', 'waiting_for_input', '', 'interrupted', 'stopped', '', 'failed', 'recovery_required'],
  waiting_for_input:  ['BUSY', '', 'failed', '', 'running', 'interrupted', 'stopped', '', 'recovery_required', 'recovery_required'],
  interrupted:        ['running', '', '', '', '', '', 'stopped', 'idle', 'stopped', 'stopped'],
  failed:             ['running', '', '', '', '', '', 'stopped', 'idle', '', 'failed'],
  stopped:            ['running', '', '', '', '', '', '', 'idle', '', 'stopped'],
  recovery_required:  ['running', '', '', '', '', '', 'stopped', 'idle', '', 'recovery_required'],
};

describe('transition', () => {
  const states = Object.keys(TABLE) as ExecutionState[];
  it('covers 80 cells', () => {
    expect(states).toHaveLength(8);
    for (const s of states) expect(TABLE[s]).toHaveLength(10);
  });

  for (const state of states) {
    ACTIONS.forEach((action, i) => {
      const expected = TABLE[state][i] as string;
      it(`${state} + ${action} -> ${expected || 'E_STATE'}`, () => {
        if (expected === '' || expected === 'BUSY') {
          let err: unknown;
          try {
            transition(state, action);
          } catch (e) {
            err = e;
          }
          expect(err).toBeInstanceOf(AndoError);
          expect((err as AndoError).code).toBe(expected === 'BUSY' ? 'E_BUSY' : 'E_STATE');
          expect((err as AndoError).details).toEqual({ state, action });
        } else {
          expect(transition(state, action)).toBe(expected);
        }
      });
    });
  }
});
