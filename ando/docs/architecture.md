# Ando architecture (Phase 1)

This document describes the code as it is. A `§` here or in a code comment points at a design document that is not
in this archive.

Contents: [domain](#domain-diagram) · [architecture](#architecture-diagram) · [packages](#packages-and-dependency-graph) ·
[home layout](#home-layout) · [session states](#session-execution-states) · [events](#events) ·
[IPC](#ipc-supervisor-socket-protocol) · [supervisor lifecycle](#supervisor-lifecycle-lock-pid-ready) ·
[worker protocol](#claude-worker-protocol) · [configuration precedence](#configuration-precedence) ·
[runtime behaviour](#runtime-behaviour-details)

## Domain diagram

Task is represented by fields on Session, not a separate entity. Skills and MCP server
definitions are reusable references. Memory is mutable across sessions; configuration is snapshotted.

```mermaid
classDiagram
direction TB
class Agent {
  id
  name
  systemPrompt
  defaultModel
}
class Session {
  id
  taskObjective
  taskStatus
  executionState
  agentSnapshot
  runtimeSessionId
}
class Memory {
  agentId
  persistentKnowledge
}
class Skill {
  name
  instructions
  supportingFiles
}
class MCPServer {
  name
  connectionDefinition
}
Agent "1" --> "0..*" Session : has
Agent "1" --> "1" Memory : owns private memory
Agent "0..*" --> "0..*" Skill : uses
Agent "0..*" --> "0..*" MCPServer : uses
Session --> Memory : accesses agent memory
```

## Architecture diagram

```mermaid
flowchart TB
  CLI["Ando CLI"] --> Supervisor
  Future["Future TUI / GUI / orchestrator agent"] -.-> Supervisor
  subgraph Process["Local supervisor"]
    Supervisor["Supervisor process"]
    Core["Core application library"]
    Adapter["Runtime adapter interface"]
    Supervisor --> Core
    Core --> Adapter
  end
  subgraph Home["~/.ando/ or ANDO_HOME"]
    DB[("SQLite: sessions, snapshots, events, input requests")]
    Files["Files: agents, skills, MCP definitions, memory, artifacts"]
  end
  Core --> DB
  Core --> Files
  Adapter <-->|"Structured commands and events"| Claude["Claude Agent SDK workers"]
  Claude --> Runtime["Claude Code runtime"]
  Adapter -.-> Later["Later: Codex / Copilot"]
```

The supervisor is ordinary deterministic code (no model calls of its own); it owns the SQLite database, the IPC
socket and every runtime worker.

### Clients

The CLI and the terminal UI (`ando ui`, Phase 2) are both clients of the supervisor over the Unix socket; neither
touches the database or a worker, and the diagram's "Future TUI / GUI" box is now the TUI. The CLI connects per
command. The TUI keeps one connection open and uses `observe.subscribe_all` (every session's events plus `change`
push frames for agents, skills, MCP servers and sessions) for the ticker, counts and list reloads (debounced),
and the per-session `observe.subscribe` stream for the selected session's log. `events.recent` seeds the ticker and
`ando events` is the same stream without a UI. Everything the TUI shows comes from supervisor responses and events;
the `:` line runs the real CLI program in-process over the TUI's own connection.

Inside the TUI (Phase 2b) one action registry (`packages/cli/src/ui/tui/actions/`, one file per group) is the single
source of truth for what the user can do: each `Action` has an id, label, group, `applies`/`enabled` predicates, an
optional accelerator, bar rank, danger flag and `FormSpec`, and a `run` that calls `TuiModel` (and so a supervisor
method the CLI also exposes). The action menu, the action bar, the Ctrl-K palette, the accelerators and the
Disconnected card's buttons all read it; forms are declarative `FormSpec`s rendered by one `Form` component; and
`actions/parity.ts` maps every CLI command to an action, a view, the `:` runner or a refusal, which a test checks
against `buildProgram()`.

The mouse is SGR reporting (`\x1b[?1002h\x1b[?1006h`, button-event tracking with SGR
coordinates) turned on while the ui runs on a TTY (`ANDO_NO_MOUSE=1` off), turned off around `$EDITOR` and on every exit
path; `useMouse` parses the raw stdin bytes Ink drops before `useInput`, and a `ClickRegistry` hit-tests each event
against the measured boxes of the `Clickable` regions in the layer that owns the keyboard (the screen, an open popup,
an open form; toasts above all), innermost box first.

The theme is quiet and comes from one palette: every colour `ando ui` (and the CLI's own painters) emits is a Gruvbox-dark
hex token (`GRUVBOX` in `packages/cli/src/ui/theme.ts`; `ACCENT`, `SURFACE`, `SELECTION`, `BORDER`, `TEXT` and the
`TOKENS` map in `packages/cli/src/ui/tui/theme.ts`), never a named terminal colour, so the look does not depend on the
terminal's scheme. Grey by default, colour only for meaning (blue accent for focus and the active tab, green running,
yellow needs you, red failed or destructive), the brand gradient only on the `ando` wordmark and the session view's progress
ribbon, motion only on that ribbon, the spinner and the Disconnected card's pulse, and under `NO_COLOR` Ando's own output has
no ANSI codes (`›`, `[label]` and a trailing `!` on destructive items instead); the one exception is `ink-text-input`,
which still emits its cursor and placeholder codes.

The TUI never takes a controller lease to look. It acquires one on demand, for the selected session, on the first send
or response, and releases it when the selection moves, when it leaves the Sessions and Inbox tabs, on quit and on
disconnect (leases die with the connection); at most one is held at a time. Another client's lease makes the session
view read-only. Recovery is reconnect-based: after a lost connection the TUI reconnects and resubscribes on its own
when `probeSocket` finds a supervisor running; when none is, it shows the Disconnected card and starts one only when
asked: `[ Start supervisor ]` always, `[ Reconnect ]` only when autostart is on (never under `--no-autostart`). The
supervisor's wire protocol stayed at version 1: the additions are new methods, new result fields and one new push
frame.

The desktop app (`packages/desktop`, Phase 3) is the third client, and the TUI is parked. Its Rust side is a pipe:
it owns the socket (a Unix socket, a named pipe on Windows) and exposes `connect` / `send` / `close` with
`ando://lines` and `ando://closed` events, plus the OS glue (folder and file dialogs, notifications, the dock badge
and tray, the app menu, the editor hand-off, and `ando server start` run through the user's login shell). All of the
protocol stays in TypeScript: `@ando/client`'s `ProtocolClient` (hello, request ids, subscriptions, errors; the
CLI's `Client` uses the same class over a Node socket) runs in the webview over a Tauri `Transport`. `DesktopModel`
(`src/model/model.ts`) is the TUI model's shape as a store read with `useSyncExternalStore`: it loads every list,
seeds the feed from `events.recent`, follows `observe.subscribe_all` (debounced reloads on `change` frames) and the
selected session's `observe.subscribe`, and turns it all into one `DesktopSnapshot` the tabs render; every OS call
goes through a `Native` interface, so the model is tested in Node against a real in-process supervisor and the whole
app in jsdom (`test/e2e-smoke.test.tsx`). As in the TUI, one action registry (`src/actions/`) drives the row menus,
the ⌘K palette, the keys, the bottom strip and the title-row buttons, and `actions/parity.ts` maps every CLI command
to an action, a view or a refusal (`test/parity.test.ts` checks it against `buildProgram()`). The agent's text in the session log is Markdown: `components/Markdown.tsx` tokenises it with `marked` (GFM) and renders the tokens as React elements, so tables, lists, headings, code and emphasis come out as elements while no HTML string is ever injected (HTML in the text shows as text and links are not navigable); the strict CSP needs no exception; the `Markdown style` app setting (`settings.ts`, a `useSyncExternalStore` store over localStorage) picks the terminal or the document look. The composer's `/` menu (`tabs/sessions/slash.ts`) offers its own three commands and then the runtime's, which `runtime.initialized` carries from the SDK init's `slash_commands` into `SessionRuntimeInfo.slash_commands`; any other `/command` is sent to the agent as message text and the runtime's `local_command_output` comes back as a completed message. Leases are taken on
demand, as the TUI does: on the first send or answer on the Sessions tab, kept while that session stays selected,
borrowed for one answer from the Overview or the Inbox, and released when the selection moves or the app leaves the
Sessions and Inbox tabs. Recovery is the TUI's too: reconnect with backoff only while a supervisor is running, else
the Disconnected view; the app starts a supervisor at launch when none runs, and after that only when asked. The app needed four additive methods, `cost.summary`,
`config.show`, `config.update` and `server.log` (below); against a supervisor without them each feature is disabled
on its own with an `E_PROTOCOL_VERSION` reason and a Restart button.

## Packages and dependency graph

| Package | Role |
| --- | --- |
| `@ando/protocol` | Shared contracts with runtime validation (zod): ids, `ErrorCodes`/`AndoError`, agent/MCP schemas, execution states and the `TRANSITIONS` table, `ConfigSchema`, `AndoEvent`, input requests/responses, IPC frame types and result types, `PROTOCOL_VERSION = 1`. No I/O and no `node:` imports (browser-safe). |
| `@ando/core` | The application: `AndoHome` (directory layout), SQLite (`better-sqlite3`, migrations), agent/skill/MCP registries, memory store, session service and runner (state machine, turns, inputs, delta coalescing, recovery), controller leases, event log, `RuntimeAdapter` interface. `AndoApp` exposes every operation as `app['method'](params)`. No terminal or Claude SDK imports. |
| `@ando/runtime-fake` | Scripted `RuntimeAdapter` (`fake: delta … \| permission … \| wait_ms …`) used by tests; registered in a real supervisor only when `ANDO_ENABLE_FAKE_RUNTIME=1`. |
| `@ando/runtime-claude` | `ClaudeRuntime` adapter: forks one worker process per live session that drives `@anthropic-ai/claude-agent-sdk` `query()`; SDK option mapping, per-session plugin, message normalization, auth probe, redaction. |
| `@ando/supervisor` | The supervisor process: lock/pid/ready lifecycle, Unix-socket NDJSON server, request router with param schemas and idempotency, event subscriptions with backpressure. Registers `ClaudeRuntime` (plus the fake one behind the env flag). |
| `@ando/client` | Browser-safe NDJSON protocol client over a `Transport`; the CLI's `Client` adds the Node socket and autostart; the desktop app adds a Tauri transport. |
| `@ando/desktop` | The desktop app (Tauri 2): React/TypeScript in the webview (`DesktopModel`, the action registry, the tabs, ten themes) and a thin Rust crate in `src-tauri` (socket pipe, OS glue). Talks to the supervisor only through `@ando/client`. |
| `@ando/cli` | The `ando` command (commander, Ink, clack, chalk, boxen): autostart, socket client, human/JSON output, the Ink attach and follow views. Presentation only. |

Workspace dependencies, from each `packages/*/package.json` (dashed edges are `devDependencies`, used by tests only):

```mermaid
flowchart LR
  cli["@ando/cli"] --> supervisor["@ando/supervisor"]
  cli --> core["@ando/core"]
  cli --> client["@ando/client"]
  cli --> protocol["@ando/protocol"]
  client --> protocol
  desktop["@ando/desktop"] --> client
  desktop --> protocol
  supervisor --> core
  supervisor --> protocol
  supervisor --> claude["@ando/runtime-claude"]
  supervisor --> fake["@ando/runtime-fake"]
  claude --> core
  claude --> protocol
  claude --> sdk["@anthropic-ai/claude-agent-sdk 0.3.319"]
  fake --> core
  fake --> protocol
  core --> protocol
  core -.->|tests| fake
  cli -.->|tests| fake
  desktop -.->|tests| supervisor
  desktop -.->|tests| core
  desktop -.->|tests| fake
  desktop -.->|tests| cli
```

The CLI imports `@ando/supervisor` only for shared helpers (the NDJSON `FrameParser`, pid/lock readers) and
to locate the `ando-supervisor` bin it spawns; it never runs supervisor code in its own process. `@ando/core` depends
only on `@ando/protocol`, `better-sqlite3`, `yaml` and `zod`.

## Home layout

`ANDO_HOME` (default `~/.ando`; `--home` overrides it per command). Created by `ando init` (idempotent) and by the
supervisor at start; every directory is created with mode `0700`.

| Path | Contents |
| --- | --- |
| `config.yaml` | `schema_version: 1`, `max_concurrent_sessions` (default 3), `worker_idle_timeout_seconds` (default 900; 0 disables), `default_harness` (default `claude-code`). Read once at supervisor start; `config.update` rewrites it for the next start. |
| `agents/<agent-id>/agent.yaml`, `meta.yaml` | Canonical agent definition and its id/version/timestamps. Disk is canonical; the `agent_index` table is a name→id cache rebuilt from disk at start. |
| `archive/agents/<agent-id>/` | Where `agent delete` moves a definition. |
| `skills/<name>/` | Imported copy of a skill directory (`SKILL.md` plus files; `node_modules` and `.git` skipped, 5 MB per file). |
| `mcp/<name>.yaml` | Canonical MCP server definition (env var names only). |
| `memory/<agent-id>/` | `manifest.json` (key → revision, sha256, bytes, timestamps, source session) and `<key>.md` notes. |
| `sessions/<session-id>/` | `snapshot.json`, `skills/<name>/` (skill copies pinned at creation, read-only: files `0444`, directories `0555`; `removeTree` unlocks them on delete), `plugin/` (generated per-session Claude plugin, created at first worker start), `runtime.stderr.log` (redacted Claude child stderr, only if it wrote any). |
| `ando.db` | SQLite (WAL): sessions, snapshots, turns, events, input requests, controller leases, idempotency results, agent index. |
| `logs/supervisor.log` | JSON lines `{ts, level, msg, data?}`; also receives the detached supervisor's stdout/stderr. |
| `run/` | `supervisor.lock`, `supervisor.pid`, `ready`, `supervisor.sock`. |

Socket path: `run/supervisor.sock` when that path is at most 90 characters; otherwise
`$TMPDIR/ando-<uid>/<first 8 hex of sha256(home)>.sock`. That fallback directory must be a directory owned by the
current user (else `E_VALIDATION`); its mode is tightened to `0700`. The socket itself is `chmod 0600`.

SQLite is opened with `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`. Migrations are an ordered
in-repo list (`packages/core/src/db/migrations.ts`, currently two; version 2 adds `sessions.allow_shared_workspace`)
applied in a transaction each, tracked with `PRAGMA user_version`. A database whose `user_version` is newer than the
code's latest migration is refused (`E_VALIDATION`, "database schema N is newer than this version of Ando"), so an
older build never writes to a file a newer one migrated. Only the supervisor writes the database; workers report
through it.

## Session execution states

Task status (`open`/`completed`, changed only by `session complete`/`reopen`) is separate from execution state.
Every execution-state change after creation goes through `transition(state, action)` in
`packages/core/src/sessions/state-machine.ts`, applied in a database transaction together with its event. The table
below is `TRANSITIONS` from that file: a cell is the next state, `·` is `E_STATE` (action not allowed), and `E_BUSY`
is the busy response to a send while a turn is active.

| state | `send` | `turn_success` | `turn_error` | `input_requested` | `input_resolved` | `interrupt` | `stop` | `resume` | `worker_exit` | `supervisor_restart` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `created` | running | · | · | · | · | · | · | idle | · | created |
| `idle` | running | · | · | · | · | · | stopped | · | stopped | stopped |
| `running` | E_BUSY | idle | failed | waiting_for_input | · | interrupted | stopped | · | failed | recovery_required |
| `waiting_for_input` | E_BUSY | · | failed | · | running | interrupted | stopped | · | recovery_required | recovery_required |
| `interrupted` | running | · | · | · | · | · | stopped | idle | stopped | stopped |
| `failed` | running | · | · | · | · | · | stopped | idle | · | failed |
| `stopped` | running | · | · | · | · | · | · | idle | · | stopped |
| `recovery_required` | running | · | · | · | · | · | stopped | idle | · | recovery_required |

Who applies which action:

- `send`: `session send` (and attach). A session with no live worker starts one first (lazy resume of the SDK session
  when it has a `runtime_session_id`). `E_BUSY` also covers a worker that is still starting or stopping and a turn
  that is still finishing. A turn may carry image attachments (`RuntimeTurn.attachments`, base64 plus the saved
  file's path): the Claude adapter sends them as `image` content blocks before the text block; a harness without
  the `images` capability is refused before any work.
- `turn_success` / `turn_error`: the runtime's turn outcome. An `interrupted` outcome is handled separately (see
  [interrupt](#interrupt-semantics)).
- `input_requested` / `input_resolved`: a permission/question request arrives; the last pending request of the
  session is answered.
- `stop`: `session stop` and the idle timeout (`reason: idle_timeout`). A busy session is interrupted first.
- `resume`: `session resume` starts a worker without sending anything (no synthetic prompt).
- `worker_exit`: the worker process ended without being asked to.
- `supervisor_restart`: startup reconciliation (and a forced shutdown, which uses the same transition with
  `reason: forced_stop`).

Startup reconciliation (`SessionRunner.reconcileOnStartup`): every session that was `running`, `waiting_for_input` or
`idle`, or still had an active turn, gets its pending input requests invalidated (`supervisor_restart`), its active
turns marked `error` (a `turn.completed` event with `status: error`), and `running`/`waiting_for_input` →
`recovery_required` (`session.recovery_required`), `idle` → `stopped` (`session.stopped`). Nothing is re-sent; no turn
is reported as successful. `send` or `resume` continues the conversation from the recorded `runtime_session_id`.

## Events

Every event is an `AndoEvent` (`packages/protocol/src/events.ts`), stored in the `events` table with a per-session
contiguous `seq` (assigned inside the writing transaction) and published to subscribers only after commit:

```ts
{ schema_version: 1, id: 'evt_…', seq: number, session_id: 'ses_…', turn_id: 'trn_…' | null,
  ts: ISO-8601, type: EventType, payload: object, provider?: { runtime: 'claude-code' | 'fake', detail: unknown } }
```

`provider` is present only when the worker runs with `ANDO_DEBUG_PROVIDER=1` (raw SDK message attached to the first
normalized event of that message; SDK messages Ando ignores then appear as `progress.updated {debug: true}`).

| Type | Emitted by | Payload |
| --- | --- | --- |
| `session.created` | core (session create) | `agent_name`, `agent_version`, `workspace`, `model`, `harness` |
| `session.resumed` | runner (`resume`) | `resume_id` (the SDK session id resumed, or null) |
| `session.stopped` | runner | `reason`: `stopped`, `idle_timeout`, `supervisor_restart`, `forced_stop`; after an unrequested worker exit from `idle`/`interrupted`: `code`, `reason` |
| `session.failed` | runner (worker exit while `running`) | `code` (exit code or null), `reason` (`exit`, `signal …`, `fatal: …`, or `worker_exit` when no turn was active) |
| `session.recovery_required` | runner | `reason` (`supervisor_restart`, `forced_stop`); after a worker exit while `waiting_for_input`: `code`, `reason` |
| `session.completed` / `session.reopened` | core | `task_status` |
| `runtime.initialized` | runtime (once per worker start) | see [below](#runtimeinitialized-payload) |
| `auth.status` | Claude runtime (SDK `auth_status` message) | `is_authenticating`, `output`, optional `error` |
| `turn.started` | runner only (`send`, in the transaction that creates the turn row) | `text` |
| `turn.completed` | runner only | `status` (`success` or `error`), `usage`, `cost_usd` (SDK estimate, informational), `error`, `duration_ms` |
| `turn.interrupted` | runner only | same fields, `status: interrupted` |
| `message.delta` | runtime, coalesced by the runner | `text` |
| `message.completed` | runtime | `text` (full text of one assistant message), `uuid` (Claude) |
| `tool.started` | runtime | `tool_name`, `tool_use_id` (Claude), `input` |
| `tool.completed` | runtime | `tool_use_id`, `is_error`, `summary` (first 200 chars of the result) (Claude); fake: `tool_name`, `is_error` |
| `progress.updated` | runtime | `tool_use_id`, `tool_name`, `elapsed_time_seconds` (SDK tool progress); or `note` (worker warnings, e.g. a skipped MCP server or `remember` ignored) |
| `input.requested` | core | `request_id`, `kind` (`permission`, `question`, `auth`), `native_ref`, `prompt` |
| `input.resolved` | core | `request_id`, `kind`, `resolved_by` (connection identity) |
| `input.invalidated` | core | `request_id`, `reason` (`interrupted`, `turn_ended`, `stopped`, `idle_timeout`, `worker_exit`, `supervisor_restart`, `forced_stop`) |
| `controller.acquired` / `controller.released` | core (leases) | `lease_id`, `client` |

Turn lifecycle events come only from the runner: `turn.started` is appended with the turn row, before any runtime
event of that turn, and any `turn.started`/`turn.completed`/`turn.interrupted` a runtime emits itself is dropped, so
each turn has exactly one start and one terminal event. Deltas that arrive for a turn that is no longer active (for
example after an interrupt) are dropped. The `turns` table keeps the turn text, status, timestamps, usage, cost and
error.

### `runtime.initialized` payload

Emitted once per worker start (the SDK re-sends `system/init` at every turn; later ones are ignored). From
`packages/runtime-claude/src/normalize.ts`:

| Field | Source |
| --- | --- |
| `runtime_session_id` | SDK `session_id`; also stored on the session for resume |
| `model` | SDK `model` |
| `tools` | SDK tool names (the full built-in set unless `disallowed_tools` removes some) |
| `skills` | SDK skill names: Claude Code's bundled skills plus the agent's skills as `ando-<session id with _ replaced by ->:<skill>` |
| `mcp_servers` | `[{name, status}]` |
| `plugins` | `[{name}]` (bundled plugins plus the per-session plugin when the agent has skills) |
| `api_key_source` | SDK `apiKeySource` (`none` under a subscription login) |
| `inherited_settings` | true when the agent sets `inherit_user_settings: true` |

The fake runtime emits `runtime_session_id: fake-<session id>`, `model: fake` and empty lists.

## IPC: supervisor socket protocol

Transport: the Unix-domain socket above, NDJSON (one JSON object per line, UTF-8). A line longer than 32 MiB, or one
that is not JSON, is answered with an error frame with `id: "?"` and the connection is closed.

Handshake (first frame each way):

```json
{"hello": 1, "protocol": 1, "client": "cli"}
{"hello_ok": true, "protocol": 1, "server_version": "0.1.0", "pid": 12345}
```

A first frame that is not a hello for protocol 1 gets
`{"id":"?","ok":false,"error":{"code":"E_PROTOCOL_VERSION","message":"Expected hello with protocol 1","details":{"expected":1,"received":<n>}}}`
and the connection is closed; the CLI also checks `hello_ok.protocol` and fails with `E_PROTOCOL_VERSION` (exit 6) on
a mismatch. A connection that sends no valid hello within 5 s is closed. The server names the connection
`<client>#<n>`; that identity owns leases and is recorded as `resolved_by`.

Requests, responses and pushes:

```json
{"id": "7", "method": "session.send", "params": {"id": "ses_…", "text": "hi"}, "idempotency_key": "optional"}
{"id": "7", "ok": true, "result": {"turn_id": "trn_…"}}
{"id": "7", "ok": false, "error": {"code": "E_BUSY", "message": "…", "details": {}}}
{"push": "event", "subscription": "sub_…", "event": {"schema_version": 1, "seq": 12, "type": "message.delta", "…": "…"}}
{"push": "change", "subscription": "sub_…", "change": {"kind": "agent", "op": "updated", "id": "agt_…", "name": "librarian", "ts": "2026-11-08T10:00:00.000Z"}}
{"push": "subscription.ended", "subscription": "sub_…", "reason": "slow_consumer"}
```

Params are strict objects validated per method (`METHOD_SCHEMAS` in `packages/supervisor/src/router.ts`); unknown keys
or bad types give `E_VALIDATION` with the zod issues in `details.issues`, an unknown method gives `E_NOT_FOUND`, and
any unexpected exception becomes `E_INTERNAL` (stack logged, not sent). Requests on one connection are handled
concurrently; match responses by `id`.

| Method | Params (`?` optional) | Result |
| --- | --- | --- |
| `agent.create` | `definition` | `AgentRecord` |
| `agent.list` | — | `AgentRecord[]` |
| `agent.show` | `ref` (name or id) | `AgentRecord` |
| `agent.update` | `ref`, `definition` | `AgentRecord` (version + 1) |
| `agent.clone` | `ref`, `new_name` | `AgentRecord` |
| `agent.delete` | `ref`, `confirmed?` (must be true) | `{id, archived_to, retained: ['sessions','memory']}` |
| `skill.add` | `name`, `path`, `replace?` | `SkillRecord` |
| `skill.list` / `skill.show` / `skill.remove` | — / `name` / `name` | `SkillRecord[]` / `SkillRecord` / `{removed}` |
| `mcp.add` | `name`, `definition`, `replace?` | `McpRecord` |
| `mcp.list` / `mcp.show` / `mcp.remove` | — / `name` / `name` | `McpRecord[]` / `McpRecord` + `env_present: {VAR: boolean}` (whether each referenced env var is set in the supervisor's environment, never the value) / `{removed}` |
| `memory.list` | `agent` | `MemoryEntry[]` |
| `memory.read` | `agent`, `key` | `{entry, content}` |
| `memory.write` | `agent`, `key`, `content`, `expected_revision?` | `MemoryEntry` |
| `memory.search` | `agent`, `query`, `limit?` | `[{key, line, text}]` |
| `session.create` | `agent`, `task`, `workspace?` (absolute; defaults to the agent's `workspace.default`), `harness?`, `model?`, `effort?`, `allow_shared_workspace?` | `SessionRecord` |
| `session.list` | — | `SessionListItem[]`: a `SessionRecord` plus `cost_usd`, `turn_count`, `pending_inputs`, `last_turn` (`{id, status, started_at, ended_at}` or null) |
| `session.turns` | `id` | `TurnRecord[]` (oldest first) |
| `session.show` | `id` | `{session, pending_inputs, controller}` |
| `session.send` | `id`, `text`, `attachments?` (`TurnAttachment[]`: `{kind: 'image', media_type, name, data}` base64, at most 10, each at most 5 MB decoded), `client?` (overwritten), `lease_id?` | `{turn_id}`. Images are saved under `<session dir>/attachments/<turn>-<n>.<ext>`, recorded on the turn (`TurnRecord.attachments`) and on `turn.started`'s payload; `E_UNSUPPORTED` when the harness lacks the `images` capability. |
| `session.events` | `id`, `after?`, `limit?` (default 1000, max 10000) | `AndoEvent[]` |
| `session.interrupt` / `session.stop` | `id` | `{}` |
| `session.resume` | `id` | `SessionRecord` |
| `session.complete` / `session.reopen` | `id` | `SessionRecord` |
| `session.delete` | `id`, `confirmed?` (must be true) | `{deleted, retained}` |
| `input.list` | `session?`, `status?` | `InputRequest[]` |
| `input.show` | `id` | `InputRequest` |
| `input.respond` | `id`, `response`, `client?` (overwritten), `lease_id?` | `InputRequest` |
| `control.acquire` | `session`, `client?` (overwritten) | `{lease_id}` |
| `control.release` | `lease_id` | `{}` |
| `auth.status` | `harness` | `{runtime, logged_in, source, account, plan, expires_at, instructions}` |
| `server.status` | — | `{pid, version, protocol, home, live_sessions, uptime_s, config: {max_concurrent_sessions, default_harness}, harnesses, clients}` (`clients`: open socket connections, including the caller) |
| `server.stop` | `force?` | `{stopping: true}` |
| `observe.subscribe` | `id`, `after?` (default 0) | `{subscription, replayed}` |
| `observe.subscribe_all` | `types?` (event types) | `{subscription}`; live only, no replay. Pushes `event` frames for every session and `change` frames |
| `events.recent` | `limit?` (default 50, max 500), `types?` | `AndoEvent[]`, oldest first: the newest `limit` matching events across all sessions (by insertion order), for seeding a view before `observe.subscribe_all` |
| `observe.unsubscribe` | `subscription` | `{}` |
| `cost.summary` | `agent?` (name or id; unknown is `E_NOT_FOUND`), `utc_offset_minutes?` (integer, -840..840, default 0) | `CostSummary`: `{total_usd, today_usd, by_day: [{day, usd, turns}] (YYYY-MM-DD in the given offset, newest first, at most 90), by_session: [{session_id, agent_id, usd, turns}], by_agent: [{agent_id, agent_name, usd}]}`; turns with a null `cost_usd` are left out |
| `config.show` | — | `{path, config, effective, restart_required}`: `config` is `config.yaml` re-read now, `effective` what the supervisor loaded at start |
| `config.update` | `config` (a full `config.yaml` object, validated strictly; failures are `E_VALIDATION` with `details.issues`) | same as `config.show`; the file is replaced atomically and takes effect at the next supervisor start |
| `server.log` | `lines?` (default 200, max 2000) | `{path, lines}`: the last lines of `logs/supervisor.log`, `[]` when it does not exist |

`cost.summary`, `config.show`, `config.update` and `server.log` were added in Phase 3 for the desktop app; not yet exposed by a CLI command (the parked TUI's parity test would need an entry).

Controller leases: at most one lease per session (`controller_leases` table). `control.acquire` by another connection
gives `E_CONTROLLER_HELD` with `details.client` and `acquired_at`; the same connection gets its existing lease back.
While a lease is held, `session.send` and `input.respond` are refused with `E_CONTROLLER_HELD` unless they carry the holder's `lease_id` or come from the holding connection (which may send without a `lease_id`). Leases are released by `control.release` or when the owning connection closes. With no holder,
any connection may send (a detached one-shot send). Observing needs no lease and cannot answer anything.

Idempotency: a request carrying `idempotency_key` (the CLI's `--request-id`) stores its successful result in the
`idempotency` table; a repeat with the same key and method returns the stored result without running again, an
identical request still in flight shares its result, and the same key on a different method is `E_CONFLICT`. Errors
are not stored. Keys never expire in Phase 1. `observe.*` and `server.stop` ignore the key.

Subscriptions (`packages/supervisor/src/subscriptions.ts`): `observe.subscribe` attaches the live listener first
(buffering), replays stored events with `seq > after` in pages of 500, then flushes buffered live events newer than the
replay and forwards live events directly. Every event is delivered exactly once per subscription, in increasing `seq`
order; clients deduplicate by `seq`. The response arrives after the replay is queued. Observing never starts a
worker.

`change` pushes (`{kind: agent|skill|mcp|session, op: created|updated|deleted, id, name, ts}`) tell a global subscriber that
something it may have listed changed; they carry no payload beyond the name. Session state changes are not
duplicated as changes: they already arrive as events. Changes are live only and are not stored.

Backpressure: each connection has an outbound queue limited to 2000 frames and 8 MB (`DEFAULT_MAX_QUEUED_FRAMES`,
`DEFAULT_MAX_QUEUED_BYTES`). A replay pauses while the queue is above a low-water mark (min(256, 1/4 of the frame
limit) frames, or 1/4 of the byte limit) and resumes when the socket drains. If a frame would exceed either limit, or
live events buffered during a replay outgrow them, the connection is a slow consumer: the supervisor logs
`slow_consumer`, sends `{"push":"subscription.ended","reason":"slow_consumer"}` for each of its subscriptions, and
closes it (1 s grace for the final frames). Workers and other observers are never blocked by a slow client.

## Supervisor lifecycle: lock, pid, ready

From `packages/supervisor/src/lifecycle.ts`. Files in `run/`, all mode `0600`:

| File | Contents | Written | Removed |
| --- | --- | --- | --- |
| `supervisor.lock` | `<pid>\n` | first, with `open(…, 'wx')` (exclusive create) | at close, only if it still names this pid |
| `supervisor.pid` | `<pid>\n` | right after the lock | at close, only if it still names this pid |
| `ready` | `{"socket","pid","version","started_at"}` | last, atomically, once the socket listens | first at close (and any stale one when the lock is acquired) |
| `supervisor.sock` | the socket | by `listen` (a stale socket file is replaced) | at close |

Start sequence: `home.init()` → open `logs/supervisor.log` → acquire the lock → write the pid → open the app (database,
migrations, agent index reconcile) → startup reconciliation → listen → install SIGTERM/SIGINT handlers → write `ready`.

Lock acquisition: if the exclusive create fails, the existing lock is read through one file descriptor.

- Its pid is alive → `E_CONFLICT` "supervisor already running (pid N)"; the second supervisor exits with code 4.
- No readable pid and modified less than 2 s ago → `E_CONFLICT` (another starter is between create and write).
- Otherwise it is stale: it is renamed to `supervisor.lock.stale-<pid>`, and only the starter whose rename moved
  exactly the file it inspected (same device and inode) wins and retries the exclusive create; a loser puts back a
  file it moved by mistake. At most 3 attempts, then `E_CONFLICT` "could not acquire the supervisor lock".

Stop: `close()` is idempotent: stop accepting and drop every connection (socket file removed) → forced runtime
shutdown → close the database → remove `ready`, pid and lock (each only if it names this process). Triggers:

- `server.stop {force: false}` with live workers → `E_BUSY` (`details.live_sessions`); otherwise the response is
  written, then the process closes and exits 0. With `force: true`, live sessions are marked as in a forced shutdown
  (busy → `recovery_required`, others → `stopped`, `reason: forced_stop`, pending inputs invalidated, active turns
  `error`) and their workers stopped.
- SIGTERM/SIGINT: graceful; with live workers the first signal is refused (logged as a warning) and the next one
  forces. Exit 0, or 70 if closing failed. Uncaught exceptions are logged and exit 70.

Autostart (`packages/cli/src/client/autostart.ts`): every command that needs the supervisor probes the socket. A
refused connection with no live pid in the pid or lock file means a stale socket, which is removed. With
`--no-autostart` a missing supervisor is `E_SERVER_UNAVAILABLE` (exit 6, hint `ando server start`). Otherwise the CLI
spawns `node <@ando/supervisor>/bin/ando-supervisor.js` detached (cwd `ANDO_HOME`, stdout/stderr appended to
`logs/supervisor.log`, environment = the CLI's environment plus `ANDO_HOME`) and polls every 100 ms for the `ready` file
and a successful connect, for up to 10 s. If the child exits and no other process holds the lock, or the time runs
out, the error is `E_SERVER_UNAVAILABLE` with `details.log` and the last 20 log lines in `details.log_tail`. Because
the supervisor inherits the environment of the command that started it, environment changes (an API key, MCP
secrets) take effect only after `ando server stop && ando server start`.

The supervisor log carries method names and ids, never request params or event payloads; stacks are kept only with
`ANDO_DEBUG=1`.

## Claude worker protocol

Before every worker start (a send that needs a worker, or `session resume`) the runner calls
`ClaudeRuntime.validate`: it refuses MCP servers whose `from_env` variables are unset (`E_VALIDATION`), and, unless
`ANTHROPIC_API_KEY` is set, runs the login probe (`claude auth status`, no inference, about 2 s). A logged-out result
throws `E_AUTH_REQUIRED` (exit 7; `details.instructions`, `details.source`) before anything is forked; the session
keeps its state and holds no slot. A logged-in result is reused for 60 s; a logged-out one is not cached, so a login
made in the meantime is seen by the next attempt.

`ClaudeRuntime.start` forks `packages/runtime-claude/dist/worker.js` (`serialization: 'json'`, stdio ignored except the
IPC channel, environment = the supervisor's). Messages, from `packages/runtime-claude/src/worker-protocol.ts`:

```ts
// parent -> worker
type WorkerCommand =
  | { t: 'start'; prep: PreparedSession; env: Record<string, string | undefined> }
  | { t: 'send'; turn_id: string; text: string }
  | { t: 'interrupt' }
  | { t: 'respond'; native_ref: string; response: InputResponse }
  | { t: 'stop' };

// worker -> parent
type WorkerEvent =
  | { t: 'ready' }
  | { t: 'event'; ev: RuntimeEvent }
  | { t: 'input'; native_ref: string; kind: InputKind; prompt: InputRequest['prompt']; turn_id: string }
  | { t: 'turn_done'; outcome: TurnOutcome }
  | { t: 'warning'; message: string }
  | { t: 'fatal'; error: string };
```

- `start` carries the prepared session (snapshot, session dir, memory overview, resume id), not SDK options: options
  hold functions, so the worker builds them (`buildSdkOptions`), writes the per-session plugin, opens one SDK `query()`
  in streaming-input mode and answers `ready`. No `ready` within 30 s → `E_RUNTIME` and the child is SIGKILLed.
- `send` pushes one user message into the query; normalized SDK messages come back as `event`; the SDK `result`
  becomes `turn_done` with `status` `success`, `error` (also for a `success` result flagged `is_error`), or
  `interrupted`.
- `canUseTool` callbacks become `input` (`kind: question` for `AskUserQuestion`, else `permission`; `native_ref` is the
  SDK `toolUseID`). `respond` settles the pending callback: allow (with `updatedInput`), deny (with the message), or
  allow + `remember`, which passes back only the SDK's suggestions with `destination: 'session'` (plus
  `localSettings` when the agent inherits user settings); if none qualify, the tool is allowed once and a
  `progress.updated {note}` says `remember` was ignored.
- `warning` becomes `progress.updated {note}` on the session.
- `fatal` (redacted): the worker first ends any open turn with `turn_done` `status: error` carrying the same message
  (so the session goes `running` → `failed`), then exits 1. The message ends with `(stderr: …)`: the last 5 non-empty
  redacted lines of the Claude child's stderr (plus any `[claude-code:unrecognized_model]` line), when it wrote any. The parent uses `fatal: <message>` as the exit reason;
  an exit from `idle` is recorded as `session.stopped`, and the next send starts a new worker.
- `stop`: the worker denies pending callbacks, ends the input stream, closes the query and exits 0. The parent waits
  5 s, then SIGKILLs; an unreachable worker is SIGKILLed at once. If the parent disappears, the worker stops itself.

The worker writes the Claude child's stderr, redacted, to `sessions/<id>/runtime.stderr.log`.

### Interrupt semantics

1. `session.interrupt` is accepted only in `running` or `waiting_for_input` (else `E_STATE`) and only with a live
   worker (else `E_STATE` "resume first").
2. At call time, in one transaction, the session moves to `interrupted` (`state_reason: interrupted`) and its pending
   input requests are invalidated (`reason: interrupted`), so an approval racing the interrupt cannot be recorded.
3. The worker marks the turn interrupted, denies pending permission callbacks, and calls the SDK's `interrupt()`. The
   SDK's next `result` for that turn is reported as `interrupted` whatever its subtype. If `interrupt()` throws, the
   worker ends the turn as `interrupted` itself (and warns).
4. When the outcome arrives, the runner records the turn (`turns.status = interrupted`, `turn.interrupted` event,
   `active_turn_id` cleared) but applies no state transition, because the session is already `interrupted`. A late
   `success`/`error` outcome for a turn the user interrupted is recorded as `turn.completed` with that status and
   also applies no transition.
5. The interrupt is best effort: a turn that finishes before the interrupt reaches the supervisor makes the call fail
   with `E_STATE` (state `idle`). A manual run observed exactly this when the model replied in one burst.

`session.stop` on a busy session applies the same interrupt first, then stops the worker; a turn the runtime never
reported is closed as `interrupted`.

## Configuration precedence

What a Claude session runs with, from highest to lowest Ando control (code: `packages/core/src/sessions/service.ts`,
`prepare.ts`, `packages/runtime-claude/src/options.ts`, `plugin.ts`):

1. **Ando snapshot** (fixed at `session create`). `sessions/<id>/snapshot.json` and the `session_snapshots` row hold the
   agent record (definition and version), workspace (resolved absolute path), model and effort (`--model`/`--effort`
   override the agent's defaults), copies of the agent's skills with sha256 hashes, the MCP definitions (env var
   names only) and the memory directory. Later agent, skill or MCP edits do not change existing sessions; resume uses
   the same snapshot. From it the worker sets `cwd`, `model`, `effort`, `permissionMode` (`ask` → `default`,
   `accept-edits` → `acceptEdits`, `plan` → `plan`), `disallowedTools` (from `permissions.disallowed_tools`),
   `resume`, `persistSession: true`, `includePartialMessages: true`, and `mcpServers` with `strictMcpConfig: true`
   (only the snapshot's servers; secrets resolved from the environment at start, see below).
2. **Per-session plugin.** When the snapshot has skills, the worker writes `sessions/<id>/plugin/` with
   `.claude-plugin/plugin.json` (`name: ando-<session id, _ → ->`) and `skills/<name>` linked (or copied) from the
   snapshot copies, and passes it as a local plugin. The model sees them as `ando-ses-…:<skill>`. Nothing is written
   to the workspace or to `~/.claude`.
3. **SDK preset system prompt.** `systemPrompt: {type: 'preset', preset: 'claude_code', append}`: Claude Code's own
   system prompt is kept and the agent's `system_prompt` is appended, followed (unless `memory.access: off`) by the
   bounded memory overview read at worker start.
4. **`~/.claude` user settings, only when `inherit_user_settings: true`.** Then `settingSources: ['user']` loads the
   user's plugins, MCP servers, hooks and permission rules from `~/.claude`, and a warning is emitted. Otherwise
   `settingSources: []`. Ando never passes `project` or `local`.

Environment: the worker gets the supervisor's environment, and the Claude child gets it minus every `ANDO_*`
variable. Authentication (`ANTHROPIC_API_KEY` first, else the Claude Code login in `~/.claude`) is resolved by the SDK
itself. MCP `from_env` references are resolved in the worker from that environment; a session whose servers
reference an unset variable is refused before start (`E_VALIDATION`, "MCP server X needs env Y").

What `settingSources: []` does and does not isolate (seen in a manual run):

- Isolated: the user's plugins, user MCP servers and user hooks are not loaded (`mcp_servers: []`, no hook events).
  Per the SDK's own documentation of `settingSources` (0.3.319 `sdk.d.ts`), `[]` disables filesystem settings and
  "Must include `'project'` to load CLAUDE.md files", so workspace `.claude/settings*.json` and `CLAUDE.md` are not
  loaded as configuration. The CLAUDE.md case was not tested directly.
- Not isolated: Claude Code's bundled skills (19 in a manual run: `deep-research`, `design`, `code-review`, `debug`,
  `claude-api`, …), 4 bundled plugins, and the full built-in tool set (28 tools, including `Bash`, `WebFetch`,
  `WebSearch`, `Workflow`, `CronCreate`, `RemoteTrigger`, `Task`). They ship inside Claude Code and cannot be removed
  through settings; `permissions.disallowed_tools` in the agent YAML is the lever to remove tools. The SDK
  documentation also says the managed-settings policy tier is still read from disk. Environment variables pass
  through. Claude Code writes its transcript to `~/.claude/projects/<encoded-cwd>/<session>.jsonl`.
  The model can read any file the OS user can read through its tools, subject to the permission mode: Ando does not
  sandbox the filesystem.

## Runtime behaviour details

- **Delta coalescing.** The runner buffers `message.delta` text per session and appends one event when 2048 bytes
  have accumulated, 50 ms after the first buffered delta, before any other event of the session (so an input request
  is never held behind text), or when the turn ends, stops or the worker exits. A delta for a different turn flushes
  the buffer first. `message.completed` carries the complete text of each assistant message.
- **Concurrency.** `max_concurrent_sessions` (default 3) limits sessions that are `running` or `waiting_for_input`,
  plus workers being started for a send. Every `send` is checked, including one to a session whose worker is still
  live (idle): when the limit is reached by other sessions it fails with `E_CAPACITY` (`details.limit`,
  `details.running`; exit 4). There is no queue. `session resume` starts a worker without any capacity check: the
  limit counts sessions with a running turn, so a resumed idle session takes no slot until it sends.
- **One turn at a time.** A send while a turn is active (or the worker is starting/stopping) is `E_BUSY` (exit 4).
- **Idle workers** are stopped after `worker_idle_timeout_seconds` (default 900) with `session.stopped {reason:
  idle_timeout}`; the next send resumes the SDK session lazily.
- **Workspace paths.** The CLI resolves `--workspace` against its own current directory before sending it.
  `session.create` rejects a non-absolute `workspace` with `E_VALIDATION` (the supervisor's cwd is `ANDO_HOME`, so
  resolving there would be wrong). Without `workspace`, the agent's `workspace.default` is used; it must be absolute
  too, and an agent without one is `E_VALIDATION` ("agent has no default workspace; pass --workspace").
- **Shared workspaces.** `session create` refuses (`E_CONFLICT`) a workspace that already has a `running` or
  `waiting_for_input` session in a non-`plan` permission mode, unless `--allow-shared-workspace` or the agent's
  `workspace.allow_shared: true`; a `plan`-mode session never counts as a writer. The same check runs again on every
  `send` (workers starting for a send count as writers): it fails with `E_CONFLICT` (`details.workspace`,
  `details.sessions` = the writing session ids) unless the session is in `plan` mode, the agent snapshot has
  `workspace.allow_shared: true`, or the session was created with `--allow-shared-workspace` (persisted on the session
  row).
- **Model validation.** The Claude adapter does not check the model before start (that needs a paid SDK call); an
  unknown model surfaces as a failed first turn with the SDK's message.
- **Memory.** Markdown notes per agent id, written only through `memory.write` (CLI). `memory.access: off` stops the
  overview injection; `read-only` and `read-write` both inject it. There is no runtime memory tool in Phase 1 (the
  memory MCP server is deferred), so no worker can read or write another agent's memory through Ando. The notes are
  plain files under `ANDO_HOME`, readable by any process of the same OS user, including an agent's own file tools.
