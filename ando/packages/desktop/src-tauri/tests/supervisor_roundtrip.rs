//! Round trip against a real supervisor over the crate's own reader/writer (`open` + `run_connection`), not the
//! Tauri commands. Skipped unless the supervisor is built (`pnpm build`).

use ando_desktop_lib::home::{read_ready_at, ReadyInfo};
use ando_desktop_lib::transport::{open, run_connection, ConnEvent};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// `AndoHome.socketPath()` moves the socket under `$TMPDIR/ando-<uid>/` when `<home>/run/supervisor.sock` exceeds this.
/// (On Windows the endpoint is always a named pipe, `\\.\pipe\ando-<hash>`.)
#[cfg(unix)]
const MAX_SOCKET_ROOT_PATH: usize = 90;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn supervisor_built() -> bool {
    let built = repo_root().join("packages/supervisor/dist/main.js").exists();
    if !built {
        eprintln!("skipped: packages/supervisor/dist/main.js is missing (run `pnpm build` first)");
    }
    built
}

/// A supervisor child on a temp home; stopped (`ando server stop`, then SIGTERM on Unix, then a kill), waited for and
/// its directory removed on drop (also on panic).
struct Supervisor {
    child: Child,
    scratch: PathBuf,
    home: PathBuf,
}

impl Supervisor {
    fn start(scratch: PathBuf, home: PathBuf) -> Supervisor {
        fs::create_dir_all(&home).unwrap();
        fs::write(home.join("config.yaml"), "schema_version: 1\ndefault_harness: fake\n").unwrap();
        let child = Command::new("node")
            .arg(repo_root().join("packages/supervisor/bin/ando-supervisor.js"))
            .env("ANDO_HOME", &home)
            .env("ANDO_ENABLE_FAKE_RUNTIME", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("spawn node");
        Supervisor { child, scratch, home }
    }

    async fn wait_ready(&mut self) -> ReadyInfo {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(ready) = read_ready_at(&self.home.join("run/ready")) {
                return ready;
            }
            if let Some(status) = self.child.try_wait().unwrap() {
                panic!("supervisor exited early ({status}); log:\n{}", self.log());
            }
            if Instant::now() > deadline {
                panic!("no run/ready after 10 s; log:\n{}", self.log());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    fn log(&self) -> String {
        fs::read_to_string(self.home.join("logs/supervisor.log")).unwrap_or_default()
    }

    /// Waits up to `limit` for the child to exit; true when it has.
    fn exited_within(&mut self, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        while matches!(self.child.try_wait(), Ok(None)) {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        true
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        // The portable stop: the CLI's `server stop` (the protocol's `server.stop`), on every platform.
        let _ = Command::new("node")
            .arg(repo_root().join("packages/cli/bin/ando.js"))
            .arg("--home")
            .arg(&self.home)
            .args(["server", "stop", "--force"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let stopped = self.exited_within(Duration::from_secs(5));
        #[cfg(unix)]
        let stopped = stopped || {
            let _ = Command::new("kill").arg("-TERM").arg(self.child.id().to_string()).status();
            self.exited_within(Duration::from_secs(5))
        };
        if !stopped {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.scratch);
    }
}

fn scratch_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("adt-{}-{tag}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// The next frame, gathered from `Lines` batches; panics on `Closed` or after 5 s.
async fn next_frame(events: &mut mpsc::UnboundedReceiver<ConnEvent>, pending: &mut Vec<String>) -> Value {
    loop {
        if !pending.is_empty() {
            return serde_json::from_str(&pending.remove(0)).expect("frame is JSON");
        }
        match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
            Ok(Some(ConnEvent::Lines(lines))) => pending.extend(lines),
            Ok(Some(ConnEvent::Closed(reason))) => panic!("connection closed: {reason}"),
            Ok(None) => panic!("connection task ended"),
            Err(_) => panic!("no frame within 5 s"),
        }
    }
}

/// hello → hello_ok, then server.status → ok with the supervisor's pid.
async fn hello_and_status(socket: &str, pid: u32) {
    let stream = open(socket).await.expect("connect to ready.socket");
    let (outgoing, rx) = mpsc::unbounded_channel::<String>();
    let (events_tx, mut events) = mpsc::unbounded_channel::<ConnEvent>();
    let task = tokio::spawn(run_connection(stream, rx, move |event| {
        let _ = events_tx.send(event);
    }));
    let mut pending = Vec::new();

    outgoing.send("{\"hello\":1,\"protocol\":1,\"client\":\"desktop-test\"}\n".to_string()).unwrap();
    let hello = next_frame(&mut events, &mut pending).await;
    assert_eq!(hello["hello_ok"], Value::Bool(true), "hello answer: {hello}");

    outgoing.send("{\"id\":\"1\",\"method\":\"server.status\",\"params\":{}}\n".to_string()).unwrap();
    let status = next_frame(&mut events, &mut pending).await;
    assert_eq!(status["ok"], Value::Bool(true), "status answer: {status}");
    assert_eq!(status["result"]["pid"], Value::from(pid), "status answer: {status}");

    drop(outgoing);
    assert_eq!(events.recv().await, Some(ConnEvent::Closed("closed".to_string())));
    task.await.unwrap();
}

#[tokio::test]
async fn hello_and_server_status_round_trip() {
    if !supervisor_built() {
        return;
    }
    let scratch = scratch_dir("s");
    let home = scratch.join("home");
    let mut sup = Supervisor::start(scratch, home.clone());
    let ready = sup.wait_ready().await;
    #[cfg(unix)]
    {
        let in_run = home.join("run/supervisor.sock");
        if in_run.to_string_lossy().len() <= MAX_SOCKET_ROOT_PATH {
            assert_eq!(Path::new(&ready.socket), in_run);
        }
    }
    #[cfg(windows)]
    assert!(ready.socket.starts_with(r"\\.\pipe\ando-"), "socket {} is not a named pipe", ready.socket);
    hello_and_status(&ready.socket, ready.pid).await;
}

/// Unix only: a named pipe (Windows) has no path-length fallback.
#[cfg(unix)]
#[tokio::test]
async fn long_home_socket_under_temp_dir_round_trip() {
    if !supervisor_built() {
        return;
    }
    let scratch = scratch_dir("l");
    let mut home = scratch.join("home");
    while home.join("run/supervisor.sock").to_string_lossy().len() <= MAX_SOCKET_ROOT_PATH {
        home = home.join("nested-directory");
    }
    let mut sup = Supervisor::start(scratch, home.clone());
    let ready = sup.wait_ready().await;
    let socket = Path::new(&ready.socket);
    assert!(socket.starts_with(std::env::temp_dir()), "socket {} is not under the temp dir", ready.socket);
    assert!(!socket.starts_with(&home), "socket {} is still under the home", ready.socket);
    hello_and_status(&ready.socket, ready.pid).await;
}
