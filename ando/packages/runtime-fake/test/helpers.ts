import type { PreparedSession, RuntimeHandlers, TurnOutcome } from '@ando/core';
import type { SessionRecord, SessionSnapshot } from '@ando/protocol';
import { vi } from 'vitest';

export function makePrepared(sessionId = 'sess1'): PreparedSession {
  return {
    session: { id: sessionId, harness: 'fake' } as SessionRecord,
    snapshot: { schema_version: 1 } as SessionSnapshot,
    session_dir: '/tmp/ando-fake-session',
    memory_overview: '',
    resume_id: null,
  };
}

export function makeHandlers() {
  let resolveDone: (o: TurnOutcome) => void = () => {};
  let done = new Promise<TurnOutcome>((r) => {
    resolveDone = r;
  });
  const handlers = {
    onEvent: vi.fn<RuntimeHandlers['onEvent']>(),
    onInputRequested: vi.fn<RuntimeHandlers['onInputRequested']>(),
    onTurnCompleted: vi.fn<RuntimeHandlers['onTurnCompleted']>((o) => resolveDone(o)),
    onExit: vi.fn<RuntimeHandlers['onExit']>(),
  } satisfies RuntimeHandlers;
  return {
    handlers,
    /** Resolves with the next turn outcome; call `reset()` between turns. */
    completed: () => done,
    reset: () => {
      done = new Promise<TurnOutcome>((r) => {
        resolveDone = r;
      });
    },
  };
}
