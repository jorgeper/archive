import path from 'node:path';
import type { PreparedSession } from '../runtime/adapter.js';
import type { AndoHome } from '../home.js';
import type { MemoryStore } from '../memory/store.js';
import type { SessionRepo } from './repo.js';

/** Loads the pinned snapshot, memory overview (empty when memory is off) and resume id for a session. */
export function prepareSession(
  deps: { home: AndoHome; repo: SessionRepo; memory: MemoryStore },
  id: string,
): PreparedSession {
  const session = deps.repo.get(id);
  const snapshot = deps.repo.snapshot(id);
  const memory_overview =
    snapshot.agent.definition.memory.access === 'off' ? '' : deps.memory.overview(session.agent_id);
  return {
    session,
    snapshot,
    session_dir: path.join(deps.home.sessions, id),
    memory_overview,
    resume_id: session.runtime_session_id,
  };
}
