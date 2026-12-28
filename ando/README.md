# Ando

Ando is the infrastructure for a personal/work second brain: a local-first, CLI-controlled TypeScript/Node system
that defines named AI agents and manages their independent, resumable sessions through the Claude Agent SDK.

- **Agents** are configuration (`agent.yaml`): a system prompt, a model, skills, MCP server references, a permission
  mode and private Markdown memory. Creating or editing one never starts inference.
- **Sessions** pin a snapshot of one agent for one task in one workspace. You send turns, observe their events,
  attach and detach, answer permission requests and questions, interrupt, stop, and resume the same Claude
  conversation later.
- A local **supervisor** process owns the SQLite state, the Unix socket and one Claude worker process per live
  session. Closing the CLI leaves work running.

Phase 1 is a working vertical slice, not an orchestrator: no automatic task delegation, one runtime
(Claude Code). See [docs/architecture.md](docs/architecture.md) for how it works,
and [docs/commands.md](docs/commands.md) for every command.

## Platforms and versions

| | Tested |
| --- | --- |
| OS | macOS on Apple silicon (arm64) only |
| Node.js | 22 (22.23.1); `engines: >=22` |
| pnpm | 11.18.0 |
| Claude Agent SDK | `@anthropic-ai/claude-agent-sdk` 0.3.319 (bundles Claude Code 2.1.319), pinned |
| Model used in the manual run | `claude-sonnet-5-5` |

Other platforms may work but have not been run. `ando auth status` looks for the SDK's bundled Claude binary for the
current platform (`@anthropic-ai/claude-agent-sdk-<platform>-<arch>`).

## Setup

```bash
pnpm install
pnpm build
pnpm run link          # = pnpm add --global link:./packages/cli
ando --version
ando init              # creates ~/.ando (or $ANDO_HOME)
```

- Use `pnpm run link`, not `pnpm link`: in pnpm 11 `link` is a built-in command, which shadows the script, and both
  `pnpm link --global` (no directory) and `pnpm --filter @ando/cli link --global` fail there. `pnpm add --global
  link:./packages/cli` puts an `ando` shim in pnpm's global bin directory that points at this checkout, so rebuilds
  take effect without relinking.
- pnpm's global bin directory (on macOS `~/Library/pnpm/bin`) must be on your `PATH`, once: run `pnpm setup` and open a
  new shell, or add `~/Library/pnpm/bin` to `PATH` yourself. pnpm refuses global installs while it is not, and `ando`
  will not resolve. Without changing your shell you can run `PATH="$HOME/Library/pnpm/bin:$PATH" pnpm run link` and
  call `node packages/cli/bin/ando.js` directly.
- `ando init` is idempotent. Any command that needs the supervisor starts it in the background (`--no-autostart` to
  prevent that); `ando server start|status|stop` manage it explicitly. There is no login-time/launchd start.

## Authentication

Ando stores and handles no credentials. The Claude Agent SDK resolves them itself, in this order:

1. `ANTHROPIC_API_KEY` in the environment of the supervisor, or
2. your existing Claude Code login in `~/.claude` (run `claude login` once; for example a Claude subscription).

`ando auth setup` explains both (it implements no login flow), and `ando auth status` asks the SDK's bundled Claude
binary (`claude auth status`, no inference) what the runtime will use.

Policy caveat:

> Official docs state that third-party products built on the Agent SDK must use API keys unless previously approved by Anthropic.

Ando is meant as a personal, single-user local tool running on your own login. If you are not in that situation, use
an API key.

Example (`ando auth status` with a subscription login and no API key; the account is never shown):

```text
╭ auth ──────────────────────────────────────────────────────────────────────╮
│ runtime    claude-code                                                     │
│ logged in  ✔ yes                                                           │
│ source     claude.ai                                                       │
│ account    —                                                               │
│ plan       pro                                                             │
│ expires    2026-12-31T00:00:00.000Z                                        │
│                                                                            │
│ Ando never stores credentials: the Claude Agent SDK uses ANTHROPIC_API_KEY │
│ or your existing Claude Code login, and Anthropic policy says third-party  │
│ products built on the Agent SDK must use API keys unless approved, so Ando │
│ is offered only as a personal, single-user local tool.                     │
╰────────────────────────────────────────────────────────────────────────────╯
```

The supervisor, its workers and the Claude child inherit the environment of the command that started the
supervisor. After setting or changing `ANTHROPIC_API_KEY` (or an MCP secret), restart it:
`ando server stop && ando server start`. See [.env.example](.env.example) for every variable Ando reads.

## Quick start

A second-brain librarian over a notes folder, using the examples in this repo:

```bash
ando init
ando auth status
ando skill add note-taking --path examples/skills/note-taking
ando agent create librarian --from examples/agents/librarian.yaml
ando session create --agent librarian --task "Keep my notes folder tidy" --workspace ~/notes
#   ✔ created session ses_… librarian@1 · claude-sonnet-5-5 · claude-code
ando session send ses_… "List the notes you can see and propose a filing plan" --follow
ando attach ses_…        # answer permission cards, chat, /detach (the session keeps running)
```

The workspace must be an existing directory. A relative `--workspace` (for example `.`) is resolved against the
directory you run `ando` in. Without `--workspace`, the agent's `workspace.default` is used (an absolute path; `~` is
not expanded there); an agent without one makes `session create` fail with `E_VALIDATION`. `session create` only
records the session and its snapshot; the first `send` starts a worker. `send --follow` shows the turn as it runs;
Ctrl-C stops following and does not interrupt the turn. Later:

```bash
ando session list
ando session observe ses_… --follow     # read-only; never starts a worker
ando approval list                      # pending permission requests, answer with: ando approval respond REQ --allow
ando session interrupt ses_…
ando session stop ses_…                 # releases the worker; the conversation is kept
ando session resume ses_…               # or just send again: the same Claude conversation continues
ando session complete ses_…             # marks the task done (finishing a turn never does)
```

### Agent definition

```yaml
schema_version: 1
name: librarian                       # lowercase letters, digits, '-'
description: "Second-brain librarian"
system_prompt: |                      # appended to Claude Code's own system prompt
  You are a librarian for a personal notes folder …
runtime: claude-code
model:
  default: claude-sonnet-5-5
  effort: medium                      # optional: low | medium | high | xhigh | max
  fallback: error                     # the only value: never silently substitute a model
skills: [note-taking]                 # names registered with `ando skill add`
mcp_servers: []                       # names registered with `ando mcp add`
memory:
  access: read-write                  # off | read-only | read-write
permissions:
  mode: ask                           # ask | accept-edits | plan
  disallowed_tools: [WebFetch, Workflow, CronCreate]   # optional
workspace:
  default: /path/to/notes             # optional; absolute; used when `session create` gets no --workspace
  allow_shared: false                 # true: skip the shared-workspace check for this agent
inherit_user_settings: false          # true loads ~/.claude user settings (plugins, MCP, hooks)
```

Unknown keys are rejected. MCP definitions (`examples/mcp/*.yaml`) name environment variables (`from_env`) and never
contain secret values; a session whose MCP servers reference an unset variable is refused before start.

## Desktop app

`packages/desktop` is a native desktop app (Tauri 2; macOS is the tested platform) over the same supervisor: an
Overview of what is running, what needs you and what it costs, and every CLI command as a menu item, a form, the
⌘K palette or a view (the [parity table](docs/commands.md#where-is-ando-x-in-the-desktop-app)).

Prerequisite: the ando CLI on your login shell's PATH; the app runs "ando server start" there. That is
`$SHELL -l -c "ando server start"`, a login shell that is not interactive: if `ando` is on your `PATH` only through
`~/.zshrc`, move that line to `~/.zprofile`.

```bash
pnpm build
pnpm desktop:dev     # the app window, against the supervisor of ANDO_HOME (default ~/.ando)
pnpm desktop:build   # an unsigned .app and .dmg under packages/desktop/src-tauri/target/release/bundle
```

It connects to the running supervisor and starts one when none runs. Click selects, double-click or Enter opens,
right-click (or `⋯`) shows a row's actions, ⌘K is everything, Esc closes; ⌘1–⌘8 switch tabs and ⌘T picks one of
ten themes (dark, light or System). Pending permission requests and questions show on the Overview with `Allow`,
`Deny` and `Answer`, as a native notification while the window is in the background (Server tab › App turns it off),
and as the dock badge. `Open YAML in editor` uses `$VISUAL`, then `$EDITOR`, else the default app for `.yaml`; use a
GUI editor (a terminal one such as `vim` falls back to the default app, with a toast). The Server tab edits
`config.yaml` (restart to apply). Everything is in [docs/commands.md](docs/commands.md#the-desktop-app); build
requirements are under [Development › Desktop app](#desktop-app-1).

## Watching several agents

`ando ui` opens a terminal UI over the same supervisor the CLI uses (it needs a terminal, at least 80×24):

```text
ando  [Sessions]  Agents  Inbox 1  Skills  MCP  Server             2 running · 1 waiting · $0.42
SESSIONS  3 · sorted by needs-you  SESSIONS
◐ librarian  tidy notes     $0.31  ses_8f3a2c · librarian · ⠋ waiting_for_input 41s · fake-model
  needs you · permission: Bash ls  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
● scout  weekly digest      $0.11  I will list the notes folder first.
  ⚙ Read notes/weekly.md · 12s     ▸ Bash  ls ~/notes
○ librarian  inbox sweep    $0.00  ? permission: Bash {"command":"ls ~/notes"}
  idle · last turn 14m ago         [ Allow ]  [ Allow always ]  [ Deny ]
                                   › _                                                       ⏎
09:41:07 scout     ses_41c0    turn.started
09:41:12 librarian ses_8f3a2c  permission requested: Bash
[Open]  [Send a message]  [Interrupt turn]  [Stop session]  [New agent]  [^K more]  [q]uit
```

(Illustration of the layout: the sessions board on the left, the selected session live on the right with its progress
ribbon and a permission card, the ticker, and the action bar. Exact glyphs, colours and widths vary with your terminal.)
You never need to memorise a key: select something (arrows or a click), press Enter (or click it again) and pick from
its menu; the action bar always shows the main actions for what is selected, and Ctrl-K opens a palette of everything
you can do now, including "Go to" any session or agent. The board lists every session as two lines, the agent and
task, then what it is doing right now, with the ones that need you first. **New agent** launches an agent equipped
for a task (model, skills and MCP servers from the library, a workspace) and starts its first session from one form.
Other tabs manage agents, the inbox of pending requests, skills, MCP servers and the supervisor; nearly every `ando`
command has a menu action or a view, and `:` runs any other one inside the UI (`:agent list`). The mouse works for
clicks, menus, card buttons and the wheel (`ANDO_NO_MOUSE=1` turns it off; Shift-click keeps your terminal's own text
selection). Quitting never stops anything. The UI takes a session's controller lease only when you send or answer,
and starts a supervisor only when you ask. How it works, and where each `ando` command lives in the UI:
[docs/commands.md](docs/commands.md#ando-ui).

Without a terminal UI, `ando events --follow` streams the same global activity as lines (or NDJSON under `--json`),
and `ando session list` shows each session's cost and pending requests.

## Attach and detach

`ando attach ID` (alias of `ando session attach ID`) needs a terminal. It takes the session's controller lease, shows
the last 50 events and then live activity, presents the oldest pending permission or question as a card, and gives you
a composer. Only one client can control a session; others can still `observe`.

| Input | Effect |
| --- | --- |
| `/detach`, Ctrl-C, Ctrl-D, EOF | Leave; the session keeps running |
| `/interrupt` | Interrupt the running turn |
| `/stop` | Stop the session (asks y/N) |
| `/help` | Commands and keys |
| `//text` | Send a message that starts with `/` |
| Tab | Switch the keyboard between the input card and the composer |
| Permission card | `a` allow · `d` deny · `r` allow + remember · `m` deny with a message |
| Question card | ↑/↓ move · space toggle (multi-select) · Enter confirm · `o` free text · Esc back |

While a turn runs, the composer refuses new messages (one turn at a time) but slash commands work.
Details: [docs/commands.md](docs/commands.md#attach-keys-and-slash-commands).

## Scripting: `--json` and exit codes

Every non-interactive command accepts `--json`: one JSON value on stdout, or NDJSON (one event per line) for
`session observe`/`events` and `session send --follow`. Diagnostics stay on stderr; an error is one line
`{"error":{"code":"E_…","message":"…","details":{…}}}` on stderr. Messages and memory content can come from `--file`
or stdin. `--request-id KEY` makes a mutating command safe to retry: the supervisor returns the stored result of the
first success instead of running it again.

| Exit | Error codes |
| --- | --- |
| 0 | success |
| 1 | `E_INTERNAL` |
| 2 | usage error (unknown command or option, missing argument) |
| 3 | `E_NOT_FOUND` |
| 4 | `E_CONFLICT`, `E_BUSY`, `E_CAPACITY`, `E_CONTROLLER_HELD`, `E_REFERENCED` |
| 5 | `E_VALIDATION`, `E_STATE`, `E_CONFIRMATION_REQUIRED`, `E_UNSUPPORTED` |
| 6 | `E_SERVER_UNAVAILABLE`, `E_PROTOCOL_VERSION` |
| 7 | `E_AUTH_REQUIRED` (a worker start found Claude logged out and no `ANTHROPIC_API_KEY`) |
| 8 | `E_RUNTIME` |

## Configuration precedence

For a Claude session, in order (full details and what is not isolated:
[docs/architecture.md](docs/architecture.md#configuration-precedence)):

1. The **Ando snapshot** taken at `session create`: agent definition and version, model/effort (CLI overrides win over
   the agent's defaults), workspace, copies of the agent's skills, MCP definitions. Later edits to the agent, skills
   or MCP definitions affect new sessions only.
2. A **per-session plugin** in `~/.ando/sessions/<id>/plugin` that exposes the snapshot's skills (the model sees
   `ando-ses-…:<skill>`). Nothing is written to the workspace or `~/.claude`.
3. The **SDK preset system prompt** (`claude_code`), with the agent's `system_prompt` and the memory overview
   appended. Claude Code's own instructions are kept, not replaced.
4. **`~/.claude` user settings only when `inherit_user_settings: true`** (`settingSources: ['user']`, with a warning).
   By default `settingSources: []`: no user plugins, MCP servers or hooks, and, per the SDK, no project
   `.claude/settings*.json` or `CLAUDE.md`.

Environment variables reach the Claude child from the supervisor's environment (minus `ANDO_*`).

## Memory

Each agent has private Markdown memory under `~/.ando/memory/<agent-id>/`, keyed by the agent's stable id, with a
`manifest.json` recording each key's revision, sha256, size, timestamps and source session. A clone starts empty;
deleting (archiving) an agent keeps its memory, still reachable by agent id.

- Write and read it with `ando memory list|read|write|search --agent NAME`. Overwriting a key requires
  `--expected-revision N` matching the current revision, else `E_CONFLICT` (reread, then retry). Writes are atomic
  and serialized by the supervisor.
- At each worker start (a new session's first send, every resume), a bounded overview (at most 2000 characters: each
  key, its update time and first line) is appended to the agent's instructions, unless `memory.access: off`.
- There is no memory tool for the agent in Phase 1 (the memory MCP server is deferred): agents cannot write memory
  through Ando; `read-only` and `read-write` currently behave the same.
- **Staleness:** the overview is read when the worker starts. A resumed conversation also carries whatever memory
  text was in its earlier context, which may be out of date. When correctness depends on the latest value, reread it
  with `ando memory read`.
- Memory is not a secret store and not a security boundary: the files are readable by any process of your OS user,
  including the agent's own file tools.

## Backup and restore

Ando has no backup command in Phase 1. Everything lives in `ANDO_HOME`; the operational database is
`~/.ando/ando.db` (SQLite in WAL mode).

```bash
ando server stop                                   # refuses while sessions are live; stop them first
sqlite3 ~/.ando/ando.db ".backup '/path/to/ando-backup.db'"
# or copy the whole home while the supervisor is stopped:
cp -Rp ~/.ando /path/to/ando-home-backup
```

Do not copy `ando.db` alone while the supervisor is running: use SQLite's `.backup`, which takes a consistent
snapshot. A full backup needs the files too (`agents/`, `skills/`, `mcp/`, `memory/`, `sessions/`, `config.yaml`).

To restore, stop the supervisor first (`ando server stop`), then:

- **From a `.backup` file:** delete the current `~/.ando/ando.db-wal` and `~/.ando/ando.db-shm` if present (they belong
  to the database being replaced and must not be paired with the restored file), then copy the backup
  over the database: `cp /path/to/ando-backup.db ~/.ando/ando.db`.
- **From a whole-home copy:** replace the `~/.ando` directory as a unit with the copy, keeping its files together. Do
  not delete an `ando.db-wal` that came with the copy: after a crash it holds committed transactions.

Restore has not been exercised by the test suite. Claude's own transcripts live in `~/.claude/projects/` and are not
part of `ANDO_HOME`.

## Security notes

- **MCP secrets are visible in the process list while a session runs.** `from_env` values are resolved in the worker
  and handed to the Claude Code child by the SDK as a `--mcp-config` command-line argument, so they appear in `ps`
  output for that child. This is SDK behaviour; Ando keeps them out of YAML, snapshots, events and logs.
- **Claude transcripts are kept.** The SDK writes each conversation to
  `~/.claude/projects/<encoded-cwd>/<session>.jsonl` (`persistSession: true`, required for resume). Ando does not
  delete them; `ando session delete` lists this transcript among what it retains.
- **Redaction is partial.** `runtime.stderr.log` in each session directory is redacted (`sk-ant-…` keys,
  `Bearer …` tokens, and MCP secret values of 8 or more characters), as are worker error messages. Tool inputs and
  outputs in events (`tool.started.input`, `tool.completed.summary`, permission prompts) are stored as the runtime
  reported them, not redacted.
- **Built-in Claude Code capabilities are always present.** Even with `skills: []` and
  `inherit_user_settings: false`, a manual run's sessions listed 19 bundled skills, 4 bundled plugins and 28
  built-in tools (including `Bash`, `WebFetch`, `WebSearch`, `Workflow`, `CronCreate`). Use
  `permissions.disallowed_tools` in the agent YAML to remove tools an agent must not use; `ask` mode routes
  permission requests to you.
- The supervisor socket is `0600` and every Ando directory `0700`; the socket accepts local same-user connections
  only, and there is no network listener.
- **Pinned skill copies are read-only.** Each session gets its own copy of the agent's skills under
  `sessions/<id>/skills/<name>` (files `0444`, directories `0555`). A skill that writes next to itself fails with
  `EACCES` instead of silently storing state that would die with the session; state belongs in the workspace or in
  the agent's memory. `ando session show` marks a copy whose checksum no longer matches as `(modified)`, and the
  worker records a `progress.updated` note at start when that happens.

## Troubleshooting

The supervisor log is `~/.ando/logs/supervisor.log` (JSON lines). `ANDO_DEBUG=1` adds stack traces.

- **`E_SERVER_UNAVAILABLE` (exit 6).** With `--no-autostart`, start it: `ando server start`. If autostart failed, rerun
  with `--json` to see `details.log_tail` (the last 20 log lines) or read the log; check that `node` is Node 22 and
  that `pnpm build` has run.
- **Socket permissions.** The socket is `~/.ando/run/supervisor.sock` (mode `0600`). If `ANDO_HOME` is long (the
  socket path would exceed 90 characters) it moves to `$TMPDIR/ando-<uid>/<hash>.sock`; that directory must be owned
  by you, else `E_VALIDATION` "socket directory … is not owned by you". Remove a foreign directory or use a shorter
  `ANDO_HOME`.
- **Stale lock.** After a crash, `run/supervisor.lock` names a dead pid; the next start reclaims it automatically. If
  you see `E_CONFLICT` "supervisor already running (pid N)" but it does not answer, check the process
  (`ps -p N`), stop it with `kill N` (a second `kill` forces it when sessions are live), then retry.
- **Protocol mismatch (`E_PROTOCOL_VERSION`, exit 6).** A supervisor from a different build is still running. It cannot
  be stopped over the socket by the new CLI, so stop it by pid: `kill $(cat ~/.ando/run/supervisor.pid)`, then run any
  command.
- **`recovery_required`.** The supervisor restarted (or was force-stopped) while a turn was running or waiting for
  input. That turn is marked `error`, its pending inputs are invalidated, and nothing was re-sent. Check the
  workspace for partial side effects, then `ando session resume ID` or simply send the next message: the Claude
  conversation continues from its last recorded state.
- **`failed`.** The turn ended with an error or the worker died (see `ando session show ID` and the turn error in
  `ando session observe ID`). Send again to continue.
- **`E_BUSY`.** A turn is running; watch it with `ando session observe ID --follow` or `/interrupt` it.
- **"Permission denied" removing a session directory by hand.** Skill copies under `sessions/<id>/skills` are
  read-only (see Security notes). `ando session delete ID` handles this; for a manual `rm -rf`, run
  `chmod -R u+w ~/.ando/sessions/<id>` first.
- **`E_CAPACITY`.** Three sessions (`max_concurrent_sessions` in `~/.ando/config.yaml`) are running; wait or stop one.
  Every send is checked, also to a session whose worker is idle. `session resume` is not capacity-checked; a resumed
  session counts only while one of its turns is running.
- **`E_CONFLICT` on send.** Another session is running in the same workspace. Wait for it, or create the session with
  `--allow-shared-workspace` (or set `workspace.allow_shared: true` on the agent); `plan`-mode sessions are exempt.
- **Not logged in (`E_AUTH_REQUIRED`, exit 7).** A send or resume that has to start a worker checks the login first
  (`claude auth status`, unless `ANTHROPIC_API_KEY` is set) and fails with the login instructions as the hint; the
  session is left as it was. Run `claude login` and retry, or set `ANTHROPIC_API_KEY` and restart the supervisor.
  `ando auth status` shows the same probe. Other first-turn failures carry the last lines of the Claude child's
  stderr in the turn error (`stderr: …`; full log in `sessions/<id>/runtime.stderr.log`).

## Limitations

- **Subscription login policy.** Third-party products on the Agent SDK must use API keys unless approved by
  Anthropic (see [Authentication](#authentication)); Ando relies on being a personal, single-user local tool.
- **No launchd/background start on login.** The supervisor starts on demand and does not survive logout or reboot.
- **No memory MCP server.** Memory operations are CLI-only; agents get a bounded overview at start.
- **One turn at a time per session.** Sends during a turn are refused (`E_BUSY`); there is no mid-turn steering.
- **No queue.** When `max_concurrent_sessions` (default 3) is reached, a send fails with `E_CAPACITY`. `session
  resume` starts a worker without any capacity check: the limit counts sessions with a running turn, so a resumed idle
  session takes no slot until it sends.
- **Interrupt is best effort.** A reply produced in one burst can finish before the interrupt lands; a manual run
  observed this (`E_STATE`, state `idle`).
- **Models are not validated before start.** An unknown model fails the first turn with the SDK's message.
- **Platforms.** Only macOS on arm64 with Node 22 has been tested; tested SDK version 0.3.319.
- Deferred: web GUI, orchestration, other runtimes, worktrees, purge of retained memory and archives.

## Development

```bash
pnpm typecheck && pnpm test && pnpm build   # 115 test files (2 skipped off Windows), fake runtime only
pnpm test:lifecycle                         # the supervisor process lifecycle tests against the built bin
pnpm smoke:claude                           # manual real-runtime run: real model usage
```

Packages: `packages/protocol`, `core`, `runtime-fake`, `runtime-claude`, `supervisor`, `cli`, `desktop`. Examples:
`examples/agents`, `examples/skills`, `examples/mcp`.

### Desktop app

`packages/desktop` is a Tauri 2 app (React in the webview, a Rust socket transport to the supervisor). It needs
Rust 1.85+ (`rustup`) and, on macOS, the Xcode command line tools (`xcode-select --install`); the Tauri CLI comes
from the package's `@tauri-apps/cli` devDependency, so `cargo tauri` is not required.

```bash
pnpm desktop:dev     # Vite on :1420 plus the app window, against the supervisor of ANDO_HOME (default ~/.ando)
pnpm desktop:build   # release bundle (.app and .dmg on macOS) under packages/desktop/src-tauri/target/release/bundle
pnpm test:rust       # Rust unit tests and the supervisor round trip (that one is skipped until `pnpm build` has run)
```
