import path from 'node:path';
import {
  AndoError,
  type AndoEvent,
  type AgentRecord,
  type ConfigShowResult,
  type CostSummary,
  type EventType,
  type Harness,
  type InputRequest,
  type McpShowResult,
  type ServerLogResult,
  type ServerStatus,
  type SessionListItem,
  type TurnRecord,
  type InputResponse,
  type McpRecord,
  PROTOCOL_VERSION,
  isId,
  type SessionRecord,
  type SessionRuntimeInfo,
  type TurnAttachment,
  type SessionShowResult,
  type SkillRecord,
} from '@ando/protocol';
import { AgentRegistry } from './agents/registry.js';
import { ChangeFeed } from './changes.js';
import { type AndoConfig, ConfigSchema, loadConfig } from './config.js';
import { ControllerLeases } from './control/leases.js';
import { Database } from './db/database.js';
import { EventLog } from './events/log.js';
import { readYaml, writeYamlAtomic } from './fs/atomic.js';
import { tailLines } from './fs/tail.js';
import type { AndoHome } from './home.js';
import { McpRegistry, requiredEnvNames } from './mcp/registry.js';
import { MemoryStore } from './memory/store.js';
import type { RuntimeAdapter } from './runtime/adapter.js';
import { RuntimeRegistry } from './runtime/registry.js';
import { InputRequests } from './sessions/inputs.js';
import { costSummary } from './sessions/cost.js';
import { skillDrift } from './sessions/drift.js';
import { SessionRepo } from './sessions/repo.js';
import { SessionRunner } from './sessions/runner.js';
import { type CreateSessionParams, SessionService } from './sessions/service.js';
import { SkillRegistry } from './skills/registry.js';

export type CreateAppOptions = {
  runtimes?: RuntimeAdapter[];
  /** Overrides `config.yaml` under the home (tests, embedding). */
  config?: AndoConfig;
  /** Reported by `server.status`. */
  version?: string;
  /** Receives runner background errors (default: written to stderr). */
  onError?: (err: unknown, context: string) => void;
  /** Called by `server.stop` once shutdown has succeeded; the lifecycle layer then closes and exits. */
  onStopRequested?: () => void;
  /** Environment `mcp.show` checks `from_env` names against (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Open socket connections, reported by `server.status` as `clients` (default: 0). */
  clientCount?: () => number;
};

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const named = (v: unknown): Array<Record<string, unknown>> =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && typeof x['name'] === 'string') : [];

/** Reads a `runtime.initialized` event defensively: adapters differ in which fields they fill. */
function runtimeInfo(ev: AndoEvent): SessionRuntimeInfo {
  const p = ev.payload;
  return {
    at: ev.ts,
    model: typeof p['model'] === 'string' ? p['model'] : 'unknown',
    tools: strings(p['tools']),
    skills: strings(p['skills']),
    mcp_servers: named(p['mcp_servers']).map((m) => ({ name: m['name'] as string, status: typeof m['status'] === 'string' ? m['status'] : 'unknown' })),
    plugins: named(p['plugins']).map((m) => ({ name: m['name'] as string })),
    slash_commands: strings(p['slash_commands']),
    inherited_settings: p['inherited_settings'] === true,
  };
}

/** Every IPC method the supervisor router may dispatch to `app[method](params)`. */
export const ANDO_METHODS = [
  'agent.create', 'agent.list', 'agent.show', 'agent.update', 'agent.clone', 'agent.delete',
  'skill.add', 'skill.list', 'skill.show', 'skill.remove',
  'mcp.add', 'mcp.list', 'mcp.show', 'mcp.remove',
  'memory.list', 'memory.read', 'memory.write', 'memory.search',
  'session.create', 'session.list', 'session.show', 'session.send', 'session.events', 'session.interrupt',
  'session.stop', 'session.resume', 'session.complete', 'session.reopen', 'session.delete',
  'events.recent', 'session.turns',
  'input.list', 'input.show', 'input.respond',
  'control.acquire', 'control.release',
  'auth.status', 'server.status', 'server.stop',
  // Phase 3 (desktop app); no CLI command yet.
  'cost.summary', 'config.show', 'config.update', 'server.log',
] as const;
export type AndoMethod = (typeof ANDO_METHODS)[number];

/** Everything one supervisor process needs, wired over a single database. Task 13 adds the IPC façade. */
export class AndoApp {
  readonly home: AndoHome;
  readonly db: Database;
  readonly config: AndoConfig;
  readonly agents: AgentRegistry;
  readonly skills: SkillRegistry;
  readonly mcp: McpRegistry;
  readonly memory: MemoryStore;
  readonly runtimes: RuntimeRegistry;
  readonly repo: SessionRepo;
  readonly events: EventLog;
  readonly sessions: SessionService;
  readonly inputs: InputRequests;
  readonly runner: SessionRunner;
  readonly leases: ControllerLeases;
  readonly changes = new ChangeFeed();
  private readonly env: NodeJS.ProcessEnv;
  private readonly version: string;
  private readonly onStopRequested: (() => void) | undefined;
  private readonly clientCount: (() => number) | undefined;

  constructor(home: AndoHome, opts: CreateAppOptions = {}) {
    this.home = home;
    this.version = opts.version ?? '0.0.0-dev';
    this.env = opts.env ?? process.env;
    this.onStopRequested = opts.onStopRequested;
    this.clientCount = opts.clientCount;
    this.config = opts.config ?? loadConfig(home);
    this.db = Database.open(home.dbPath);
    try {
      this.agents = new AgentRegistry(home, this.db);
      this.skills = new SkillRegistry(home);
      this.mcp = new McpRegistry(home);
      this.memory = new MemoryStore(home);
      this.runtimes = new RuntimeRegistry();
      for (const r of opts.runtimes ?? []) this.runtimes.register(r);
      this.repo = new SessionRepo(this.db);
      this.events = new EventLog(this.db);
      this.sessions = new SessionService({
        home,
        db: this.db,
        repo: this.repo,
        agents: this.agents,
        skills: this.skills,
        mcp: this.mcp,
        memory: this.memory,
        runtimes: this.runtimes,
        config: this.config,
        log: this.events,
      });
      this.inputs = new InputRequests(this.db, this.events);
      this.runner = new SessionRunner({
        config: this.config,
        home,
        repo: this.repo,
        service: this.sessions,
        runtimes: this.runtimes,
        log: this.events,
        inputs: this.inputs,
        db: this.db,
        onError: opts.onError,
      });
      this.leases = new ControllerLeases(this.db, this.events);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  // ---- IPC façade: one params object in, JSON-serializable value out (or AndoError). ----

  'agent.create'(p: { definition: unknown }): AgentRecord {
    const rec = this.agents.create(p.definition);
    this.changes.emit({ kind: 'agent', op: 'created', id: rec.id, name: rec.definition.name });
    return rec;
  }
  'agent.list'(_p: Record<string, never> = {}): AgentRecord[] {
    return this.agents.list();
  }
  'agent.show'(p: { ref: string }): AgentRecord {
    return this.agents.get(p.ref);
  }
  'agent.update'(p: { ref: string; definition: unknown }): AgentRecord {
    const rec = this.agents.update(p.ref, p.definition);
    this.changes.emit({ kind: 'agent', op: 'updated', id: rec.id, name: rec.definition.name });
    return rec;
  }
  'agent.clone'(p: { ref: string; new_name: string }): AgentRecord {
    const rec = this.agents.clone(p.ref, p.new_name);
    this.changes.emit({ kind: 'agent', op: 'created', id: rec.id, name: rec.definition.name });
    return rec;
  }
  'agent.delete'(p: { ref: string; confirmed: boolean }): { id: string; archived_to: string; retained: string[] } {
    if (p.confirmed !== true) throw new AndoError('E_CONFIRMATION_REQUIRED', 'Deleting an agent requires confirmation', { ref: p.ref });
    const agent = this.agents.get(p.ref);
    const busy = this.repo
      .list()
      .filter((s) => s.agent_id === agent.id && (s.execution_state === 'running' || s.execution_state === 'waiting_for_input'));
    if (busy.length > 0) {
      throw new AndoError('E_BUSY', `Agent ${agent.definition.name} has active sessions`, { sessions: busy.map((s) => s.id) });
    }
    const out = { ...this.agents.archive(p.ref), retained: ['sessions', 'memory'] };
    this.changes.emit({ kind: 'agent', op: 'deleted', id: agent.id, name: agent.definition.name });
    return out;
  }

  'skill.add'(p: { name: string; path: string; replace?: boolean }): SkillRecord {
    const existed = this.skills.list().some((x) => x.name === p.name);
    const rec = this.skills.add(p.name, p.path, { replace: p.replace === true });
    this.changes.emit({ kind: 'skill', op: existed ? 'updated' : 'created', id: null, name: p.name });
    return rec;
  }
  'skill.list'(_p: Record<string, never> = {}): SkillRecord[] {
    return this.skills.list();
  }
  'skill.show'(p: { name: string }): SkillRecord {
    return this.skills.get(p.name);
  }
  'skill.remove'(p: { name: string }): { removed: string } {
    this.assertUnreferenced(p.name, (d) => d.skills);
    this.skills.remove(p.name);
    this.changes.emit({ kind: 'skill', op: 'deleted', id: null, name: p.name });
    return { removed: p.name };
  }

  'mcp.add'(p: { name: string; definition: unknown; replace?: boolean }): McpRecord {
    const existed = this.mcp.list().some((x) => x.name === p.name);
    const rec = this.mcp.add(p.name, p.definition, { replace: p.replace === true });
    this.changes.emit({ kind: 'mcp', op: existed ? 'updated' : 'created', id: null, name: p.name });
    return rec;
  }
  'mcp.list'(_p: Record<string, never> = {}): McpRecord[] {
    return this.mcp.list();
  }
  'mcp.show'(p: { name: string }): McpShowResult {
    const rec = this.mcp.get(p.name);
    const env_present: Record<string, boolean> = {};
    for (const n of requiredEnvNames(rec.definition)) env_present[n] = this.env[n] !== undefined;
    return { ...rec, env_present };
  }
  'mcp.remove'(p: { name: string }): { removed: string } {
    this.assertUnreferenced(p.name, (d) => d.mcp_servers);
    this.mcp.remove(p.name);
    this.changes.emit({ kind: 'mcp', op: 'deleted', id: null, name: p.name });
    return { removed: p.name };
  }

  'memory.list'(p: { agent: string }): ReturnType<MemoryStore['list']> {
    return this.memory.list(this.resolveAgentId(p.agent));
  }
  'memory.read'(p: { agent: string; key: string }): ReturnType<MemoryStore['read']> {
    return this.memory.read(this.resolveAgentId(p.agent), p.key);
  }
  'memory.write'(p: { agent: string; key: string; content: string; expected_revision?: number }): ReturnType<MemoryStore['write']> {
    const opts = p.expected_revision === undefined ? {} : { expectedRevision: p.expected_revision };
    return this.memory.write(this.resolveAgentId(p.agent), p.key, p.content, opts);
  }
  'memory.search'(p: { agent: string; query: string; limit?: number }): ReturnType<MemoryStore['search']> {
    return this.memory.search(this.resolveAgentId(p.agent), p.query, p.limit === undefined ? {} : { limit: p.limit });
  }

  'session.create'(p: CreateSessionParams): SessionRecord {
    const rec = this.sessions.create(p);
    this.changes.emit({ kind: 'session', op: 'created', id: rec.id, name: rec.agent_name });
    return rec;
  }
  'session.list'(_p: Record<string, never> = {}): SessionListItem[] {
    return this.sessions.list();
  }
  'session.turns'(p: { id: string }): TurnRecord[] {
    this.repo.get(p.id);
    return this.repo.turns(p.id);
  }
  'session.show'(p: { id: string }): SessionShowResult {
    const session = this.repo.get(p.id);
    const snapshot = this.repo.snapshot(p.id);
    const init = this.events.last(p.id, 'runtime.initialized');
    return {
      session,
      snapshot,
      runtime: init === null ? null : runtimeInfo(init),
      skill_drift: skillDrift(path.join(this.home.sessions, p.id), snapshot),
      pending_inputs: this.inputs.list({ session_id: p.id, status: 'pending' }),
      controller: this.leases.holder(p.id),
    };
  }
  async 'session.send'(p: {
    id: string;
    text: string;
    attachments?: TurnAttachment[];
    client: string;
    lease_id?: string;
  }): Promise<{ turn_id: string }> {
    this.assertMayControl(p.id, p.lease_id, p.client);
    return this.runner.send(p.id, p.text, p.attachments ?? []);
  }
  'session.events'(p: { id: string; after?: number; limit?: number }): AndoEvent[] {
    this.repo.get(p.id);
    const opts: { after?: number; limit?: number } = {};
    if (p.after !== undefined) opts.after = p.after;
    if (p.limit !== undefined) opts.limit = p.limit;
    return this.events.list(p.id, opts);
  }
  async 'session.interrupt'(p: { id: string }): Promise<Record<string, never>> {
    await this.runner.interrupt(p.id);
    return {};
  }
  async 'session.stop'(p: { id: string }): Promise<Record<string, never>> {
    await this.runner.stop(p.id);
    return {};
  }
  async 'session.resume'(p: { id: string }): Promise<SessionRecord> {
    return this.runner.resume(p.id);
  }
  'session.complete'(p: { id: string }): SessionRecord {
    return this.sessions.complete(p.id);
  }
  'session.reopen'(p: { id: string }): SessionRecord {
    return this.sessions.reopen(p.id);
  }
  async 'session.delete'(p: { id: string; confirmed: boolean }): Promise<{ deleted: string; retained: string[] }> {
    if (p.confirmed !== true) {
      throw new AndoError('E_CONFIRMATION_REQUIRED', `Deleting session ${p.id} requires confirmation`, { session_id: p.id });
    }
    const session = this.repo.get(p.id);
    const state = session.execution_state;
    if (this.runner.hasHandle(p.id) && (state === 'idle' || state === 'interrupted' || state === 'failed')) {
      await this.runner.stop(p.id);
    }
    const out = this.sessions.delete(p.id, { confirmed: p.confirmed });
    this.changes.emit({ kind: 'session', op: 'deleted', id: p.id, name: session.agent_name });
    return out;
  }

  'events.recent'(p: { limit?: number; types?: EventType[] }): AndoEvent[] {
    const opts: { limit?: number; types?: EventType[] } = {};
    if (p.limit !== undefined) opts.limit = p.limit;
    if (p.types !== undefined) opts.types = p.types;
    return this.events.recent(opts);
  }

  'input.list'(p: { session?: string; status?: InputRequest['status'] }): InputRequest[] {
    const filter: { session_id?: string; status?: InputRequest['status'] } = {};
    if (p.session !== undefined) filter.session_id = p.session;
    if (p.status !== undefined) filter.status = p.status;
    return this.inputs.list(filter);
  }
  'input.show'(p: { id: string }): InputRequest {
    return this.inputs.get(p.id);
  }
  async 'input.respond'(p: { id: string; response: InputResponse; client: string; lease_id?: string }): Promise<InputRequest> {
    this.assertMayControl(this.inputs.get(p.id).session_id, p.lease_id, p.client);
    return this.runner.respondInput(p.id, p.response, p.client);
  }

  'control.acquire'(p: { session: string; client: string }): { lease_id: string } {
    return this.leases.acquire(p.session, p.client);
  }
  'control.release'(p: { lease_id: string }): Record<string, never> {
    this.leases.release(p.lease_id);
    return {};
  }

  async 'auth.status'(p: { harness: Harness }): ReturnType<RuntimeAdapter['authStatus']> {
    return this.runtimes.get(p.harness).authStatus();
  }
  'server.status'(_p: Record<string, never> = {}): ServerStatus {
    return {
      pid: process.pid,
      version: this.version,
      protocol: PROTOCOL_VERSION,
      home: this.home.root,
      live_sessions: this.runner.liveCount(),
      uptime_s: Math.round(process.uptime()),
      config: {
        max_concurrent_sessions: this.config.max_concurrent_sessions,
        default_harness: this.config.default_harness,
      },
      harnesses: this.runtimes.names(),
      clients: this.clientCount?.() ?? 0,
    };
  }

  'cost.summary'(p: { agent?: string; utc_offset_minutes?: number }): CostSummary {
    const agentId = p.agent === undefined ? null : this.agents.get(p.agent).id;
    return costSummary(this.db, { agentId, utcOffsetMinutes: p.utc_offset_minutes ?? 0 });
  }

  /** Re-reads `config.yaml` on every call; the running supervisor keeps the config it started with. */
  'config.show'(_p: Record<string, never> = {}): ConfigShowResult {
    const config = readYaml(this.home.configPath, ConfigSchema);
    const effective = this.config;
    const keys = Object.keys(ConfigSchema.shape) as Array<keyof AndoConfig>;
    return { path: this.home.configPath, config, effective, restart_required: keys.some((k) => config[k] !== effective[k]) };
  }

  /** Validates strictly and replaces `config.yaml`; takes effect at the next supervisor start. */
  'config.update'(p: { config: unknown }): ConfigShowResult {
    const parsed = ConfigSchema.safeParse(p.config);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const where = first === undefined ? 'invalid' : `${first.path.join('.') || '<root>'}: ${first.message}`;
      throw new AndoError('E_VALIDATION', `Invalid config (${where})`, { issues: parsed.error.issues });
    }
    writeYamlAtomic(this.home.configPath, parsed.data);
    return this['config.show']({});
  }

  'server.log'(p: { lines?: number }): ServerLogResult {
    const file = path.join(this.home.logs, 'supervisor.log');
    return { path: file, lines: tailLines(file, Math.min(Math.max(p.lines ?? 200, 1), 2000)) };
  }

  /** E_BUSY with live workers unless forced; on success the lifecycle hook closes the server after this response. */
  async 'server.stop'(p: { force?: boolean }): Promise<{ stopping: true }> {
    await this.shutdown({ force: p.force === true });
    this.onStopRequested?.();
    return { stopping: true };
  }

  /** Called by the supervisor when a client socket closes. */
  onClientDisconnect(client: string): void {
    this.leases.releaseAllForClient(client);
  }

  /** Ids pass through so memory of an archived agent stays reachable; names resolve via the registry. */
  private resolveAgentId(ref: string): string {
    return isId(ref, 'ag') ? ref : this.agents.get(ref).id;
  }

  private assertMayControl(sessionId: string, leaseId: string | undefined, client?: string): void {
    const holder = this.leases.holder(sessionId);
    if (holder !== null && holder.lease_id !== leaseId && holder.client !== client) {
      throw new AndoError('E_CONTROLLER_HELD', `Session ${sessionId} is controlled by ${holder.client}`, {
        client: holder.client,
        acquired_at: holder.acquired_at,
      });
    }
  }

  private assertUnreferenced(name: string, pick: (d: AgentRecord['definition']) => string[]): void {
    const agents = this.agents.list().filter((a) => pick(a.definition).includes(name)).map((a) => a.definition.name);
    if (agents.length > 0) throw new AndoError('E_REFERENCED', `${name} is used by ${agents.join(', ')}`, { agents });
  }

  /** Delegates to the runner: E_BUSY with live workers unless forced. */
  shutdown(opts: { force: boolean }): Promise<void> {
    return this.runner.shutdown(opts);
  }

  /** Closes the database only; call `shutdown` first. */
  close(): void {
    this.db.close();
  }
}

export function createApp(home: AndoHome, opts?: CreateAppOptions): AndoApp {
  return new AndoApp(home, opts);
}
