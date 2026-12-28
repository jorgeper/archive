export const MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  agent_version INTEGER NOT NULL,
  harness TEXT NOT NULL,
  task_objective TEXT NOT NULL,
  task_status TEXT NOT NULL,
  execution_state TEXT NOT NULL,
  workspace TEXT NOT NULL,
  model TEXT NOT NULL,
  effort TEXT,
  permission_mode TEXT NOT NULL,
  runtime_session_id TEXT,
  active_turn_id TEXT,
  last_event_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  state_reason TEXT
);

CREATE TABLE session_snapshots (
  session_id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  usage TEXT,
  cost_usd REAL,
  error TEXT,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE events (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL UNIQUE,
  turn_id TEXT,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  provider TEXT,
  PRIMARY KEY (session_id, seq),
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE input_requests (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  native_ref TEXT NOT NULL,
  status TEXT NOT NULL,
  prompt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  response TEXT,
  resolved_by TEXT,
  invalidated_reason TEXT,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);
CREATE INDEX idx_input_requests_session_status ON input_requests (session_id, status);

CREATE TABLE controller_leases (
  session_id TEXT PRIMARY KEY,
  lease_id TEXT NOT NULL UNIQUE,
  client TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE TABLE idempotency (
  key TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE agent_index (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    // The explicit --allow-shared-workspace choice, re-checked on every send.
    version: 2,
    sql: `ALTER TABLE sessions ADD COLUMN allow_shared_workspace INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // listItems() and per-session turn lookups scan turns by session; without this they scan the whole table.
    version: 3,
    sql: `CREATE INDEX idx_turns_session ON turns (session_id, started_at);`,
  },
  {
    // The images sent with a turn (AttachmentRecord[] as JSON); the files live under the session directory.
    version: 4,
    sql: `ALTER TABLE turns ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';`,
  },
];
