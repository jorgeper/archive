# Ando command surface (Phase 1, frozen)

This is the complete `ando` command surface of `@ando/cli` 0.1.0, written from `packages/cli/src/program.ts` and
`packages/cli/src/commands/*.ts` and checked against the real `--help` output of every group (`ando --help`,
`ando <group> --help` and the per-command help, run against an empty temporary `ANDO_HOME`). Run `ando help <command>`
or `ando <command> --help` for the same text on your machine.

## Global options

Accepted by every command (commander shows them under "Global Options").

| Option | Meaning |
| --- | --- |
| `--json` | Machine-readable output: one JSON value on stdout, or NDJSON lines for event streams. Spinners, color, banners, prompts and the Ink views are off. |
| `--no-color` | Disable colors (also disabled when `NO_COLOR` is set or stdout/stdin is not a TTY). |
| `--no-autostart` | Do not start the supervisor automatically; a missing supervisor is `E_SERVER_UNAVAILABLE` (exit 6). |
| `--home <path>` | Ando home directory for this command (overrides `ANDO_HOME`; default `~/.ando`). |
| `--request-id <id>` | Idempotency key sent with a mutating command; a retry with the same key returns the stored result instead of running again. |
| `-V, --version` | Print the version. |
| `-h, --help` | Show help. |

Environment: `ANDO_HOME` (home directory), `NO_COLOR`, `ANDO_DEBUG=1` (stack traces for unexpected CLI errors; stacks
kept in the supervisor log). See [`.env.example`](../.env.example) for the rest.

## Commands

`<x>` is required, `[x]` optional. `REF` is an agent name or id.

| Command | What it does |
| --- | --- |
| `ando` | Banner and help (with `--json`: help on stderr, exit 2). |
| `ando init` | Create the Ando home (agents, skills, memory, sessions, config). Idempotent. Does not start the supervisor. |
| `ando server start` | Start the supervisor in the background (no-op when it is already running). |
| `ando server status` | Show the running supervisor (pid, version, protocol, home, live sessions, uptime, max concurrent sessions, default harness, available harnesses); never starts one. |
| `ando server stop [--force]` | Stop the supervisor; refused (`E_BUSY`, exit 4) while session workers are live unless `--force`. With `--force`, busy sessions become `recovery_required` and the others `stopped`. |
| `ando agent create <name> --from <file>` | Create an agent from a YAML definition (its `name` must match NAME or be absent). |
| `ando agent list` | List agents. |
| `ando agent show <ref>` | Show an agent definition. |
| `ando agent update <ref> --from <file>` | Replace an agent definition from YAML (bumps its version; existing sessions keep their snapshot). |
| `ando agent clone <src> <new>` | Copy an agent under a new name and id (memory starts empty; no sessions or history copied). |
| `ando agent delete <ref> [-y\|--yes]` | Archive an agent to `archive/agents/<id>`; sessions and memory are retained. Asks for confirmation on a TTY; scripts need `--yes`. Refused while the agent has a `running`/`waiting_for_input` session. |
| `ando skill add <name> --path <dir> [--replace]` | Register (copy in) a skill directory containing `SKILL.md` under NAME. |
| `ando skill list` | List skills (with sha256). |
| `ando skill show <name>` | Show a skill and its files. |
| `ando skill remove <name>` | Remove a skill (refused with `E_REFERENCED` while an agent references it). |
| `ando mcp add <name> --from <file> [--replace]` | Register an MCP server definition from YAML/JSON (`stdio` command/args/env, or `http` url/headers; secrets only as `from_env` names). |
| `ando mcp list` | List MCP servers. |
| `ando mcp show <name>` | Show an MCP server and whether its env vars are set in the supervisor's environment (never their values). Under `--json` the record carries `env_present` (`{VAR: boolean}`) and, for compatibility, `env_status` (`[{var, set}]`) derived from it. |
| `ando mcp remove <name>` | Remove an MCP server (refused while an agent references it). |
| `ando memory list --agent <ref>` | List an agent's memory entries (key, revision, bytes, updated). |
| `ando memory read <key> --agent <ref>` | Print a memory entry exactly as stored (`--json`: `{entry, content}`). |
| `ando memory write <key> --agent <ref> [--file <file>] [--expected-revision <n>]` | Write a memory entry from `--file` or piped stdin. Overwriting an existing key needs its current revision (`E_CONFLICT` otherwise, with the current revision in the hint). |
| `ando memory search <query> --agent <ref> [--limit <n>]` | Case-insensitive plain-text search (`key:line text`). |
| `ando session create --agent <ref> --task <text> [--workspace <path>] [--harness <h>] [--model <m>] [--effort <e>] [--allow-shared-workspace]` | Create a session (snapshot only; no worker starts until the first send). A relative `--workspace` is resolved against the CLI's current directory before it is sent; the supervisor rejects a non-absolute workspace (`E_VALIDATION`). Without `--workspace` the agent's `workspace.default` (absolute) is used; if the agent has none, `E_VALIDATION` ("agent has no default workspace; pass --workspace"). `--harness` is `claude-code` or `fake` (the latter only when the supervisor has `ANDO_ENABLE_FAKE_RUNTIME=1`). |
| `ando session list` | List sessions (id, agent, state, task, cost, pending, updated). `COST` is the sum of the session's turn costs (`$0.00` when none, `$0.0000` style under a dollar), `PENDING` its pending input requests; both are right-aligned and dim at zero. `--json` rows also carry `cost_usd`, `turn_count`, `pending_inputs` and `last_turn`. |
| `ando session turns <id>` | List the session's turns, oldest first: id, status, started, duration (`…` while active), cost and error. `--json` prints the `TurnRecord[]`. |
| `ando session show <id> [--snapshot]` | Show a session: state and ids, then `configured (snapshot)` (the agent version, skills, MCP servers, disallowed tools and memory access frozen when the session was created; a pinned skill copy whose checksum no longer matches is marked `(modified)` or `(missing)`), then `runtime` (model, tool names, skills, MCP server status and plugins from the latest `runtime.initialized` report, or "not started yet"), then pending inputs and controller. `--snapshot` prints the full frozen definition instead: system prompt, skill checksums and directories, MCP definitions (never env values). Under `--json` the result always carries `snapshot`, `runtime` (null before the first start) and `skill_drift` (pinned copies whose contents differ from the snapshot; empty when all match). |
| `ando session send <id> [message] [--file <file>] [--image <path>]… [--follow]` | Send a message (argument, `--file`, or piped stdin) and start a turn; prints the turn id. `--image` (repeatable) attaches a PNG, JPEG, GIF or WebP of at most 5 MB (at most 10 per message); with images the message may be left out. `E_UNSUPPORTED` when the session's harness takes no images. `--follow` then follows that turn until it ends (NDJSON under `--json`); Ctrl-C stops following and never interrupts the turn. If `max_concurrent_sessions` (default 3) other sessions are running, fails with `E_CAPACITY` (no queue), also when this session's worker is still live. Fails with `E_CONFLICT` while another session writes to the same workspace, unless the session is in `plan` mode or sharing was allowed (`--allow-shared-workspace` at create, or the agent's `workspace.allow_shared`). |
| `ando session observe <id> [--follow] [--after <n>]` | Print the session's events after seq N (default 0; NDJSON under `--json`). `--follow` keeps watching until the current or next turn ends (or right after the replay when the session is stopped, failed or recovery_required); Ctrl-C detaches. Never starts a worker. Human output: one line per event (a turn's start adds the user text, a failed turn its error); runtime warnings (`progress.updated` with a `note`) show as a dim `· <note>` line, and `runtime.initialized` as `runtime ready · model <m> · <n> tools · <k> skills · <p> plugins` (plus `· inherited user settings`). |
| `ando session events <id> [--follow] [--after <n>]` | Alias of `session observe`. |
| `ando events [--follow] [--limit <n>] [--all]` | Recent events across all sessions, oldest first (default 50, `--limit` 1-500; `E_VALIDATION` otherwise). Hides `message.*`, `tool.*`, `progress.updated` and `controller.*` unless `--all`. Human line: `HH:MM:SS agent ses_… ` then the usual event line (the agent name comes from `session.list`, `?` when unknown). `--follow` then streams live events and changes until Ctrl-C (exit 0), printing changes as a dim `· agent librarian updated`. Under `--json`: NDJSON, one `AndoEvent` per line and `{"change": {…}}` lines for changes. Never starts a worker. |
| `ando session attach <id>` | Attach interactively (needs a TTY; `E_VALIDATION`, exit 5, otherwise): live log, input cards and a composer. Takes the session's controller lease. |
| `ando attach <id>` | Alias of `session attach`. |
| `ando ui` | Terminal UI (needs a TTY; `--json` refused): sessions board, agents, inbox, skills, MCP and server tabs with a live event ticker; action menus, an action bar, a Ctrl-K palette, forms, mouse, and a `:` command line. `q` quits; sessions keep running. How it works: [`ando ui`](#ando-ui). |
| `ando session interrupt <id>` | Interrupt the running turn (the session stays live). Best effort: `E_STATE` if the turn already ended. |
| `ando session stop <id>` | Stop the session's worker (interrupting a running turn first); resume later. |
| `ando session resume <id>` | Start a worker for a created, stopped, interrupted, failed or recovery_required session without sending anything (no prompt is sent). No capacity check: the limit counts sessions with a running turn, so a resumed idle session takes no slot until it sends. |
| `ando session complete <id>` | Mark the session's task completed (refused while running). |
| `ando session reopen <id>` | Mark the session's task open again. |
| `ando session delete <id> [-y\|--yes]` | Delete the session's Ando records and `sessions/<id>` directory; prints what is retained (workspace files, the provider transcript under `~/.claude/projects`). Confirmation as for `agent delete`; refused while busy. |
| `ando input list [--session <id>] [--status <status>]` | List input requests (all kinds); status is `pending`, `resolved` or `invalidated`. |
| `ando input show <req>` | Show an input request and its full prompt. |
| `ando input respond <req> (--text <text> \| --answers <json> \| --file <file>)` | Answer a question request: `--text` for a single question (an option label, matched case-insensitively, or free text); `--answers`/`--file` JSON object keyed by question text for several. |
| `ando approval list [--session <id>] [--status <status>]` | List permission requests (pending by default). |
| `ando approval respond <req> (--allow \| --deny) [--message <text>] [--remember]` | Allow or deny a tool permission request. `--remember` passes back the runtime's session-scoped permission suggestions, if any. |
| `ando auth status [--harness claude-code\|fake]` | Report the credential source, account, plan and expiry the runtime will use (default harness from `config.yaml`). Starts the supervisor if needed; runs no inference. |
| `ando auth setup` | Explain the two ways to authenticate (no login flow; no network). |
| `ando help [command]` | Help for a command. |

Notes:

- Every command except `init`, `auth setup`, `help` and `server status`/`server stop` (which never autostart) connects
  to the supervisor and starts it if needed.
- The originally planned `ando approval respond REQUEST_ID --allow|--deny` and `ando input respond REQUEST_ID --text` are
  implemented as listed. Structured multi-question answers use `--answers`/`--file` JSON.
- `server stop --force` help text says the sessions "are marked stopped"; the code marks busy sessions
  `recovery_required` and idle ones `stopped` (see [architecture](architecture.md#supervisor-lifecycle-lock-pid-ready)).

## Output contract

- Results go to stdout; warnings, info and errors go to stderr only, so `--json` stdout always parses.
- `--json`: one JSON value per command; `session observe`/`events` and `session send --follow` print NDJSON (one
  `AndoEvent` per line, contiguous `seq`); `ando events` prints NDJSON too, with `{"change": …}` lines for changes. `attach` refuses `--json` / non-TTY.
- Errors: human mode prints `error[CODE]: message` and, when known, `hint: …` on stderr. With `--json`, stderr gets one
  line `{"error":{"code":"E_…","message":"…","details":{…}}}` and stdout stays empty.
- Unknown commands and options, missing arguments and bad choices print usage on stderr and exit 2.

## Exit codes

From `ErrorCodes` in `packages/protocol/src/errors.ts` (plus commander usage errors):

| Exit | Codes | Typical cause |
| --- | --- | --- |
| 0 | — | Success (also `--help`, `--version`). |
| 1 | `E_INTERNAL` | Unexpected error (stack with `ANDO_DEBUG=1`). |
| 2 | — | Usage error: unknown command/option, missing argument, bare `ando --json`. |
| 3 | `E_NOT_FOUND` | Unknown agent, session, skill, MCP server, memory key, input request, file, or IPC method. |
| 4 | `E_CONFLICT`, `E_BUSY`, `E_CAPACITY`, `E_CONTROLLER_HELD`, `E_REFERENCED` | Name/revision/idempotency conflict, shared workspace, supervisor already running; a turn is active; concurrency limit reached (no queue); another client controls the session; resource still referenced by an agent. |
| 5 | `E_VALIDATION`, `E_STATE`, `E_CONFIRMATION_REQUIRED`, `E_UNSUPPORTED` | Invalid input or definition (including missing MCP env vars at start); action not allowed in the current state (e.g. interrupt when idle); `--yes` needed; unknown harness or unsupported capability. |
| 6 | `E_SERVER_UNAVAILABLE`, `E_PROTOCOL_VERSION` | Supervisor not running (`--no-autostart`), failed to start, or connection lost; CLI and supervisor speak different protocol versions. |
| 7 | `E_AUTH_REQUIRED` | Raised when a worker has to start (a send to a session without a live worker, or `session resume`) and the Claude runtime is not logged in while `ANTHROPIC_API_KEY` is unset. The hint is the login instructions (`details.instructions`); the session keeps its state. |
| 8 | `E_RUNTIME` | The Claude worker could not start, did not become ready in 30 s, or exited during start. |

## Attach keys and slash commands

From `packages/cli/src/ui/attach/*` and `packages/cli/src/commands/attach.ts`. The view shows the last 50 events, then
live activity; a card for the oldest pending input request; the composer (`›`); and a footer with state, model and
pending count. `/help` prints this list inside attach.

| Input | Effect |
| --- | --- |
| `/detach`, Ctrl-C, Ctrl-D, stdin EOF | Leave; the session keeps running and the controller lease is released. |
| `/interrupt` | Interrupt the running turn. |
| `/stop` | Stop the session; asks `stop the session? (y/N)` (only `y`/`Y` stops). |
| `/help` | Show commands and keys. Any other `/word` also shows help. |
| `//text` | Send the message `/text` (escape for a message that starts with `/`). |
| Enter (composer) | Send the message. While a turn is running, messages are refused (`busy; /interrupt to cancel`) and the text is kept; slash commands still work. |
| Tab | Switch the keyboard between the input card and the composer (a new card takes focus). |
| Permission card: `a` / `d` / `r` / `m` | Allow / deny / allow and remember / deny with a message (Enter sends, Esc cancels). |
| Question card: ↑/↓, space, Enter, `o` | Move, toggle (multi-select), confirm, answer with free text (Esc goes back). Multi-question requests are answered one question at a time. |

An `auth` request card (not produced by the Claude runtime in Phase 1) only shows instructions: sign in outside Ando,
then `ando auth status`.

While a client is attached, it holds the session's controller lease: another `attach` fails with `E_CONTROLLER_HELD`
(exit 4) naming the holder, and `session send` / `approval respond` / `input respond` from other clients are refused
until it detaches (the holding connection itself may send without a `lease_id`). `observe` always works.

## `ando ui`

From `packages/cli/src/commands/ui.ts` and `packages/cli/src/ui/tui/*`. The TUI is a supervisor client like the CLI: it
shows what the supervisor reports and calls the same methods; it contains no business logic.

**Entry and exit.** `ando ui` needs an interactive terminal. Without one, or with `--json`, it fails with
`E_VALIDATION` ("ui needs an interactive terminal", exit 5). It connects (starting the supervisor unless
`--no-autostart`) and loads every list; a failure there, including an older supervisor (`E_PROTOCOL_VERSION`), is
reported like any CLI error. It runs on the terminal's alternate screen and needs at least 80 columns by 24 rows
(smaller shows `ando ui needs at least 80×24 (now CxR)` until resized; only `q` and Ctrl-C act then). Ctrl-C always
quits; `q` quits at the top level (the action bar shows `[q]uit`). Quitting releases the TUI's lease and never
interrupts or stops a session, and the shell then prints `ui closed; sessions keep running`.

**Select, Enter, pick.** There is nothing to memorise. Move to a thing (arrows, or click it), press Enter (or click it
again) and pick what to do from its menu. The action bar at the bottom always shows the main actions for what is
selected, and Ctrl-K opens a palette with every action that applies now. Letters still work as shortcuts, but every
letter is shown next to its menu item or bar button, and none is the only way to reach an action. `Tab` visits exactly
three places, in a loop: the header (`←`/`→` switch tabs, Enter or `↓` drops into the list), the list pane, the detail
pane, and back to the header. The bar is not a stop; it reads what Enter does where you are.

**Screen regions.** Top to bottom: the header (the `ando` wordmark, the six tabs with the active one highlighted, the
Inbox count when non-zero, and `N running · M waiting · $cost`, the waiting count in amber when non-zero); the body (a
sidebar list on a tinted background and a detail pane, 30 columns wide below 120 columns and 40% from there; the
Server tab uses the full width); the ticker (the newest events across all sessions, `HH:MM:SS agent ses_… line`, each
agent name in its own muted colour), which the results drawer replaces while open; and the action bar. Messages appear
as toasts at the top right: successes fade after 4 s, errors stay until the next action, Esc or a click.

### Vocabulary

The same inputs mean the same thing everywhere:

| Input | Meaning |
| --- | --- |
| `↑`/`↓`, wheel | Move the selection in the focused list, menu or palette; scroll a log or the drawer. In a list, `k`/`j` also move, PgUp/PgDn move 10 rows, Home/End go to the first/last row. |
| `←`/`→` | With the header focused, switch to the previous/next tab (wrapping); on a permission card, move between its buttons; in a select field, change the choice. |
| `Tab` / `Shift-Tab` | Cycle the focus header → list pane → detail → header (the Server tab has no list: header → detail; disconnected: header → list). The header shows `›` before the active tab while it has the focus. |
| `Enter`, click | Activate: in the header, drop into the list (`↓` does too); on a list row, open its action menu; on a menu item, run it; click a bar button to run it. |
| `Esc` | Back: close the menu, palette, form or drawer; leave the detail for the sidebar; dismiss an error toast. |
| Right-click | On a list row, open its menu; anywhere while a menu or the palette is open, close it. |
| `Ctrl-K`, or `/` outside a text input | Open the palette. |
| `?` | Help: the palette filtered to the actions that have a key, each row showing it. |
| `:` | The command line, the expert path to any `ando` command (below). |
| `1`-`6`, `]` / `[`, `←`/`→` (header), click a tab | Switch tab: Sessions, Agents, Inbox, Skills, MCP, Server (`]`/`[` wrap around). |
| `Ctrl-C` | Quit, always. `q` quits only from the header, the sidebar or the Server detail, with nothing open. |
| Typing in the composer | Unchanged from attach; `/` there starts a slash command. |

In a list, a single click selects; Enter, a double-click or a click on the already-selected row activates. Letter
shortcuts act only while the header, the sidebar, a menu, the palette or the Server detail has the keyboard, never while
another detail does (there the composer owns typing and the cards own their keys).

### The action bar

The bottom row is a context strip, not a place the focus goes. It starts with a dim hint that says what Enter does where
the focus is (`←→ tabs  ⏎ list` in the header, `⏎ detail` there on the Server tab and `⏎ card` while disconnected;
`⏎ menu` on a list row, the Server detail or the Disconnected card; nothing while a composer owns the keys), then up to six buttons for the current context, then `[^K more]` (opens the palette) and `[q]uit`. Each
button's shortcut letter is underlined (`[Interrupt turn]` with the `I` underlined; without colour the letter is written
first and a destructive button ends in `!`: `[i Interrupt turn]`, `[x Stop session !]`). Destructive buttons are red; a button that cannot run now is dim (its menu row says why).
Click a button or press its letter. While a menu, palette, form or drawer is open the bar shows
that overlay's keys instead (`↑↓ choose  Enter run  Esc close`).

| Where | Bar buttons |
| --- | --- |
| Sessions | Open, Send a message, Interrupt turn, Stop session, New agent, New session (and Answer pending input first when the selected session waits for you) |
| Agents | New agent, New session with this agent, Edit in `$EDITOR`, Clone, Delete agent |
| Inbox | Answer, Open session |
| Skills / MCP | Add, Remove |
| Server | Refresh, Stop supervisor |
| Disconnected | Reconnect, Start supervisor |

### The action menu

Enter (or a click on the selected row) opens a menu beside the row with everything that applies to it; Enter on a detail
with no input of its own (Server, Skills, MCP) opens the same menu over the detail. Each row shows its shortcut on the
right; a disabled row is dim and shows its reason when highlighted. `↑`/`↓` or the wheel move, Enter or a click runs,
Esc, a right-click or a click outside closes. Destructive items (stop, delete, remove, stop supervisor; marked `!` without colour) ask first,
inside the menu when they run from one ("Stop librarian's session? [Enter] yes [Esc] no"). The screen behind a menu is
dimmed; the selected row stays bright.

What the menus hold, by tab:

- **Sessions:** Open, Send a message, Interrupt turn, Stop session, Resume, Complete task, Reopen task, Show info,
  Copy session id (to the clipboard through the terminal's OSC 52; where the terminal does not support it, the toast
  shows the id), Delete session, New session, New agent; Answer pending input while the session waits for you.
- **Agents:** Open, New agent, New session with this agent, Edit in `$EDITOR`, Clone, Delete agent, Read memory key,
  Write memory, Search memory.
- **Inbox:** Answer, Open session. **Skills:** Open, Add skill, Remove skill. **MCP:** Open, Add MCP server, Remove
  MCP server. Open gives the detail the keyboard.
- **Server:** Refresh, Stop supervisor (the ui then shows the Disconnected card).

### The palette

Ctrl-K (or `/` wherever no text input has the keyboard: the header, the sidebar, the Server, Skills or MCP detail) opens a
centred
palette: a filter line and the actions that apply to the current selection plus the global ones, each labelled with
its group and target ("Stop session · librarian · file my notes"). Typing filters by fuzzy match on the label only
(the group and target are shown, not matched). It also lists one "Go to session · …" and "Go to agent · …" entry per session, agent and pending input, which
select that item on its tab, so any item is two steps away. With an empty filter the last 20 actions you chose come
first. A filter that starts with `:` or matches no action offers "Run CLI command: <text>", which hands the text to the
`:` line (a command the ui refuses shows its reason there instead). Enter runs, Esc closes. `?` opens the same palette
filtered to the actions with a key: that is the help.

### Forms

Anything that needs arguments opens a form in the detail pane: labelled fields, the focused one highlighted, and a
button row (`[ Create ]  [ Cancel ]`); the bar shows `Tab next  Enter next/submit  Esc cancel`. Tab / Shift-Tab move
across fields and buttons; Enter moves to the next field and submits on the last field or a button; Ctrl-J inserts a
newline in multi-line fields; Esc cancels. Fields are text, select (`←`/`→` or Space change the choice), path (`~` is
your home directory; relative paths resolve against the directory `ando ui` started in; a missing directory is
flagged inline), key/value rows (`KEY = ENV_VAR` for `mcp add`; Enter on the last row adds one, Backspace on an empty
key removes it), yes/no rows, and chips (below). Errors from the supervisor show under the buttons in red and keep what
you typed. Every button and field is clickable. A form taller than the pane scrolls with the focus: the fields are
windowed around the focused one so the buttons and the error line always show, and an unfocused chips field is one
line (`skills    2 of 18 · note-taking, ios-development`).

Forms in the ui: New session (agent, task, workspace, model), New agent (the launcher), Clone (new name), Write memory
(key, content or a file), Search memory (query, limit; results open in the drawer), Add skill (name, path, replace),
Add MCP server (name, type, then command, args and env for `stdio` or url and headers for `http`, replace).

### The launcher

**New agent** (on the Sessions and Agents tabs) creates an agent equipped for a task and, by default, starts its first
session, in one form: `task` (multi-line, required), `name` (suggested from the task; editable), `from` (`blank` or
`copy <agent>`: copying pre-fills model, skills, MCP servers and memory), `model`, `skills` and `mcp` (chips from the
library: `←`/`→` move, Space or a click toggles one, typing filters), `workspace` (must exist; needed to start) and
`memory` (off, read-only, read-write). `[ Create and start ]` runs `agent create` then `session create` with the task
and selects the new session on the board; `[ Create only ]` stops after the agent. New session with an existing agent
keeps the lighter New session form.

### The sessions board

The Sessions list is a board of agents at work. Each row has two lines: the state glyph, agent name, task and cost,
then what the session is doing right now: `needs you · permission: Bash rm -rf` (amber), `⚙ Read notes/x.md · 1m31s`
(the current tool and the turn's elapsed time), `idle · last turn 14m ago`, or `failed · worker exit` (red). Below 30
terminal rows each row is one line with the activity appended. Rows sort needs-you first, then running, idle, failed,
and completed (hidden until Toggle completed sessions, `h`); within a group, the most recent event first.

Glyphs: `●` running, `◐` waiting for input, `○` idle or created, `■` stopped or interrupted, `✕` failed or
recovery_required, `✓` task completed (whatever the execution state).

### The session view

Open on a session (Enter, then Open; or `o`) gives the detail the keyboard: the header row (id, agent, state with a
spinner and the elapsed time while a turn runs, model, cost, pending count), a progress ribbon under it (animated in
the brand colours while a turn runs, a static dim line otherwise), the live log, the oldest pending input as a card,
and the composer (`›`) with a clickable ` ⏎ ` at its end.

| Input | Effect |
| --- | --- |
| Enter (composer) | Send the message. Refused with `busy; /interrupt to cancel` while a turn runs; the text is kept. |
| `/detach`, `/interrupt`, `/stop`, `/help`, `//text` | As in attach: back to the list, interrupt, stop (`y/N`), the short key list, send `/text`. |
| Tab | Switch the keyboard between the input card and the composer; with no card, on to the header. |
| Esc | Cancel a card's text sub-mode first, then leave the view for the sidebar. |
| PgUp / PgDn, wheel | Scroll the log (a page; the wheel three lines a notch, one with Shift); new events show `↓ n new`. |
| End, `G` | Follow the live end of the log. |
| Ctrl-U / Ctrl-D | Scroll half a page up / down. |
| `I` | Open or close the info view (what `session show` prints, plus the turns). |
| Permission card `a` / `d` / `r` / `m`, or the buttons | Allow / deny / allow and remember / deny with a message. The card also shows `[ Allow ]  [ Allow always ]  [ Deny ]` buttons: click one, or `←`/`→` then Enter (ui only; attach keeps the letters). |
| Question card `↑`/`↓`, space, Enter, `o`, or `[ Answer ]` | Move, toggle (multi-select), confirm, answer in free text (Esc goes back). |

`G`, `I` and Ctrl-U/D act only when the composer cannot take the text (a card has the keyboard, or the composer is
disabled by a running turn and empty); with an enabled composer those characters type. While another client holds the
session's lease, the view is read-only (`controlled by <client> since <time>`). Selecting a session follows it live
without taking a lease.

Other details: the Agents detail lists the agent's memory keys (`↑`/`↓`, Enter reads one, Esc goes back); the Inbox
detail is the request's card, answered as in the session view; the Skills detail shows files and referencing agents;
the MCP detail shows the definition and which env vars are set in the supervisor's environment (never values); the
Server detail shows pid, version, protocol, home, live sessions, uptime, config rows, harnesses and auth status.
Edit in `$EDITOR` hands the terminal to your editor and validates what comes back (no `$EDITOR` says how to set one).

### Mouse

On a terminal the ui turns on SGR mouse reporting; `ANDO_NO_MOUSE=1` (or `true`, `yes`) turns it off. Every keyboard path works either
way. What the mouse does:

- **Click:** selects a list row (a click on the already-selected row opens its menu); switches a tab; runs a menu item,
  palette row, form button or bar button (`[^K more]` opens the palette); focuses a form field or the detail; toggles
  a chip; answers a card through its buttons (`[ Allow ]`
  `[ Allow always ]` `[ Deny ]`, `[ Answer ]`); sends from the composer's ` ⏎ `; selects a ticker line's session; and
  runs the Disconnected card's buttons. A click outside an open menu or the palette closes it; a click outside a form
  does nothing.
- **Double-click:** on a list row opens its menu; on a chip toggles it twice (each click counts).
- **Right-click:** on a list row opens its menu; while a menu or the palette is open, closes it.
- **Wheel:** moves a list's selection one row per notch; scrolls the log or the drawer three lines per notch (one with
  Shift).

There is no drag and no text selection inside the ui: Shift-click and drag (Option-click in iTerm2) uses the terminal's
own selection. Terminals of record: iTerm2, and one of Ghostty, Kitty or WezTerm; Terminal.app and tmux are best
effort.

### Where is `ando X` in the ui

Every CLI command is reachable from the ui as an action (in a menu, the bar and the palette), a view (a tab or detail
showing the same data), the `:` runner (for flags no form exposes), or is refused. The table is
`packages/cli/src/ui/tui/actions/parity.ts`; `tui-parity.test.ts` fails the build when a CLI command is missing from
it, names an action the registry lacks, or is refused without a reason.

| CLI | In the ui |
| --- | --- |
| `agent create` | New agent (the launcher) |
| `agent list` / `show` | Agents tab / detail |
| `agent update` | Edit in `$EDITOR` |
| `agent clone` / `delete` | Clone (form: new name) / Delete agent (asks first) |
| `attach`, `session attach` | refused: the session view is the attach |
| `auth status` | Server detail, auth section; `auth setup` through the `:` line |
| `events` | the ticker; `events --follow` refused; other flag combinations through the `:` line |
| `init` | refused |
| `input list` / `show`, `approval list` | Inbox tab / detail |
| `input respond`, `approval respond` | Answer (Inbox), Answer pending input (Sessions), or the card's buttons in the session view |
| `mcp add` / `remove` | Add MCP server (form) / Remove MCP server (asks first) |
| `mcp list` / `show` | MCP tab / detail |
| `memory list` / `read` | Agents detail, memory list; Read memory key opens an entry in the drawer |
| `memory write` | Write memory (form: key, content or a file; no `--file` needed) |
| `memory search` | Search memory (form: query) → results drawer |
| `server start` | the Disconnected card's `[ Start supervisor ]` |
| `server status` / `stop` | Server tab / Stop supervisor (asks first; the ui then shows the Disconnected card) |
| `session create` | New session (form on an existing agent) or New agent (the launcher) |
| `session list` / `show` / `turns` / `observe` | Sessions tab, Show info, the log, the live session view |
| `session send` / `delete` | Send a message (the composer) / Delete session (asks first) |
| `session interrupt` / `stop` / `resume` / `complete` / `reopen` | Interrupt turn / Stop session (asks first) / Resume / Complete task / Reopen task |
| `skill add` / `remove` | Add skill (form) / Remove skill (asks first) |
| `skill list` / `show` | Skills tab / detail |
| `ui` | refused |

### The `:` command line

The expert path, for flags the forms do not expose (`--json`, `--limit`, ...). `:` (from the header, the sidebar or the
Server detail), the palette's Run CLI command row, or a palette filter starting with `:` opens a one-line prompt
in the bottom row with a dim `ando` prefix. Type any `ando` command without the `ando` (a leading `ando` is accepted),
for example `:agent list` or `:session show ses_…`. Single quotes are literal; double quotes allow `\"` and `\\`;
unterminated quotes are `E_VALIDATION`. Enter runs it through the real CLI program in-process over the TUI's own
connection; Esc closes the line. `↑`/`↓` recall history (newest first, the last 50 lines, kept while the TUI runs).

Output appears in a results drawer that replaces the ticker (at most 40% of the body, never fewer rows than the
ticker); PgUp/PgDn or the wheel scroll it, Esc closes it. A toast shows the status: `exit 0`, or `error[CODE]` for a
failure (for example `error[E_NOT_FOUND]`); while a command runs the bar shows `running: <line>` (dim). A command that
changes data (`:agent create`, `:session stop` ...) reloads the lists and the selected detail. Output is coloured even
though it is not a TTY; `--json` is honoured per command.

`:session send` shares the TUI's controller lease: when the TUI holds the lease of that session, the command goes out
under it instead of being refused as another client's send.

Refused inside the ui (nothing runs; an error toast gives the reason, and the palette's CLI row shows it before you
run it):

| Command | Reason |
| --- | --- |
| `ui` | `ui` is already running |
| `attach`, `session attach` | `attach` needs the terminal; the session view is already live |
| `init` | `init` is not available inside the ui |
| `server stop` | `server stop` would disconnect the ui; use S on the Server tab |
| `events --follow`, `session observe\|events\|send --follow` | `--follow` needs the terminal; the ui already streams events |
| `memory write` without `--file` | `memory write` needs --file inside the ui (no stdin); the Write memory form has no such limit |

Global options (`--json`, `--home <p>`, ...) at any position are skipped when matching.

### Leases, connection loss and recovery

The TUI holds a controller lease only on demand: it acquires one for the selected session on the first send or
response, and releases it when the selection moves to another session, when you leave the Sessions and Inbox tabs, on
quit, and on disconnect. At most one lease is held at a time.

When the connection drops while a supervisor is still running, the card shows `reconnecting… attempt N` behind a
pulsing dot and the TUI reconnects by itself and resubscribes. When no supervisor is running (including a failed first
probe), the body is replaced by the Disconnected card: `supervisor not running`, the reason, and the buttons
`[ Reconnect ]  [ Start supervisor ]  [ Quit ]` (also in the action bar under it, as `r`, `s` and `q`). The TUI never
starts a supervisor without you asking: Reconnect (`r`) retries the connection and starts a supervisor only when
autostart is on (not under `--no-autostart`); Start supervisor (`s`) always starts one and reconnects, which is the
ui's `ando server start`. An open menu, palette, form, `:` line, drawer or detail focus is dropped when the connection
is lost; `q` still quits.

## The desktop app

From `packages/desktop` (Tauri 2; React in the webview, a thin Rust layer for the socket and the OS).
The app is a supervisor client like the CLI and the TUI: it shows what the supervisor reports and calls the same
methods (plus the four Phase 3 ones, see [architecture.md](architecture.md#ipc-supervisor-socket-protocol)); it
contains no business logic. The TUI (`ando ui`) is parked; this app replaces it.

**Entry.** From a checkout, `pnpm desktop:dev` opens the app window (Vite on port 1420 plus the Tauri window); run
`pnpm build` first. `pnpm desktop:build` makes the unsigned `.app` and `.dmg` under
`packages/desktop/src-tauri/target/release/bundle` (no signing, notarisation or updater this phase). The app opens
the Ando home of `ANDO_HOME` (else `~/.ando`), unless Server › App › Ando home names another one (kept in the app's
settings). It connects to that home's running supervisor; when none runs, it
starts one and connects. Closing the window never interrupts or stops a session.

**Prerequisite.** Prerequisite: the ando CLI on your login shell's PATH; the app runs "ando server start" there.
The app runs `$SHELL -l -c "ando server start"` (`/bin/zsh` when `SHELL` is unset) with `ANDO_HOME` set to the
app's home, so the supervisor sees the `PATH`, API keys and MCP `from_env` secrets a terminal would. It is a login
shell, not an interactive one: a `PATH` line that lives only in `~/.zshrc` is not seen (put it in `~/.zprofile`).
When the start fails because `ando` is not found, the Disconnected view shows the prerequisite line above.

**The screen.** Top to bottom: the top bar (the `ando` wordmark; the eight tabs Overview, Sessions, Agents, Inbox,
Skills, MCP, Memory, Server, with the pending count on Inbox while non-zero; `N running · M need you · K agents ·
$X today`, the running and need-you counts in their state colours while non-zero; the connection badge; the theme
switcher `◐`; and `⌘K`), the tab's body, and the bottom strip (up to five keys for the current tab, then `right-click menu ·
⌘K everything`, and on the right `supervisor vX · <home> · N clients`). Messages appear as toasts. The connection
badge reads `● connected`, `○ connecting…`, `○ starting supervisor…`, `○ reconnecting… N` or `○ supervisor not
running` (its tooltip is the reason).

### Vocabulary

| Input | Meaning |
| --- | --- |
| Click | Select a row (or run a button). On the Overview, a Live activity row opens its session. |
| Double-click, `Enter` | Open: a session in the Sessions tab, an agent, a request in the Inbox, an entry. |
| Right-click, or `⋯` on a row | The row's menu: grouped actions, each with its key; a disabled item is dim with its reason; destructive items are red and ask inline (`Stop librarian's session?  [Enter] yes  [Esc] no`). |
| `⌘K` (or the `⌘K` button) | The palette: every action that applies now, those of the current tab (on the Overview, its session and agent actions) plus the global ones (a disabled one shows why), then `Go to session · …`, `Go to agent · …` and `Go to request · …` entries; fuzzy filter, `↑`/`↓`, `Enter`; the entries you chose recently come first. |
| `Esc` | Close the open menu, palette, form, confirm or theme switcher; with none open, back to the list. |
| `/` | Focus the filter box (Sessions and Agents tabs). |
| Single letters | Run the selected row's action (below); never while you type in a field. |

In a text field the `⌘` keys still work (`⌘K`, `⌘S`, …), except that `⌘⌫` and `⌘⌦` stay the field's own editing keys
and nothing destructive or asking first runs from a field. A confirm line takes the focus on its `[Enter] yes`;
`Enter` typed in a field never answers it, and `Esc` says no from anywhere.

There are no action buttons on list rows. The one exception is the Overview's Needs you rows: `Allow` and `Deny` for
a permission, `Answer` for a question (which opens the session's card on the Sessions tab). Forms open as sheets;
the agent and config forms are inline with `Save` and `⌘S`. Selecting another agent while the agent form has unsaved
edits asks `Discard unsaved changes?` first.

Keys (`⌘` is Ctrl on Windows and Linux; menus, the palette and the strip print the platform's glyphs):

| Key | Action |
| --- | --- |
| `⌘K` | Palette (Everything…) |
| `⌘T` | Theme… |
| `⌘1` … `⌘8` | Go to Overview, Sessions, Agents, Inbox, Skills, MCP, Memory, Server |
| `⌘N` | New: session (Sessions, Overview), skill, MCP server or memory entry, by tab |
| `⌘⇧N` | New agent (the Overview and the Agents tab) |
| `⌘S` | Save the agent form or the config form |
| `⌘I` | Show info (the session inspector) |
| `⌘⌫` | Delete session… / Delete agent… (asks first; not from a text field, where it deletes to the line start) |
| `⌘F` | Search memory (Memory tab) |
| `⌘R` | Refresh (Server tab) |
| `⌘.` | Pause / resume Live activity (Overview) |
| `Enter`, `Esc`, `/` | Open, back, filter (above) |
| Sessions | `a` answer pending input, `s` send a message, `i` interrupt turn, `x` stop session, `r` resume, `c` complete task, `p` reopen task, `g` go to agent, `y` copy session id |
| Agents | `n` new session with this agent, `e` open YAML in editor, `C` clone |
| Inbox | `a` allow (or answer a question), `A` allow always, `d` deny, `m` deny with message…, `o` open session |
| Disconnected | `s` start supervisor, `r` reconnect |

The native menu bar has `Ando › Preferences… (⌘,)`, which opens the Server tab's App section, and `View › Command
palette (⌘K)`; `Edit` has the standard items so copy and paste work in fields.

### The agent's text

The log draws the agent's messages as Markdown (GFM): headings, lists and task lists, tables, fenced code with its
language tag, code spans, emphasis, strikethrough, blockquotes, rules. Nothing is injected as HTML (HTML in the text
shows as text), links do not navigate, images show their alt text, and the agent's own line breaks stay where it put
them. Server tab › App › `Markdown style` picks the look, remembered with the app's settings: `Terminal (like Claude
Code)` (the default: plain bold headings, code spans and links in the accent colour, a bordered table with centred
headers, `-` bullets, `[x]` task boxes, italic blockquotes, a link's destination as its tooltip) or `Document` (`#`
before headings, code chips, a ruled table, `☑` boxes, a link's destination after it). Code blocks are not
syntax-highlighted.

### The composer and slash commands

Enter sends, Shift-Enter is a newline; while a turn runs a message is kept with `busy; /interrupt to cancel`. Typing
`/` opens a command menu above the box: the composer's own commands first (`/interrupt` cancel the running turn,
`/stop` stop the session, asks first, `/help` the list as a toast), then the runtime's own commands as the session's
worker advertised them (`session.show` › `runtime.slash_commands`: for Claude Code `/compact`, `/clear`, every skill
and plugin command, minus the ones bound to a terminal and the internal `/__…` ones). The session's pinned skills
come first under their short names, labelled `skill` (`/note-taking`; the runtime knows them as
`/ando-ses-<id>:note-taking` through the session plugin, and the full name is what gets sent). The list narrows as you type; ↑/↓ move, Tab or Enter
completes the highlighted entry as `/name ` (Enter again sends it; Enter on a command typed out in full runs it), a
click completes too, Esc closes the menu and keeps the text. Any `/command` that is not the composer's own is sent to
the agent as a message, so the runtime runs it and its output (Claude Code's `local_command_output`) shows in the log
as the agent's text. `//text` sends `/text` verbatim. Before the worker's first turn the runtime list is empty, so
the menu offers the composer's three only; the command still goes through.

### Themes

Ten themes, each in Dark and Light: Ayu, Catppuccin, Dracula, GitHub, Gruvbox, Monokai, Nord, One Dark, Solarized,
Tokyo Night. `◐` in the top bar (or `⌘T`) opens the switcher: hovering a choice previews it, a click keeps it, and
`System` follows the OS's light or dark setting. The default is Gruvbox dark; the choice is remembered. Every colour
comes from the active theme; colour means state (green running, yellow needs you, red failed) and the `ando`
wordmark keeps its rainbow in every theme. Motion appears only while something happens (the session ribbon while a
turn runs, a pulsing dot while running, a glowing dot while waiting). When the OS asks for reduced motion (macOS:
System Settings › Accessibility › Display › Reduce motion) every animation stops and a running session's ribbon is a
solid running-colour line.

### Notifications, badge and tray

When a session asks for something (`input.requested`) while the app window is not focused, the app posts a native
notification `<agent> needs you` with what is asked. Server tab › App › `Notifications when something needs you`
turns them off (on by default). On macOS the dock badge and the tray title show the needs-you count (none at zero).
The tray icon's menu has `Open Ando` and `Quit`.

### Editing an agent's YAML

`Open YAML in editor` (`e`, the agent header, the agent menu, the YAML sub-tab's `Open in editor`) writes the
definition to a temporary copy and opens it with `$VISUAL`, else `$EDITOR`, else the OS default app for `.yaml`.
These variables come from the app's own environment: `pnpm desktop:dev` from a terminal passes yours, an app started
from Finder usually has neither and uses the default app. A terminal editor (`vi`, `vim`, `nvim`, `nano`, `emacs`,
`micro`, `hx`/`helix`, `pico`, `ed`) has no terminal to run in from the app, so the copy opens in the default app
instead, with the toast `opened with the default app: <cmd> needs a terminal`; set `VISUAL` to a GUI editor
(`code --wait`, `subl -w`, `emacsclient -c`) to use it. Any editor that saves the file in place works. The app
watches the copy: a save that does not validate is an error toast and the watch goes on; the first valid save is sent as
`agent.update` (toast `updated <name> from the editor`) and ends the watch, as saving the agent form or a newer
version of the agent does. The form itself carries every field it does not show through a save unchanged.

### Config and older supervisors

Server tab › Config edits `config.yaml` through the supervisor (default harness, max concurrent sessions, worker idle
timeout). The supervisor reads the file only at start, so a save shows `restart to apply` beside `Restart supervisor`
(refused while sessions run, as `ando server stop` is). A supervisor older than the app lacks `cost.summary`,
`config.show`, `config.update` and `server.log`: the Cost sub-tab and today's cost, the Config form and the Log tail are
disabled one by one with the `E_PROTOCOL_VERSION` reason and a `Restart supervisor` button; everything else works.

### Leases, connection loss and recovery

The app takes the controller lease for a session when you send or answer on the Sessions tab and keeps it while
that session stays selected there; an answer from the Overview or the Inbox borrows the lease for that answer only.
Selecting another session, or leaving the Sessions and Inbox tabs, releases it. A session another client controls is
read-only: the composer shows `controlled by <client> since <time>`.

When the connection drops while a supervisor is still running, the badge shows `○ reconnecting… N` and the app
reconnects (0.5, 1, 2, 4, 8 s) and resubscribes. When none is running the body is replaced by `Not connected to the
supervisor`, the reason (`supervisor not running`) and `Start supervisor` / `Reconnect`; the Server tab stays
reachable. The app starts a supervisor only at launch (when none runs), from `Start supervisor`, from `Restart
supervisor`, and when Server › App › `Use this home` switches to a home whose supervisor is not running.

### Where is `ando X` in the desktop app

Every CLI command is an action (in a row menu, the palette, a key and, for some, the strip or a button), a view (a
tab or detail showing the same data), or refused with a reason. The table is
`packages/desktop/src/actions/parity.ts` (`PARITY`, in its order); `test/parity.test.ts` fails the build when a CLI
command is missing from it or names an action the registry lacks, and `test/e2e-smoke.test.tsx` checks this table
against it.

| CLI command | Kind | Where / action / reason |
| --- | --- | --- |
| `agent create` | action | New agent (`⌘⇧N`): the launcher, from `+ New agent` or the palette on the Overview and the Agents tab |
| `agent list` | view | Agents tab |
| `agent show` | view | Agents detail (the form) |
| `agent update` | action | Save (`⌘S`) on the agent form; also Open YAML in editor |
| `agent clone` | action | Clone (`C`): agent header and menu (form: new name) |
| `agent delete` | action | Delete agent… (`⌘⌫`): agent menu (asks first) |
| `attach` | refused | the session detail is the live view; nothing to attach |
| `session attach` | refused | the session detail is the live view; nothing to attach |
| `auth status` | view | Server tab, auth section |
| `auth setup` | view | Server tab, auth section (the instructions) |
| `events` | view | Overview, Live activity (filters replace --limit/--all) |
| `init` | refused | the app does not create Ando homes; run ando init |
| `input list` | view | Inbox tab |
| `input show` | view | Inbox detail |
| `input respond` | action | Answer (`a`): request menu, the Overview's Needs you row, the question card on the Sessions tab |
| `approval list` | view | Inbox tab |
| `approval respond` | action | Allow (`a`), Allow always (`A`), Deny (`d`), Deny with message… (`m`): request menu, the Needs you row, the permission card |
| `mcp add` | action | Add MCP server (`⌘N`, form; Arguments split as a shell does, so quote one with spaces) or Add from file…: MCP tab |
| `mcp list` | view | MCP tab |
| `mcp show` | view | MCP detail |
| `mcp remove` | action | Remove MCP server…: MCP menu (asks first) |
| `memory list` | view | Memory tab |
| `memory read` | action | Read (`Enter`): Memory tab; also the agent's Memory sub-tab |
| `memory write` | action | Write entry (`⌘N`, form): Memory tab |
| `memory search` | action | Search memory (`⌘F`, form): Memory tab |
| `server start` | action | Start supervisor (`s`): the Disconnected view and the Server tab |
| `server status` | view | Server tab |
| `server stop` | action | Stop supervisor…: Server tab (asks first); Restart supervisor stops and starts |
| `session create` | action | New session (`⌘N`, form with a Harness choice), or New agent's Create and start |
| `session list` | view | Sessions tab |
| `session show` | view | Sessions detail, inspector |
| `session turns` | view | Inspector, turns |
| `session observe` | view | Sessions detail, the log |
| `session send` | action | Send a message (`s`): the composer |
| `session delete` | action | Delete session… (`⌘⌫`): session menu (asks first; a live session must be stopped first) |
| `session interrupt` | action | Interrupt turn (`i`): session menu, the title row's Interrupt |
| `session stop` | action | Stop session (`x`): session menu, the title row's Stop (asks first) |
| `session resume` | action | Resume (`r`): session menu |
| `session complete` | action | Complete task (`c`): session menu |
| `session reopen` | action | Reopen task (`p`): session menu |
| `skill add` | action | Add skill (`⌘N`, form): Skills tab |
| `skill list` | view | Skills tab |
| `skill show` | view | Skills detail |
| `skill remove` | action | Remove skill…: skill menu (asks first) |
| `ui` | refused | the terminal UI is parked; this app replaces it |

Refused in the app, with the reason it gives:

| Command | Reason |
| --- | --- |
| `init` | the app does not create Ando homes; run `ando init` |
| `attach`, `session attach` | the session detail is the live view; nothing to attach |
| `ui` | the terminal UI is parked; this app replaces it |

Flags without a control (`--json`, `--limit`, `--request-id` …) stay CLI-only; the app has no command line.
