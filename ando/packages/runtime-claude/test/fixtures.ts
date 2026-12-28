import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PreparedSession } from '@ando/core';
import { type AgentDefinition, AgentDefinitionSchema, type SessionRecord, type SessionSnapshot } from '@ando/protocol';

export type PreparedOverrides = {
  definition?: Partial<Parameters<typeof AgentDefinitionSchema.parse>[0] & Record<string, unknown>>;
  session?: Partial<SessionRecord>;
  snapshot?: Partial<SessionSnapshot>;
  session_dir?: string;
  memory_overview?: string;
  resume_id?: string | null;
};

export const LIBRARIAN_PROMPT = 'You are the librarian. Keep notes tidy.';

export function makeTmpDir(): string {
  return fs.mkdtempSync(`${os.tmpdir()}/ando-rc-`);
}

/** Creates a real session dir holding `skills/<name>/SKILL.md` for each skill name. */
export function makeSessionDir(root: string, skills: string[] = ['note-taking']): string {
  const dir = path.join(root, 'session');
  for (const name of skills) {
    fs.mkdirSync(path.join(dir, 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: test skill\n---\nBody.\n`);
  }
  return dir;
}

export function makePrepared(o: PreparedOverrides = {}): PreparedSession {
  const definition: AgentDefinition = AgentDefinitionSchema.parse({
    schema_version: 1,
    name: 'librarian',
    system_prompt: LIBRARIAN_PROMPT,
    model: { default: 'claude-sonnet-5-5' },
    skills: ['note-taking'],
    permissions: { mode: 'ask' },
    ...o.definition,
  });
  const workspace = '/work/librarian';
  const session: SessionRecord = {
    id: 'ses_0123456789abcdef',
    agent_id: 'ag_0123456789abcdef',
    agent_name: definition.name,
    agent_version: 1,
    harness: 'claude-code',
    task_objective: 'tidy notes',
    task_status: 'open',
    execution_state: 'idle',
    workspace,
    model: definition.model.default,
    effort: definition.model.effort ?? null,
    permission_mode: definition.permissions.mode,
    runtime_session_id: null,
    active_turn_id: null,
    last_event_seq: 0,
    created_at: '2026-11-07T00:00:00.000Z',
    updated_at: '2026-11-07T00:00:00.000Z',
    state_reason: null,
    ...o.session,
  };
  const snapshot: SessionSnapshot = {
    schema_version: 1,
    agent: { id: session.agent_id, version: 1, created_at: session.created_at, updated_at: session.updated_at, definition },
    workspace,
    model: session.model,
    effort: session.effort,
    skills: definition.skills.map((name) => ({ name, dir: `skills/${name}`, sha256: '0'.repeat(64) })),
    mcp_servers: [],
    memory_dir: '/home/ando/memory/librarian',
    created_at: session.created_at,
    ...o.snapshot,
  };
  return {
    session,
    snapshot,
    session_dir: o.session_dir ?? '/home/ando/sessions/ses_0123456789abcdef',
    memory_overview: o.memory_overview ?? '# Memory',
    resume_id: o.resume_id ?? null,
  };
}
