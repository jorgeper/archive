# packrat

A simple FTP backup CLI. Downloads a folder from an FTP server with pretty
progress bars, and optionally zips it into a single datestamped archive like
`2026-08-10-1432-valheim.zip`. Built for game-server backups (Valheim, etc.)
but generic — it just copies a remote folder.

## Usage

```sh
packrat --host 203.0.113.7 --port 2121 --user ana \
        --remote /save-data --dest ~/backups \
        --zip --slug valheim
```

| Option | Meaning |
|---|---|
| `--host` | FTP server hostname or IP |
| `--port` | FTP port (default 21) |
| `--user` | FTP username |
| `--password` | FTP password (see below for safer options) |
| `--env-file` | Path to a `.env` file with credentials |
| `--remote` | Source folder on the server |
| `--dest` | Destination folder on this machine |
| `--zip` | Zip the download into one archive, delete the temp files |
| `--sync` | Mirror into `dest/<slug>/`, downloading only new or changed files (not with `--zip`) |
| `--slug` | Name in the zip filename (default `backup`) |
| `--include` | Only download files matching this glob (repeatable) |
| `--exclude` | Skip files matching this glob (repeatable; wins over `--include`) |
| `--list PATH` | Print a tree of folders under `PATH` instead of backing up |
| `--depth N` | How many levels `--list` expands (default 2) |
| `--files` | Include files, with sizes, in the `--list` tree |

Without `--zip`, each run downloads into a dated subfolder
(`dest/2026-08-10-1432/`). With `--zip`, the download is staged in a temp
directory, zipped to `dest/2026-08-10-1432-<slug>.zip`, and the temp files are
removed — the zip is the artifact. Reruns never overwrite anything: the
timestamp in the name makes every run unique.

### Sync mode

`--sync` keeps a single up-to-date mirror in `dest/<slug>/` instead of a new
dated folder per run. A file is downloaded only if the local copy is missing
or its size or modified time differs from the server's; packrat stamps each
downloaded file with the server's modified time so the next run can compare.
Files removed on the server are left in the mirror. Sync mode, like every
other mode, only reads from the server — nothing is ever written or deleted
there.

```sh
packrat ... --remote /.config/unity3d/IronGate/Valheim --dest ~/backups --slug valheim --sync
```

### Exploring the server

Not sure where the saves live? `--list` prints a folder tree so you can find
the right `--remote` path. Folders past the depth cutoff show a `…`.

```sh
packrat --host 203.0.113.7 --port 2121 --user ana --list / --depth 3
packrat ... --list /.config/unity3d/IronGate/Valheim --depth 2 --files
```

### File filters

`--include` and `--exclude` take shell-style globs and can be repeated:

```sh
# Just the live world files, none of the rotating auto-backups:
packrat ... --include 'myworld.db' --include 'myworld.fwl'

# Everything for myworld except old copies and auto-backups:
packrat ... --include 'myworld.*' --exclude '*.old' --exclude '*backup*'
```

Rules (rsync-style):

- No filters — everything under `--remote` is downloaded.
- Any `--include` turns on whitelist mode: only matching files download.
- `--exclude` always wins over `--include`.
- A pattern without `/` matches the filename anywhere in the tree
  (`'*.db'` catches `worlds_local/myworld.db`). A pattern containing `/` matches
  the whole path relative to `--remote` (`'worlds_local/myworld.*'`).

The scan report shows both counts ("Found 21 files, 2 match filters") so you
can sanity-check a filter before the download starts.

### Passwords

Three options, in order of precedence:

1. `--password hunter2` — easiest, but lands in your shell history.
2. `--env-file backups.env` — a file containing `FTP_PASSWORD=hunter2`
   (it can also hold `FTP_HOST`, `FTP_PORT`, `FTP_USER`).
3. Neither — packrat prompts for the password interactively (hidden input).

Note: plain FTP sends your password unencrypted. That's a limitation of the
protocol your host offers, not something packrat can fix.

### Mid-write warning

If files on the server change while packrat is downloading (e.g. the game
server saved its world mid-transfer), packrat warns you afterwards so you can
re-run — a file copied while it's being rewritten may be corrupt.

## Install

Grab a prebuilt binary from [Releases](../../releases):

- `packrat-macos-arm64` — macOS on Apple Silicon
- `packrat-windows.exe` — Windows x64

### macOS: "Apple could not verify … is free of malware"

The binary isn't signed or notarized with Apple, so the first launch is
blocked by Gatekeeper with a *"packrat-macos-arm64" Not Opened* dialog.
Two ways past it:

**Option 1 — clear the quarantine flag (fastest).** Downloads get tagged with
a `com.apple.quarantine` attribute; remove it and make the file executable:

```sh
cd ~/Downloads   # or wherever you saved it
chmod +x packrat-macos-arm64
xattr -d com.apple.quarantine packrat-macos-arm64
```

Then run it normally. If `xattr` says "No such xattr", the flag is already
gone and the binary should just run.

**Option 2 — approve it in System Settings.** Try to run the binary once and
click **Done** (not "Move to Trash") on the dialog. Then open
**System Settings → Privacy & Security**, scroll down to the message saying
*"packrat-macos-arm64" was blocked*, and click **Open Anyway**. Run it again
and confirm one final prompt. You only have to do this once per downloaded
copy.

## Run from source

Requires [uv](https://docs.astral.sh/uv/):

```sh
uv run packrat.py --help
```

## Build a binary yourself

```sh
uv run pyinstaller --onefile --name packrat packrat.py
# → dist/packrat (or dist\packrat.exe on Windows)
```

PyInstaller can't cross-compile — build on the OS you're targeting. Tagged
pushes (`v*`) build both binaries in GitHub Actions and attach them to the
release.

## Tests

```sh
uv run pytest
```

Tests run against a real local FTP server (pyftpdlib), including a fallback
path for servers without MLSD support and a check that mid-download file
changes are detected.

## Contributing

1. Fork the repo and clone your fork, or create a branch if you have push
   access:

   ```sh
   git checkout -b my-change
   ```

2. Make your change. Everything lives in two files: `packrat.py` (the whole
   app) and `test_packrat.py` (the tests). Dev dependencies are managed by
   [uv](https://docs.astral.sh/uv/) — there is no setup step, `uv run`
   resolves them on first use.

3. Add or update tests for the change, and keep the suite green:

   ```sh
   uv run pytest
   ```

   New behavior needs a test. FTP-facing changes should be tested against the
   real pyftpdlib server fixtures in `test_packrat.py` (see `ftp_server` /
   `ftp_conn`), not mocks.

4. If you changed the CLI, sanity-check the binary build still works:

   ```sh
   uv run pyinstaller --onefile --name packrat packrat.py
   ./dist/packrat --help
   ```

5. Push and open a pull request. CI is only wired to tags, so run the test
   suite locally before asking for review.

