import fs from 'node:fs';
import path from 'node:path';
import { AndoError } from '@ando/protocol';
import { FakeRuntime } from '@ando/runtime-fake';
import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agents/registry.js';
import { ConfigSchema } from '../src/config.js';
import { Database } from '../src/db/database.js';
import { EventLog } from '../src/events/log.js';
import type { AndoHome } from '../src/home.js';
import { McpRegistry } from '../src/mcp/registry.js';
import { MemoryStore } from '../src/memory/store.js';
import { RuntimeRegistry } from '../src/runtime/registry.js';
import { SessionRepo } from '../src/sessions/repo.js';
import { SessionService } from '../src/sessions/service.js';
import { SkillRegistry } from '../src/skills/registry.js';
import { withTmpHome } from './helpers/tmp-home.js';

type Ctx = {
  home: AndoHome;
  db: Database;
  agents: AgentRegistry;
  skills: SkillRegistry;
  memory: MemoryStore;
  repo: SessionRepo;
  svc: SessionService;
  workspace: string;
};

const def = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema_version: 1,
  name,
  system_prompt: 'You help.',
  model: { default: 'claude-sonnet-5-5' },
  ...extra,
});

const setup = (fn: (c: Ctx) => void | Promise<void>): Promise<void> =>
  withTmpHome(async (home) => {
    const db = Database.open(home.dbPath);
    try {
      const agents = new AgentRegistry(home, db);
      const skills = new SkillRegistry(home);
      const mcp = new McpRegistry(home);
      const memory = new MemoryStore(home);
      const repo = new SessionRepo(db);
      const runtimes = new RuntimeRegistry();
      runtimes.register(new FakeRuntime());
      const config = ConfigSchema.parse({ schema_version: 1, default_harness: 'fake' });
      const svc = new SessionService({ home, db, repo, agents, skills, mcp, memory, runtimes, config, log: new EventLog(db) });
      const workspace = path.join(home.root, 'ws');
      fs.mkdirSync(workspace);
      const src = path.join(home.root, 'skill-src');
      fs.mkdirSync(src);
      fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: my-skill\ndescription: d\n---\nbody\n');
      skills.add('my-skill', src);
      mcp.add('tools', { schema_version: 1, type: 'stdio', command: 'node', args: [], env: { TOKEN: { from_env: 'MY_TOKEN' } } });
      await fn({ home, db, agents, skills, memory, repo, svc, workspace });
    } finally {
      db.close();
    }
  });

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (err) {
    return err instanceof AndoError ? err.code : 'other';
  }
  return undefined;
};

describe('SessionService', () => {
  it('creates a session with snapshot, skill copy and created event', () =>
    setup(({ home, db, agents, skills, svc, workspace }) => {
      agents.create(def('a1', { skills: ['my-skill'], mcp_servers: ['tools'] }));
      const s = svc.create({ agent: 'a1', task: 'do it', workspace });
      expect(s.execution_state).toBe('created');
      expect(s.task_status).toBe('open');
      expect(s.runtime_session_id).toBeNull();
      expect(s.harness).toBe('fake');
      expect(s.last_event_seq).toBe(1);
      const dir = path.join(home.sessions, s.id);
      const snap = JSON.parse(fs.readFileSync(path.join(dir, 'snapshot.json'), 'utf8'));
      expect(snap.skills).toHaveLength(1);
      expect(fs.existsSync(path.join(dir, snap.skills[0].dir, 'SKILL.md'))).toBe(true);
      expect(snap.skills[0].sha256).toBe(skills.get('my-skill').sha256);
      expect(snap.mcp_servers[0].name).toBe('tools');
      const ev = db.raw.prepare('SELECT seq, type FROM events WHERE session_id = ?').all(s.id);
      expect(ev).toEqual([{ seq: 1, type: 'session.created' }]);
    }));

  it('leaves no trace when the workspace is missing or a file', () =>
    setup(({ home, agents, svc, workspace }) => {
      agents.create(def('a1'));
      expect(codeOf(() => svc.create({ agent: 'a1', task: 't', workspace: path.join(workspace, 'nope') }))).toBe('E_VALIDATION');
      const file = path.join(home.root, 'f.txt');
      fs.writeFileSync(file, 'x');
      expect(codeOf(() => svc.create({ agent: 'a1', task: 't', workspace: file }))).toBe('E_VALIDATION');
      expect(svc.list()).toEqual([]);
      expect(fs.readdirSync(home.sessions)).toEqual([]);
    }));

  it('rejects unknown agents and unregistered harnesses', () =>
    setup(({ agents, svc, workspace }) => {
      expect(codeOf(() => svc.create({ agent: 'ghost', task: 't', workspace }))).toBe('E_NOT_FOUND');
      agents.create(def('a1'));
      expect(codeOf(() => svc.create({ agent: 'a1', task: 't', workspace, harness: 'claude-code' }))).toBe('E_UNSUPPORTED');
    }));

  it('cleans up the session dir when a skill copy fails', () =>
    setup(({ home, agents, svc, workspace }) => {
      agents.create(def('a1', { skills: ['missing-skill'] }));
      expect(codeOf(() => svc.create({ agent: 'a1', task: 't', workspace }))).toBe('E_NOT_FOUND');
      expect(svc.list()).toEqual([]);
      expect(fs.readdirSync(home.sessions)).toEqual([]);
    }));

  it('keeps the snapshot immutable across agent updates', () =>
    setup(({ agents, repo, svc, workspace }) => {
      const a = agents.create(def('a1'));
      const s = svc.create({ agent: 'a1', task: 't', workspace });
      agents.update('a1', { ...a.definition, system_prompt: 'changed' });
      expect(agents.get('a1').version).toBe(2);
      expect(repo.snapshot(s.id).agent.version).toBe(1);
    }));

  it('completes and reopens, refusing to complete a running session', () =>
    setup(({ agents, repo, svc, workspace }) => {
      agents.create(def('a1'));
      const s = svc.create({ agent: 'a1', task: 't', workspace });
      expect(svc.complete(s.id).task_status).toBe('completed');
      expect(svc.reopen(s.id).task_status).toBe('open');
      repo.update(s.id, { execution_state: 'running' });
      expect(codeOf(() => svc.complete(s.id))).toBe('E_STATE');
    }));

  it('deletes only when confirmed and not busy', () =>
    setup(({ home, agents, repo, svc, workspace }) => {
      agents.create(def('a1'));
      const s = svc.create({ agent: 'a1', task: 't', workspace });
      expect(codeOf(() => svc.delete(s.id, { confirmed: false }))).toBe('E_CONFIRMATION_REQUIRED');
      repo.update(s.id, { execution_state: 'waiting_for_input' });
      expect(codeOf(() => svc.delete(s.id, { confirmed: true }))).toBe('E_BUSY');
      repo.update(s.id, { execution_state: 'idle' });
      const r = svc.delete(s.id, { confirmed: true });
      expect(r.deleted).toBe(s.id);
      expect(r.retained).toHaveLength(2);
      expect(fs.existsSync(path.join(home.sessions, s.id))).toBe(false);
      expect(svc.list()).toEqual([]);
      expect(codeOf(() => repo.snapshot(s.id))).toBe('E_NOT_FOUND');
    }));

  it('rejects a relative workspace with E_VALIDATION', () =>
    setup(({ agents, svc }) => {
      agents.create(def('a1'));
      let err: unknown;
      try {
        svc.create({ agent: 'a1', task: 't', workspace: '.' });
      } catch (e) {
        err = e;
      }
      expect((err as AndoError).code).toBe('E_VALIDATION');
      expect((err as AndoError).message).toBe('workspace must be an absolute path');
      expect(svc.list()).toEqual([]);
    }));

  it("uses the agent's workspace.default when no workspace is given", () =>
    setup(({ agents, svc, workspace }) => {
      agents.create(def('a1', { workspace: { default: workspace } }));
      expect(svc.create({ agent: 'a1', task: 't' }).workspace).toBe(workspace);
      agents.create(def('nodefault'));
      let err: unknown;
      try {
        svc.create({ agent: 'nodefault', task: 't' });
      } catch (e) {
        err = e;
      }
      expect((err as AndoError).code).toBe('E_VALIDATION');
      expect((err as AndoError).message).toBe('agent has no default workspace; pass --workspace');
      agents.create(def('reldefault', { workspace: { default: 'ws' } }));
      expect(codeOf(() => svc.create({ agent: 'reldefault', task: 't' }))).toBe('E_VALIDATION');
      expect(svc.list()).toHaveLength(1);
    }));

  it('enforces the shared-workspace rule', () =>
    setup(({ agents, repo, svc, workspace }) => {
      agents.create(def('a1'));
      agents.create(def('planner', { permissions: { mode: 'plan' } }));
      const first = svc.create({ agent: 'a1', task: 't', workspace });
      repo.update(first.id, { execution_state: 'running' });
      try {
        svc.create({ agent: 'a1', task: 't', workspace });
        expect.unreachable();
      } catch (err) {
        expect((err as AndoError).code).toBe('E_CONFLICT');
        expect((err as AndoError).details).toEqual({
          sessions: [{ id: first.id, agent_name: 'a1', execution_state: 'running' }],
        });
      }
      expect(svc.list()).toHaveLength(1);
      expect(svc.create({ agent: 'a1', task: 't', workspace, allow_shared_workspace: true }).id).toBeTruthy();
      expect(svc.create({ agent: 'planner', task: 't', workspace }).permission_mode).toBe('plan');
    }));

  it('prepares with memory overview, empty when memory is off', () =>
    setup(({ home, agents, memory, svc, workspace }) => {
      const a = agents.create(def('a1'));
      agents.create(def('quiet', { memory: { access: 'off' } }));
      memory.write(a.id, 'fact', 'the sky is blue');
      const s = svc.create({ agent: 'a1', task: 't', workspace });
      const prep = svc.prepare(s.id);
      expect(prep.memory_overview).toContain('fact');
      expect(prep.resume_id).toBeNull();
      expect(prep.session_dir).toBe(path.join(home.sessions, s.id));
      const q = svc.create({ agent: 'quiet', task: 't', workspace });
      expect(svc.prepare(q.id).memory_overview).toBe('');
    }));
});
