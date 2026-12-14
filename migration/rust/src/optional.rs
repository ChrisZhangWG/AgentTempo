// One-shot optional services. The fixture driver always runs with isolated HOME.
use crate::index::Result;
use serde_json::{json, Value as V};
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
pub fn route(method: &str, path: &str) -> bool {
    matches!(
        (method, path),
        (
            "GET",
            "/api/jujian/status" | "/api/replyloop/status" | "/api/v1/core/project-availability"
        ) | (
            "POST",
            "/api/replyloop/start"
                | "/api/replyloop/stop"
                | "/api/jujian/start"
                | "/api/v1/core/sessions"
                | "/api/v1/core/migrations/local-storage"
                | "/api/ai-session-search"
                | "/api/native-alert"
                | "/api/still-reader/speech"
                | "/api/local-page"
        )
    )
}
pub fn invoke(root: &Path, path: &str, body: V) -> Result<(u16, V)> {
    let lock = File::open(root)?;
    if matches!(
        path,
        "titles" | "/api/v1/core/sessions" | "/api/v1/core/migrations/local-storage"
    ) {
        lock.lock()?;
    }

    let input = serde_json::to_vec(&json!({"path":path,"body":body}))?;
    if crate::host::shadow() {
        return Err("Read only".into());
    }
    let active = crate::host::active();
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg(if active { "worker" } else { "fixture-worker" });
    if !active {
        cmd.current_dir(root)
            .env_clear()
            .env("HOME", root)
            .env("TMPDIR", std::env::temp_dir())
            .env("PATH", std::env::var_os("PATH").unwrap_or_default());
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let write = thread::spawn(move || stdin.write_all(&input));
    let read = thread::spawn(move || {
        let mut bytes = vec![];
        stdout
            .take(8_000_001)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        if start.elapsed() > Duration::from_secs(if crate::host::active() { 150 } else { 30 }) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("worker timeout".into());
        }
        thread::sleep(Duration::from_millis(10))
    };
    write.join().map_err(|_| "input failed")??;
    let bytes = read.join().map_err(|_| "output failed")??;
    if !status.success() || bytes.len() > 8_000_000 {
        return Err("worker failed".into());
    }
    let mut reply: V = serde_json::from_slice(&bytes)?;
    Ok((
        reply["status"].as_u64().unwrap_or(503) as u16,
        reply["result"].take(),
    ))
}
