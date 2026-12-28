use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;

/// How often the watched copy's modification time is checked, and for how long.
pub const POLL_EVERY: Duration = Duration::from_millis(500);
pub const WATCH_FOR: Duration = Duration::from_secs(30 * 60);

/// How the copy is opened: a command line for the login shell (`$VISUAL`/`$EDITOR` and the quoted path), or the
/// system's default app for the file; `Opener(Some(command))` when the editor set was a terminal one, skipped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Launch {
    Shell(String),
    Opener(Option<String>),
}

/// Editors that need a terminal: the app has none to give them (spawned detached, they would exit or hang unseen).
/// `emacs` counts (it may be `-nw`); `emacsclient` does not.
const TERMINAL_EDITORS: [&str; 10] = ["vi", "vim", "nvim", "nano", "emacs", "micro", "hx", "helix", "pico", "ed"];

/// Whether `command`'s program (its first word, a leading quoted path kept whole; its basename, `.exe` dropped) is
/// a terminal editor.
fn needs_terminal(command: &str) -> bool {
    let program = match command.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(rest),
        None => command.split_whitespace().next().unwrap_or(command),
    };
    let base = program.rsplit(['/', '\\']).next().unwrap_or(program);
    let lower = base.to_ascii_lowercase();
    let name = lower.strip_suffix(".exe").unwrap_or(&lower);
    TERMINAL_EDITORS.contains(&name)
}

/// `$VISUAL` first, then `$EDITOR` (empty counts as unset), else the opener. A terminal editor (`vim`, `nano`, …)
/// is skipped for the opener, and named so the app can say why.
pub fn editor_launch(visual: Option<&str>, editor: Option<&str>, file: &Path) -> Launch {
    let set = |value: Option<&str>| value.map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    match set(visual).or_else(|| set(editor)) {
        Some(command) if needs_terminal(&command) => Launch::Opener(Some(command)),
        Some(command) => Launch::Shell(format!("{command} {}", shell_quote(&file.to_string_lossy()))),
        None => Launch::Opener(None),
    }
}

/// `path` as one shell word: single-quoted (`'` as `'\''`), or double-quoted for `cmd` on Windows.
fn shell_quote(path: &str) -> String {
    if cfg!(windows) {
        format!("\"{path}\"")
    } else {
        format!("'{}'", path.replace('\'', r"'\''"))
    }
}

/// Writes `text` to `<temp>/ando-edit-<random>/<name>` (a fresh private directory) and returns the file's path.
/// `name` is a bare file name (`writer.yaml`); one with a directory part is refused.
pub fn create_edit_file(temp: &Path, name: &str, text: &str) -> std::io::Result<PathBuf> {
    use std::hash::{BuildHasher, Hasher};
    let bare = Path::new(name).file_name().is_some_and(|f| f == name);
    if !bare {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a bare file name"));
    }
    let mut attempts = 0;
    let dir = loop {
        // `RandomState` is seeded from the OS's randomness: a random suffix without a dependency.
        let random = std::collections::hash_map::RandomState::new().build_hasher().finish();
        let dir = temp.join(format!("ando-edit-{random:016x}"));
        // Only the `cfg(unix)` mode call mutates it.
        #[cfg_attr(not(unix), allow(unused_mut))]
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        match builder.create(&dir) {
            Ok(()) => break dir,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists && attempts < 8 => attempts += 1,
            Err(err) => return Err(err),
        }
    };
    let file = dir.join(name);
    std::fs::write(&file, text)?;
    Ok(file)
}

/// The last version of the copy seen: its (mtime, length) and text. `check` answers the text of a new saved version.
pub struct FilePoll {
    stamp: Option<(SystemTime, u64)>,
    text: String,
}

impl FilePoll {
    /// Starts from the copy as written: its current stamp and `text`.
    pub fn new(path: &Path, text: String) -> FilePoll {
        FilePoll { stamp: stamp(path), text }
    }

    /// The new text when the file's stamp moved and its content differs from the last version; `None` otherwise,
    /// including while the file is missing or unreadable (an editor saving by rename), so the next poll retries.
    pub fn check(&mut self, path: &Path) -> Option<String> {
        let now = stamp(path)?;
        if self.stamp == Some(now) {
            return None;
        }
        let text = std::fs::read_to_string(path).ok()?;
        self.stamp = Some(now);
        if text == self.text {
            return None;
        }
        self.text = text.clone();
        Some(text)
    }
}

/// A file's (mtime, length), or `None` when it cannot be read.
fn stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

/// The running watches, managed as Tauri state: dropping a watch's sender ends its poll.
#[derive(Default)]
pub struct Watches {
    next_id: AtomicU32,
    stops: Mutex<HashMap<u32, oneshot::Sender<()>>>,
}

impl Watches {
    fn insert(&self, stop: oneshot::Sender<()>) -> u32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.stops.lock().unwrap().insert(id, stop);
        id
    }

    fn remove(&self, id: u32) {
        self.stops.lock().unwrap().remove(&id);
    }
}

/// `edit_in_editor`'s answer: the watch id, and the terminal editor skipped for the default app (if one was).
#[derive(Debug, Clone, Serialize)]
pub struct EditStarted {
    watch_id: u32,
    fallback: Option<String>,
}

#[derive(Clone, Serialize)]
struct EditedPayload {
    watch_id: u32,
    text: String,
}

/// Runs `command` through the login shell (`cmd /C` on Windows) without waiting for it; a thread reaps it.
fn spawn_detached(command: &str) -> std::io::Result<()> {
    #[cfg(unix)]
    let mut child = std::process::Command::new(crate::process::login_shell(std::env::var("SHELL").ok().as_deref()))
        .args(["-l", "-c", command])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    #[cfg(windows)]
    let mut child = std::process::Command::new("cmd")
        .args(["/C", command])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Polls `file` every `POLL_EVERY` until stopped or `WATCH_FOR` passes, emitting `ando://edited` per saved version;
/// then forgets the watch and removes `dir`.
async fn watch(app: AppHandle, watch_id: u32, dir: PathBuf, file: PathBuf, text: String, stopped: oneshot::Receiver<()>) {
    let mut poll = FilePoll::new(&file, text);
    let mut ticker = tokio::time::interval(POLL_EVERY);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let deadline = tokio::time::sleep(WATCH_FOR);
    tokio::pin!(deadline, stopped);
    loop {
        tokio::select! {
            _ = &mut stopped => break,
            _ = &mut deadline => break,
            _ = ticker.tick() => {
                if let Some(text) = poll.check(&file) {
                    if let Err(err) = app.emit("ando://edited", EditedPayload { watch_id, text }) {
                        eprintln!("ando: editor watch {watch_id}: emit failed: {err}");
                    }
                }
            }
        }
    }
    app.state::<Watches>().remove(watch_id);
    if let Err(err) = std::fs::remove_dir_all(&dir) {
        eprintln!("ando: editor watch {watch_id}: could not remove {}: {err}", dir.display());
    }
}

/// Writes `text` to a temp copy named `name`, opens it in the user's editor and watches it; returns the watch id
/// and, when `$VISUAL`/`$EDITOR` was a terminal editor opened with the default app instead, that command.
/// Each saved version arrives as `ando://edited { watch_id, text }` until `stop_edit` or 30 minutes.
#[tauri::command]
pub fn edit_in_editor(app: AppHandle, watches: State<'_, Watches>, name: String, text: String) -> Result<EditStarted, String> {
    let file = create_edit_file(&std::env::temp_dir(), &name, &text).map_err(|err| format!("{name}: {err}"))?;
    let dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
    let visual = std::env::var("VISUAL").ok();
    let editor = std::env::var("EDITOR").ok();
    let mut fallback = None;
    let launched = match editor_launch(visual.as_deref(), editor.as_deref(), &file) {
        Launch::Shell(command) => spawn_detached(&command).map_err(|err| err.to_string()),
        Launch::Opener(skipped) => {
            fallback = skipped;
            app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(|err| err.to_string())
        }
    };
    if let Err(err) = launched {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!("could not open {name} in an editor: {err}"));
    }
    let (stop, stopped) = oneshot::channel();
    let watch_id = watches.insert(stop);
    tauri::async_runtime::spawn(watch(app, watch_id, dir, file, text, stopped));
    Ok(EditStarted { watch_id, fallback })
}

/// Ends the watch: its poll stops and its temp directory is removed. An unknown or finished id is a no-op.
#[tauri::command]
pub fn stop_edit(watches: State<'_, Watches>, watch_id: u32) {
    watches.remove(watch_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ando-desktop-editor-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    #[test]
    fn visual_wins_then_editor_then_the_opener() {
        let file = Path::new("/tmp/ando-edit-1/writer.yaml");
        assert_eq!(
            editor_launch(Some("code --wait"), Some("vim"), file),
            Launch::Shell("code --wait '/tmp/ando-edit-1/writer.yaml'".into())
        );
        assert_eq!(editor_launch(None, Some("subl -w"), file), Launch::Shell("subl -w '/tmp/ando-edit-1/writer.yaml'".into()));
        assert_eq!(editor_launch(Some(""), Some("subl -w"), file), Launch::Shell("subl -w '/tmp/ando-edit-1/writer.yaml'".into()));
        assert_eq!(editor_launch(None, None, file), Launch::Opener(None));
        assert_eq!(editor_launch(Some(" "), Some(""), file), Launch::Opener(None));
    }

    #[test]
    fn a_terminal_editor_falls_back_to_the_opener_and_names_itself() {
        let file = Path::new("/tmp/ando-edit-1/writer.yaml");
        assert_eq!(editor_launch(Some("vim"), None, file), Launch::Opener(Some("vim".into())));
        assert_eq!(editor_launch(None, Some(" nvim -u NONE "), file), Launch::Opener(Some("nvim -u NONE".into())));
        assert_eq!(editor_launch(None, Some("/usr/local/bin/hx"), file), Launch::Opener(Some("/usr/local/bin/hx".into())));
        for terminal in ["vi", "nano", "emacs -nw", "micro", "helix", "pico", "ed", r"C:\Tools\vim.exe"] {
            assert!(matches!(editor_launch(Some(terminal), None, file), Launch::Opener(Some(_))), "{terminal} ran in a shell");
        }
        // `$VISUAL` decides even when `$EDITOR` is a GUI one.
        assert_eq!(editor_launch(Some("vim"), Some("code --wait"), file), Launch::Opener(Some("vim".into())));
        // A GUI editor (and emacsclient, which talks to a running Emacs) still runs.
        for gui in ["code --wait", "emacsclient -c", "\"/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl\" -w", "vimr"] {
            assert!(matches!(editor_launch(Some(gui), None, file), Launch::Shell(_)), "{gui} fell back");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_path_is_quoted_for_the_shell() {
        assert_eq!(
            editor_launch(None, Some("code --wait"), Path::new("/tmp/it's here/a.yaml")),
            Launch::Shell(r"code --wait '/tmp/it'\''s here/a.yaml'".into())
        );
    }

    #[test]
    fn the_copy_is_named_after_the_agent_in_a_fresh_ando_edit_directory() {
        let temp = scratch("create");
        let a = create_edit_file(&temp, "writer.yaml", "name: writer\n").unwrap();
        let b = create_edit_file(&temp, "writer.yaml", "name: writer\n").unwrap();
        assert!(a.ends_with("writer.yaml"), "{}", a.display());
        assert_eq!(fs::read_to_string(&a).unwrap(), "name: writer\n");
        let dir = a.parent().unwrap();
        assert_eq!(dir.parent().unwrap(), temp);
        assert!(dir.file_name().unwrap().to_string_lossy().starts_with("ando-edit-"));
        assert_ne!(a.parent(), b.parent(), "each hand-off gets its own directory");
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn a_name_with_a_directory_part_is_refused() {
        let temp = scratch("refuse");
        for name in ["../writer.yaml", "a/writer.yaml", "", ".."] {
            assert!(create_edit_file(&temp, name, "x").is_err(), "{name:?} was accepted");
        }
        fs::remove_dir_all(temp).unwrap();
    }

    /// Rewrites `path` with `text` and moves its mtime `secs` seconds ahead, so the change is visible however coarse
    /// the file system's clock is.
    fn save(path: &Path, text: &str, secs: u64) {
        fs::write(path, text).unwrap();
        let file = fs::File::options().write(true).open(path).unwrap();
        file.set_modified(SystemTime::now() + Duration::from_secs(secs)).unwrap();
    }

    #[test]
    fn a_poll_reports_each_saved_version_once_and_skips_a_missing_file() {
        let temp = scratch("poll");
        let path = temp.join("writer.yaml");
        fs::write(&path, "v1").unwrap();
        let mut poll = FilePoll::new(&path, "v1".into());
        assert_eq!(poll.check(&path), None, "nothing saved yet");

        save(&path, "v2", 10);
        assert_eq!(poll.check(&path), Some("v2".into()));
        assert_eq!(poll.check(&path), None, "the same version is reported once");

        save(&path, "v2", 20);
        assert_eq!(poll.check(&path), None, "a save without a change is not a version");

        fs::remove_file(&path).unwrap();
        assert_eq!(poll.check(&path), None, "a file mid-rename is skipped");
        save(&path, "v3", 30);
        assert_eq!(poll.check(&path), Some("v3".into()), "the watch goes on after the file comes back");
        fs::remove_dir_all(temp).unwrap();
    }
}
