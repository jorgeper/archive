use serde::Serialize;
use std::process::Stdio;
use std::time::Duration;

/// How long `ando server start` may run before the app gives up on it.
pub const START_TIMEOUT: Duration = Duration::from_secs(30);

/// What `start_supervisor` answers: `ok` when the command exited 0; `output` is its stdout, `error` its stderr (or
/// the exit status when stderr is empty, or why it could not run).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StartResult {
    pub ok: bool,
    pub output: String,
    pub error: String,
}

/// The user's login shell: `$SHELL` when set and non-empty, else `/bin/zsh`.
pub fn login_shell(shell: Option<&str>) -> String {
    match shell {
        Some(shell) if !shell.is_empty() => shell.to_string(),
        _ => "/bin/zsh".to_string(),
    }
}

/// The program, arguments and extra environment that run `ando server start` for `home`: the login shell with
/// `-l -c` (so the user's PATH finds `ando`), or `cmd /C` on Windows.
pub fn shell_command_for(shell: Option<&str>, home: &str) -> (String, Vec<String>, Vec<(String, String)>) {
    let env = vec![("ANDO_HOME".to_string(), home.to_string())];
    #[cfg(windows)]
    {
        let _ = shell;
        let args = ["/C", "ando", "server", "start"].map(String::from).to_vec();
        ("cmd".to_string(), args, env)
    }
    #[cfg(not(windows))]
    {
        let args = ["-l", "-c", "ando server start"].map(String::from).to_vec();
        (login_shell(shell), args, env)
    }
}

/// Runs `program` to completion within `timeout` (killed when it runs over) and reports it as a `StartResult`.
pub async fn run_with_timeout(
    program: &str,
    args: &[String],
    env: &[(String, String)],
    timeout: Duration,
) -> StartResult {
    let failed = |error: String| StartResult { ok: false, output: String::new(), error };
    let mut command = tokio::process::Command::new(program);
    command.args(args).envs(env.iter().cloned()).stdin(Stdio::null()).kill_on_drop(true);
    // On timeout the `output` future drops, and `kill_on_drop` kills the child with it.
    match tokio::time::timeout(timeout, command.output()).await {
        Err(_) => failed(format!("timed out after {} s", timeout.as_secs())),
        Ok(Err(err)) => failed(format!("could not run {program}: {err}")),
        Ok(Ok(out)) => {
            let stdout = String::from_utf8_lossy(&out.stdout).trim_end().to_string();
            if out.status.success() {
                return StartResult { ok: true, output: stdout, error: String::new() };
            }
            let stderr = String::from_utf8_lossy(&out.stderr).trim_end().to_string();
            StartResult { ok: false, output: stdout, error: if stderr.is_empty() { out.status.to_string() } else { stderr } }
        }
    }
}

#[tauri::command]
pub async fn start_supervisor(home: String) -> StartResult {
    let shell = std::env::var("SHELL").ok();
    let (program, args, env) = shell_command_for(shell.as_deref(), &home);
    run_with_timeout(&program, &args, &env, START_TIMEOUT).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[cfg(unix)]
    #[test]
    fn the_login_shell_runs_ando_server_start_with_ando_home() {
        let (program, args, env) = shell_command_for(None, "/Users/me/.ando");
        assert_eq!(program, "/bin/zsh");
        assert_eq!(args, strings(&["-l", "-c", "ando server start"]));
        assert_eq!(env, vec![("ANDO_HOME".to_string(), "/Users/me/.ando".to_string())]);
        assert_eq!(shell_command_for(Some("/bin/bash"), "/h").0, "/bin/bash");
        assert_eq!(shell_command_for(Some(""), "/h").0, "/bin/zsh");
    }

    #[cfg(windows)]
    #[test]
    fn windows_runs_ando_server_start_through_cmd() {
        let (program, args, env) = shell_command_for(None, r"C:\Users\me\.ando");
        assert_eq!(program, "cmd");
        assert_eq!(args, strings(&["/C", "ando", "server", "start"]));
        assert_eq!(env, vec![("ANDO_HOME".to_string(), r"C:\Users\me\.ando".to_string())]);
    }

    #[cfg(unix)]
    fn sh(script: &str) -> Vec<String> {
        strings(&["-c", script])
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn exit_zero_is_ok_with_stdout_and_the_env_reaches_the_child() {
        let env = vec![("ANDO_HOME".to_string(), "/tmp/h".to_string())];
        let res = run_with_timeout("/bin/sh", &sh("echo started $ANDO_HOME"), &env, START_TIMEOUT).await;
        assert_eq!(res, StartResult { ok: true, output: "started /tmp/h".into(), error: String::new() });
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_failure_carries_stderr_or_else_the_exit_status() {
        let res = run_with_timeout("/bin/sh", &sh("echo 'command not found: ando' >&2; exit 127"), &[], START_TIMEOUT).await;
        assert_eq!(res, StartResult { ok: false, output: String::new(), error: "command not found: ando".into() });
        let silent = run_with_timeout("/bin/sh", &sh("exit 3"), &[], START_TIMEOUT).await;
        assert!(!silent.ok);
        assert_eq!(silent.error, "exit status: 3");
    }

    #[tokio::test]
    async fn a_program_that_cannot_run_is_a_failure() {
        let res = run_with_timeout("/no/such/ando-shell", &[], &[], START_TIMEOUT).await;
        assert!(!res.ok);
        assert!(res.error.starts_with("could not run /no/such/ando-shell: "), "{}", res.error);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn running_over_the_timeout_kills_the_child() {
        let marker = std::env::temp_dir().join(format!("ando-start-timeout-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let script = format!("sleep 2 && touch '{}'", marker.display());
        let res = run_with_timeout("/bin/sh", &sh(&script), &[], Duration::from_secs(1)).await;
        assert_eq!(res, StartResult { ok: false, output: String::new(), error: "timed out after 1 s".into() });
        tokio::time::sleep(Duration::from_millis(1500)).await;
        assert!(!marker.exists(), "the timed-out child kept running");
    }
}
