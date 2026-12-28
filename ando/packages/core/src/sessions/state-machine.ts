import { AndoError, type ExecutionState, type SessionAction, TRANSITIONS } from '@ando/protocol';

export { TRANSITIONS, type SessionAction } from '@ando/protocol';

export function transition(state: ExecutionState, action: SessionAction): ExecutionState {
  if (action === 'send' && (state === 'running' || state === 'waiting_for_input')) {
    throw new AndoError('E_BUSY', `Session is busy (${state}); cannot send`, { state, action });
  }
  const next = TRANSITIONS[state][action];
  if (next === undefined) {
    throw new AndoError('E_STATE', `Action "${action}" is not allowed in state "${state}"`, { state, action });
  }
  return next;
}
