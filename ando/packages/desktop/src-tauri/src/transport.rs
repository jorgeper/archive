use serde::Serialize;
use std::collections::HashMap;
use std::io::ErrorKind;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

/// A frame (one NDJSON line) longer than this closes the connection with reason `frame too large`.
pub const MAX_LINE_BYTES: usize = 32 * 1024 * 1024;

const READ_CHUNK_BYTES: usize = 64 * 1024;

/// Drains every complete `\n`-terminated line from `buf` (empty lines dropped) and leaves the unterminated tail.
pub fn split_lines(buf: &mut Vec<u8>) -> Vec<String> {
    let Some(last_newline) = buf.iter().rposition(|&b| b == b'\n') else {
        return Vec::new();
    };
    let tail = buf.split_off(last_newline + 1);
    let complete = std::mem::replace(buf, tail);
    complete[..last_newline]
        .split(|&b| b == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| String::from_utf8_lossy(line).into_owned())
        .collect()
}

#[cfg(unix)]
pub type Stream = tokio::net::UnixStream;
#[cfg(windows)]
pub type Stream = tokio::net::windows::named_pipe::NamedPipeClient;

/// Connects to the supervisor endpoint: a Unix socket path, or a named pipe on Windows.
#[cfg(unix)]
pub async fn open(path: &str) -> std::io::Result<Stream> {
    tokio::net::UnixStream::connect(path).await
}

#[cfg(windows)]
pub async fn open(path: &str) -> std::io::Result<Stream> {
    tokio::net::windows::named_pipe::ClientOptions::new().open(path)
}

/// What a connection reports: the complete lines of one read, then exactly one `Closed` at the end.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnEvent {
    Lines(Vec<String>),
    Closed(String),
}

/// Pumps one connection until EOF, an I/O error, an oversized frame, or `outgoing` closing (the client's `close`).
/// Lines from `outgoing` are written as given; the caller includes the trailing `\n`. An oversized frame still
/// delivers the complete lines read before it.
pub async fn run_connection<S, F>(stream: S, outgoing: mpsc::UnboundedReceiver<String>, on_event: F)
where
    S: AsyncRead + AsyncWrite + Unpin,
    F: FnMut(ConnEvent),
{
    pump(stream, outgoing, MAX_LINE_BYTES, on_event).await
}

/// `run_connection` with the frame limit as a parameter (tests use a small one).
async fn pump<S, F>(stream: S, mut outgoing: mpsc::UnboundedReceiver<String>, max_line: usize, mut on_event: F)
where
    S: AsyncRead + AsyncWrite + Unpin,
    F: FnMut(ConnEvent),
{
    let (mut reader, mut writer) = tokio::io::split(stream);
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = vec![0u8; READ_CHUNK_BYTES];
    let reason = loop {
        tokio::select! {
            read = reader.read(&mut chunk) => match read {
                Ok(0) => break "eof".to_string(),
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    let mut lines = split_lines(&mut buf);
                    let oversized = lines.iter().position(|line| line.len() > max_line);
                    if let Some(at) = oversized {
                        lines.truncate(at);
                    }
                    if !lines.is_empty() {
                        on_event(ConnEvent::Lines(lines));
                    }
                    if oversized.is_some() {
                        break "frame too large".to_string();
                    }
                    if buf.len() > max_line {
                        break "frame too large".to_string();
                    }
                }
                Err(err) => break err.to_string(),
            },
            line = outgoing.recv() => match line {
                Some(line) => {
                    if let Err(err) = writer.write_all(line.as_bytes()).await {
                        break format!("write failed: {err}");
                    }
                }
                None => break "closed".to_string(),
            },
        }
    };
    on_event(ConnEvent::Closed(reason));
}

/// The open connections, managed as Tauri state: each id maps to the sender feeding its writer.
#[derive(Default)]
pub struct Connections {
    next_id: AtomicU32,
    senders: Mutex<HashMap<u32, mpsc::UnboundedSender<String>>>,
}

impl Connections {
    fn insert(&self, sender: mpsc::UnboundedSender<String>) -> u32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.senders.lock().unwrap().insert(id, sender);
        id
    }

    fn remove(&self, id: u32) {
        self.senders.lock().unwrap().remove(&id);
    }
}

#[derive(Clone, Serialize)]
struct LinesPayload {
    conn_id: u32,
    lines: Vec<String>,
}

#[derive(Clone, Serialize)]
struct ClosedPayload {
    conn_id: u32,
    reason: String,
}

/// `"ok"` (connected, then dropped), `"refused"` (nothing listening), `"missing"` (no such path), else an error.
#[tauri::command]
pub async fn probe(path: String) -> Result<String, String> {
    match open(&path).await {
        Ok(stream) => {
            drop(stream);
            Ok("ok".to_string())
        }
        Err(err) if err.kind() == ErrorKind::ConnectionRefused => Ok("refused".to_string()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok("missing".to_string()),
        Err(err) => Err(err.to_string()),
    }
}

/// Opens a connection and returns its id; its lines arrive as `ando://lines`, its end as `ando://closed`.
#[tauri::command]
pub async fn connect(app: AppHandle, path: String) -> Result<u32, String> {
    let stream = open(&path).await.map_err(|err| err.to_string())?;
    let (sender, outgoing) = mpsc::unbounded_channel();
    let conn_id = app.state::<Connections>().insert(sender);
    tauri::async_runtime::spawn(async move {
        run_connection(stream, outgoing, |event| {
            let emitted = match event {
                ConnEvent::Lines(lines) => app.emit("ando://lines", LinesPayload { conn_id, lines }),
                ConnEvent::Closed(reason) => app.emit("ando://closed", ClosedPayload { conn_id, reason }),
            };
            if let Err(err) = emitted {
                eprintln!("ando: connection {conn_id}: emit failed: {err}");
            }
        })
        .await;
        app.state::<Connections>().remove(conn_id);
    });
    Ok(conn_id)
}

#[tauri::command]
pub fn send(connections: State<'_, Connections>, conn_id: u32, line: String) -> Result<(), String> {
    let senders = connections.senders.lock().unwrap();
    let sender = senders.get(&conn_id).ok_or_else(|| format!("unknown connection {conn_id}"))?;
    sender.send(line).map_err(|_| format!("connection {conn_id} is closed"))
}

/// Ends the connection: its writer stops, the stream drops, and `ando://closed` fires with reason `closed`.
#[tauri::command]
pub fn close(connections: State<'_, Connections>, conn_id: u32) {
    connections.remove(conn_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::pin::Pin;
    use std::task::{Context, Poll};
    use tokio::io::{duplex, ReadBuf};

    /// Runs `pump` over one end of a duplex pipe with `max_line`; events arrive on the returned receiver.
    fn pumped(
        max_line: usize,
    ) -> (tokio::io::DuplexStream, mpsc::UnboundedSender<String>, mpsc::UnboundedReceiver<ConnEvent>) {
        let (near, far) = duplex(64 * 1024);
        let (outgoing, rx) = mpsc::unbounded_channel::<String>();
        let (events_tx, events) = mpsc::unbounded_channel::<ConnEvent>();
        tokio::spawn(pump(near, rx, max_line, move |event| {
            let _ = events_tx.send(event);
        }));
        (far, outgoing, events)
    }

    async fn all_events(mut events: mpsc::UnboundedReceiver<ConnEvent>) -> Vec<ConnEvent> {
        let mut out = Vec::new();
        while let Some(event) = events.recv().await {
            out.push(event);
        }
        out
    }

    fn lines(items: &[&str]) -> ConnEvent {
        ConnEvent::Lines(items.iter().map(|s| s.to_string()).collect())
    }

    #[tokio::test]
    async fn eof_delivers_the_lines_read_then_closes_with_eof() {
        let (mut far, _outgoing, events) = pumped(MAX_LINE_BYTES);
        far.write_all(b"a\nb\n").await.unwrap();
        drop(far);
        assert_eq!(all_events(events).await, vec![lines(&["a", "b"]), ConnEvent::Closed("eof".into())]);
    }

    #[tokio::test]
    async fn an_oversized_line_emits_the_good_lines_before_it_then_closes() {
        let (mut far, _outgoing, events) = pumped(8);
        far.write_all(b"ok\n0123456789\nafter\n").await.unwrap();
        assert_eq!(
            all_events(events).await,
            vec![lines(&["ok"]), ConnEvent::Closed("frame too large".into())]
        );
    }

    #[tokio::test]
    async fn an_oversized_unterminated_tail_closes_after_the_good_lines() {
        let (mut far, _outgoing, events) = pumped(8);
        far.write_all(b"ok\n0123456789").await.unwrap();
        assert_eq!(
            all_events(events).await,
            vec![lines(&["ok"]), ConnEvent::Closed("frame too large".into())]
        );
    }

    #[tokio::test]
    async fn outgoing_lines_are_written_and_closing_outgoing_ends_with_closed() {
        let (mut far, outgoing, events) = pumped(MAX_LINE_BYTES);
        outgoing.send("ping\n".into()).unwrap();
        let mut got = [0u8; 5];
        far.read_exact(&mut got).await.unwrap();
        assert_eq!(&got, b"ping\n");
        drop(outgoing);
        assert_eq!(all_events(events).await, vec![ConnEvent::Closed("closed".into())]);
    }

    /// Reads never complete; every write fails with a broken pipe.
    struct BrokenWriter;

    impl AsyncRead for BrokenWriter {
        fn poll_read(self: Pin<&mut Self>, _: &mut Context<'_>, _: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
            Poll::Pending
        }
    }

    impl AsyncWrite for BrokenWriter {
        fn poll_write(self: Pin<&mut Self>, _: &mut Context<'_>, _: &[u8]) -> Poll<std::io::Result<usize>> {
            Poll::Ready(Err(std::io::Error::new(ErrorKind::BrokenPipe, "pipe gone")))
        }
        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Poll::Ready(Ok(()))
        }
        fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Poll::Ready(Ok(()))
        }
    }

    #[tokio::test]
    async fn a_failed_write_closes_with_write_failed() {
        let (outgoing, rx) = mpsc::unbounded_channel::<String>();
        let (events_tx, events) = mpsc::unbounded_channel::<ConnEvent>();
        outgoing.send("ping\n".into()).unwrap();
        run_connection(BrokenWriter, rx, move |event| {
            let _ = events_tx.send(event);
        })
        .await;
        assert_eq!(all_events(events).await, vec![ConnEvent::Closed("write failed: pipe gone".into())]);
    }

    #[test]
    fn split_lines_batches_complete_lines_and_keeps_the_tail() {
        let mut buf = b"a\nb\nc".to_vec();
        assert_eq!(split_lines(&mut buf), vec!["a".to_string(), "b".to_string()]);
        assert_eq!(buf, b"c");
        buf.extend_from_slice(b"d\n");
        assert_eq!(split_lines(&mut buf), vec!["cd".to_string()]);
        assert!(buf.is_empty());
    }
}
