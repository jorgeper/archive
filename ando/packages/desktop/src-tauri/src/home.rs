use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// The supervisor's `<home>/run/ready` file, written once it is listening.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadyInfo {
    pub socket: String,
    pub pid: u32,
    pub version: String,
    pub started_at: String,
}

/// `ANDO_HOME` when set and non-empty, else `<home_dir>/.ando` (the same rule as `AndoHome.resolve`).
pub fn default_home_from(env: Option<String>, home_dir: PathBuf) -> PathBuf {
    match env {
        Some(value) if !value.is_empty() => PathBuf::from(value),
        _ => home_dir.join(".ando"),
    }
}

/// The parsed ready file at `path`, or `None` when it is missing or malformed.
pub fn read_ready_at(path: &Path) -> Option<ReadyInfo> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// The largest file `read_text_file` reads.
pub const MAX_TEXT_FILE_BYTES: u64 = 5 * 1024 * 1024;

/// The text of `path`, refused (before reading) when it is larger than `max` bytes.
pub fn read_text_capped(path: &Path, max: u64) -> Result<String, String> {
    let failed = |err: std::io::Error| format!("{}: {err}", path.display());
    if std::fs::metadata(path).map_err(failed)?.len() > max {
        return Err(format!("file larger than {} MB", max / (1024 * 1024)));
    }
    std::fs::read_to_string(path).map_err(failed)
}

#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    read_text_capped(Path::new(&path), MAX_TEXT_FILE_BYTES)
}

#[tauri::command]
pub fn default_home() -> String {
    let home_dir = std::env::home_dir().unwrap_or_default();
    default_home_from(std::env::var("ANDO_HOME").ok(), home_dir).to_string_lossy().into_owned()
}

#[tauri::command]
pub fn read_ready(home: String) -> Option<ReadyInfo> {
    read_ready_at(&Path::new(&home).join("run").join("ready"))
}

#[tauri::command]
pub fn platform() -> String {
    std::env::consts::OS.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ando-desktop-home-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn default_home_prefers_env() {
        let home_dir = PathBuf::from("/Users/someone");
        assert_eq!(default_home_from(Some("/x".into()), home_dir.clone()), PathBuf::from("/x"));
        assert_eq!(default_home_from(None, home_dir.clone()), home_dir.join(".ando"));
        assert_eq!(default_home_from(Some(String::new()), home_dir), PathBuf::from("/Users/someone/.ando"));
    }

    /// On Windows `std::env::home_dir()` is `%USERPROFILE%`, so the default home is `%USERPROFILE%\.ando`.
    #[test]
    fn default_home_joins_ando_onto_a_windows_profile_dir() {
        let profile = PathBuf::from(r"C:\Users\me");
        assert_eq!(default_home_from(None, profile.clone()), profile.join(".ando"));
        #[cfg(windows)]
        assert_eq!(default_home_from(None, profile), PathBuf::from(r"C:\Users\me\.ando"));
    }

    #[test]
    fn read_ready_parses_socket_pid_version() {
        let dir = scratch("ok");
        let path = dir.join("ready");
        fs::write(
            &path,
            r#"{"socket":"/tmp/s.sock","pid":42,"version":"0.1.0","started_at":"2026-11-09T10:00:00.000Z"}"#,
        )
        .unwrap();
        assert_eq!(
            read_ready_at(&path),
            Some(ReadyInfo {
                socket: "/tmp/s.sock".into(),
                pid: 42,
                version: "0.1.0".into(),
                started_at: "2026-11-09T10:00:00.000Z".into(),
            })
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn read_text_file_reads_up_to_5_mb_and_refuses_more() {
        let dir = scratch("text");
        let small = dir.join("def.yaml");
        fs::write(&small, "name: x\n").unwrap();
        assert_eq!(read_text_capped(&small, MAX_TEXT_FILE_BYTES), Ok("name: x\n".to_string()));
        let big = dir.join("big.yaml");
        fs::write(&big, vec![b'a'; MAX_TEXT_FILE_BYTES as usize + 1]).unwrap();
        assert_eq!(read_text_capped(&big, MAX_TEXT_FILE_BYTES), Err("file larger than 5 MB".to_string()));
        let missing = read_text_capped(&dir.join("nope.yaml"), MAX_TEXT_FILE_BYTES).unwrap_err();
        assert!(missing.contains("nope.yaml"), "{missing}");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn read_ready_is_none_when_missing_or_malformed() {
        let dir = scratch("bad");
        assert_eq!(read_ready_at(&dir.join("ready")), None);
        let path = dir.join("ready");
        fs::write(&path, "{not json").unwrap();
        assert_eq!(read_ready_at(&path), None);
        fs::write(&path, r#"{"socket":"/tmp/s.sock"}"#).unwrap();
        assert_eq!(read_ready_at(&path), None);
        fs::remove_dir_all(dir).unwrap();
    }
}
