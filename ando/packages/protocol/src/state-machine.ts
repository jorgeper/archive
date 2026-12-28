import type { ExecutionState } from './domain.js';

export type SessionAction =
  | 'send'
  | 'turn_success'
  | 'turn_error'
  | 'input_requested'
  | 'input_resolved'
  | 'interrupt'
  | 'stop'
  | 'resume'
  | 'worker_exit'
  | 'supervisor_restart';

/** Legal transitions. `send` on running/waiting_for_input is absent: core's `transition` throws E_BUSY for it. */
export const TRANSITIONS: Record<ExecutionState, Partial<Record<SessionAction, ExecutionState>>> = {
  created: { send: 'running', resume: 'idle', supervisor_restart: 'created' },
  idle: { send: 'running', stop: 'stopped', worker_exit: 'stopped', supervisor_restart: 'stopped' },
  running: {
    turn_success: 'idle',
    turn_error: 'failed',
    input_requested: 'waiting_for_input',
    interrupt: 'interrupted',
    stop: 'stopped',
    worker_exit: 'failed',
    supervisor_restart: 'recovery_required',
  },
  waiting_for_input: {
    turn_error: 'failed',
    input_resolved: 'running',
    interrupt: 'interrupted',
    stop: 'stopped',
    worker_exit: 'recovery_required',
    supervisor_restart: 'recovery_required',
  },
  interrupted: { send: 'running', stop: 'stopped', resume: 'idle', worker_exit: 'stopped', supervisor_restart: 'stopped' },
  failed: { send: 'running', stop: 'stopped', resume: 'idle', supervisor_restart: 'failed' },
  stopped: { send: 'running', resume: 'idle', supervisor_restart: 'stopped' },
  recovery_required: { send: 'running', stop: 'stopped', resume: 'idle', supervisor_restart: 'recovery_required' },
};
