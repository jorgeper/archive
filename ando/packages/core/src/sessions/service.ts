import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { AndoError, type Harness, type SessionListItem, type SessionRecord, type SessionSnapshot, newId } from '@ando/protocol';
import type { AgentRegistry } from '../agents/registry.js';
import type { AndoConfig } from '../config.js';
import type { Database } from '../db/database.js';
import type { EventLog } from '../events/log.js';
import { lockTree, removeTree, writeFileAtomic } from '../fs/atomic.js';
import type { AndoHome } from '../home.js';
import type { McpRegistry } from '../mcp/registry.js';
import type { MemoryStore } from '../memory/store.js';
import type { PreparedSession } from '../runtime/adapter.js';
import type { RuntimeRegistry } from '../runtime/registry.js';
import type { SkillRegistry } from '../skills/registry.js';
import { nowIso } from '../time.js';
import { prepareSession } from './prepare.js';
import type { SessionRepo } from './repo.js';

export type CreateSessionParams = {
  agent: string;
  task: string;
  /** Absolute path; defaults to the agent's `workspace.default`. */
  workspace?: string;
  harness?: Harness;
  model?: string;
  effort?: string;
  allow_shared_workspace?: boolean;
};

export type SessionServiceDeps = {
  home: AndoHome;
  db: Database;
  repo: SessionRepo;
  agents: AgentRegistry;
  skills: SkillRegistry;
  mcp: McpRegistry;
  memory: MemoryStore;
  runtimes: RuntimeRegistry;
  config: AndoConfig;
  log: EventLog;
};

const BUSY_STATES: ReadonlySet<string> = new Set(['running', 'waiting_for_input']);

export class SessionService {
  constructor(private readonly deps: SessionServiceDeps) {}

  create(p: CreateSessionParams): SessionRecord {
    const { home, repo, agents, skills, mcp, runtimes, config } = this.deps;

    // Validate everything before touching disk or the database.
    const agent = agents.get(p.agent);
    const requested = p.workspace ?? agent.definition.workspace.default;
    if (requested === undefined) {
      throw new AndoError('E_VALIDATION', 'agent has no default workspace; pass --workspace', { agent: agent.definition.name });
    }
    // Resolving a relative path here would use the supervisor's cwd (ANDO_HOME); clients resolve against theirs.
    if (!path.isAbsolute(requested)) {
      throw new AndoError(
        'E_VALIDATION',
        p.workspace === undefined ? "the agent's default workspace must be an absolute path" : 'workspace must be an absolute path',
        { workspace: requested },
      );
    }
    const workspace = path.resolve(requested);
    let isDir = false;
    try {
      isDir = statSync(workspace).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      throw new AndoError('E_VALIDATION', `Workspace is not an existing directory: ${workspace}`, { workspace });
    }
    const harness = p.harness ?? config.default_harness;
    runtimes.get(harness); // throws E_UNSUPPORTED { harness }
    const permissionMode = agent.definition.permissions.mode;
    const writers = repo.activeWritersOn(workspace);
    if (
      writers.length > 0 &&
      permissionMode !== 'plan' &&
      !(p.allow_shared_workspace === true || agent.definition.workspace.allow_shared)
    ) {
      throw new AndoError(
        'E_CONFLICT',
        `Workspace ${workspace} already has active writing sessions; pass --allow-shared-workspace to proceed anyway`,
        { sessions: writers.map((w) => ({ id: w.id, agent_name: w.agent_name, execution_state: w.execution_state })) },
      );
    }
    const mcpServers = agent.definition.mcp_servers.map((name) => ({ name, definition: mcp.get(name).definition }));

    const id = newId('ses');
    const model = p.model ?? agent.definition.model.default;
    const effort = p.effort ?? agent.definition.model.effort ?? null;
    const now = nowIso();
    const sessionDir = path.join(home.sessions, id);

    try {
      mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
      const skillEntries = agent.definition.skills.map((name) => {
        const rel = path.join('skills', name);
        const dest = path.join(sessionDir, rel);
        const { sha256 } = skills.copyTo(name, dest);
        // Skills are code and instructions, not state: a skill that writes next to itself fails loudly.
        lockTree(dest);
        return { name, dir: rel, sha256 };
      });
      const snapshot: SessionSnapshot = {
        schema_version: 1,
        agent,
        workspace,
        model,
        effort,
        skills: skillEntries,
        mcp_servers: mcpServers,
        memory_dir: path.join(home.memory, agent.id),
        created_at: now,
      };
      writeFileAtomic(path.join(sessionDir, 'snapshot.json'), `${JSON.stringify(snapshot, null, 2)}\n`);
      const record: SessionRecord = {
        id,
        agent_id: agent.id,
        agent_name: agent.definition.name,
        agent_version: agent.version,
        harness,
        task_objective: p.task,
        task_status: 'open',
        execution_state: 'created',
        workspace,
        model,
        effort,
        permission_mode: permissionMode,
        runtime_session_id: null,
        active_turn_id: null,
        last_event_seq: 0,
        created_at: now,
        updated_at: now,
        state_reason: null,
      };
      this.deps.db.transaction(() => {
        repo.insertSession(record);
        if (p.allow_shared_workspace === true) repo.setAllowSharedWorkspace(id, true);
        repo.insertSnapshot(id, snapshot);
        this.deps.log.append(id, {
          type: 'session.created',
          turn_id: null,
          payload: { agent_name: record.agent_name, agent_version: record.agent_version, workspace, model, harness },
        });
      });
    } catch (err) {
      removeTree(sessionDir);
      throw err;
    }
    return repo.get(id);
  }

  list(): SessionListItem[] {
    return this.deps.repo.listItems();
  }

  get(id: string): SessionRecord {
    return this.deps.repo.get(id);
  }

  complete(id: string): SessionRecord {
    const s = this.deps.repo.get(id);
    if (BUSY_STATES.has(s.execution_state)) {
      throw new AndoError('E_STATE', `Cannot complete a session that is ${s.execution_state}`, { state: s.execution_state });
    }
    return this.setTaskStatus(id, 'completed');
  }

  reopen(id: string): SessionRecord {
    return this.setTaskStatus(id, 'open');
  }

  delete(id: string, opts: { confirmed: boolean }): { deleted: string; retained: string[] } {
    if (!opts.confirmed) {
      throw new AndoError('E_CONFIRMATION_REQUIRED', `Deleting session ${id} requires confirmation`, { session_id: id });
    }
    const s = this.deps.repo.get(id);
    if (BUSY_STATES.has(s.execution_state)) {
      throw new AndoError('E_BUSY', `Cannot delete a session that is ${s.execution_state}`, { state: s.execution_state });
    }
    this.deps.db.transaction(() => this.deps.repo.delete(id));
    removeTree(path.join(this.deps.home.sessions, id));
    return { deleted: id, retained: ['workspace files', 'provider transcript (~/.claude/projects)'] };
  }

  prepare(id: string): PreparedSession {
    return prepareSession(this.deps, id);
  }

  private setTaskStatus(id: string, task_status: 'open' | 'completed'): SessionRecord {
    return this.deps.db.transaction(() => {
      this.deps.repo.update(id, { task_status });
      this.deps.log.append(id, {
        type: task_status === 'completed' ? 'session.completed' : 'session.reopened',
        turn_id: null,
        payload: { task_status },
      });
      return this.deps.repo.get(id); // re-read: the append advanced last_event_seq
    });
  }
}
