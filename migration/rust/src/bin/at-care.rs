// Short-lived, per-user release sync and post-login/wake verification.
// Never write to the source projects, launch receipts, board or credentials.
use serde_json::{json, Value as V};
use std::{
    collections::BTreeMap,
    ffi::CString,
    fs,
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn atomic(p: &Path, v: &V) -> Result<()> {
    let tmp = p.with_extension("new");
    let mut f = fs::OpenOptions::new()
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .create(true)
        .write(true)
        .truncate(true)
        .open(&tmp)?;
    serde_json::to_writer(&mut f, v)?;
    f.sync_all()?;
    fs::rename(tmp, p)?;
    Ok(())
}
fn load(p: &Path) -> V {
    fs::read(p)
        .ok()
        .and_then(|s| serde_json::from_slice(&s).ok())
        .unwrap_or_else(|| json!({}))
}
fn regular(p: &Path) -> Result<()> {
    if p.canonicalize()? != p {
        return Err("No redirected resource paths".into());
    }
    Ok(())
}
type Bundle = BTreeMap<PathBuf, Vec<u8>>;
fn add(root: &Path, rel: &Path, out: &mut Bundle) -> Result<()> {
    let p = root.join(rel);
    regular(&p)?;
    let info = p.symlink_metadata()?;
    if !info.is_file() || info.len() == 0 || info.len() > 32 * 1024 * 1024 {
        return Err("Resource missing or incomplete".into());
    }
    let data = fs::read(&p)?;
    if data.len() as u64 != info.len()
        || data.len() + out.values().map(Vec::len).sum::<usize>() > 64 * 1024 * 1024
    {
        return Err("Unstable or oversized bundle".into());
    }
    if matches!(
        rel.extension().and_then(|x| x.to_str()),
        Some("html" | "js" | "css")
    ) {
        let text = std::str::from_utf8(&data)?;
        if text.trim().is_empty()
            || text.contains("<<<<<<< HEAD")
            || rel.extension().unwrap() == "html" && !text.to_ascii_lowercase().contains("</html>")
        {
            return Err("Incomplete source".into());
        }
    }
    out.insert(rel.to_owned(), data);
    Ok(())
}
fn walk(root: &Path, rel: &Path, out: &mut Bundle, recursive: bool) -> Result<()> {
    let dir = root.join(rel);
    regular(&dir)?;
    for e in fs::read_dir(dir)? {
        let e = e?;
        let name = e.file_name();
        let s = name.to_string_lossy();
        if s.starts_with('.')
            || s.contains("_before_")
            || s.contains("conflicted copy")
            || s.ends_with('~')
        {
            continue;
        }
        let path = rel.join(&name);
        let ty = e.file_type()?;
        if ty.is_symlink() {
            return Err("Symlink in release".into());
        }
        if ty.is_dir() && recursive {
            walk(root, &path, out, true)?
        } else if ty.is_file() {
            let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
            if matches!(ext, "js" | "html")
                || recursive
                    && matches!(
                        ext,
                        "css"
                            | "mjs"
                            | "svg"
                            | "png"
                            | "jpg"
                            | "ico"
                            | "webp"
                            | "woff"
                            | "woff2"
                            | "ttf"
                            | "wasm"
                    )
                || recursive && (s.starts_with("LICENSE") || s == "OFL.txt" || s == "SOURCES.md")
            {
                add(root, &path, out)?
            }
        }
    }
    Ok(())
}
fn snapshot(root: &Path, jj: bool) -> Result<Bundle> {
    regular(root)?;
    let mut out = Bundle::new();
    if jj {
        for rel in [
            "index.html",
            "favicon.svg",
            "src/style.css",
            "src/app.js",
            "src/corpus.js",
            "src/engine.js",
            "src/feedback.js",
            "src/input-view.js",
            "src/pinyin.js",
            "src/self-tools.js",
            "src/storage.js",
        ] {
            add(root, rel.as_ref(), &mut out)?
        }
    } else {
        add(root, "index.html".as_ref(), &mut out)?;
        for (dir, recurse) in [
            ("assets", true),
            ("tools", false),
            ("tools/still-reader/local-dist", true),
        ] {
            walk(root, dir.as_ref(), &mut out, recurse)?
        }
        for key in [
            "assets/toolkit-shell.js",
            "assets/toolkit-shell.css",
            "tools/still-reader/local-dist/index.html",
        ] {
            if !out.contains_key(Path::new(key)) {
                return Err("Missing entry point".into());
            }
        }
    }
    Ok(out)
}
fn swap(a: &Path, b: &Path) -> Result<()> {
    let a = CString::new(a.as_os_str().as_encoded_bytes())?;
    let b = CString::new(b.as_os_str().as_encoded_bytes())?;
    // Same APFS volume, two complete directory trees. Never expose a partial file.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}
fn publish(source: &Path, dest: &Path, jj: bool) -> Result<(usize, usize)> {
    regular(dest)?;
    let data = snapshot(source, jj)?;
    let old = snapshot(dest, jj)?;
    if old.keys().any(|k| !data.contains_key(k)) {
        return Err("Missing published file, retaining working release".into());
    }
    let changed = data.iter().filter(|(k, b)| old.get(*k) != Some(*b)).count();
    if changed == 0 {
        return Ok((data.len(), 0));
    }
    // A second independent read catches a write or a OneDrive rename in progress.
    thread::sleep(Duration::from_millis(600));
    if snapshot(source, jj)? != data {
        return Err("Source changed, retry later".into());
    }
    let stage = dest.with_extension("staging");
    let backup = dest.with_extension("previous");
    if stage.exists() {
        regular(&stage)?;
        fs::remove_dir_all(&stage)?
    }
    fs::create_dir(&stage)?;
    for (rel, bytes) in &data {
        let p = stage.join(rel);
        fs::create_dir_all(p.parent().unwrap())?;
        fs::write(p, bytes)?
    }
    if snapshot(&stage, jj)? != data || snapshot(dest, jj)? != old {
        return Err("Concurrent update".into());
    }
    if backup.exists() {
        regular(&backup)?;
        fs::remove_dir_all(&backup)?
    }
    swap(&stage, dest)?;
    if !snapshot(dest, jj).is_ok_and(|v| v == data) {
        swap(&stage, dest)?;
        return Err("Post-publish verification failed".into());
    }
    fs::rename(&stage, &backup)?;
    Ok((data.len(), changed))
}
fn sync(home: &Path, base: &Path) -> Result<()> {
    let runtime = base.join("runtime-rust");
    regular(&runtime)?;
    let _lock = fs::File::open(&runtime)?;
    _lock.lock()?;
    let path = base.join("sync-status.json");
    let mut status = load(&path);
    let mut ok = true;
    for (name, src) in [
        (
            "self-tools",
            "Library/CloudStorage/OneDrive-Personal/self tools",
        ),
        ("jujian", "Documents/DSH/New projects/typing-flow"),
    ] {
        let result = publish(&home.join(src), &runtime.join(name), name == "jujian");
        status[name]["checked"] = json!(now());
        match result {
            Ok((n, c)) => {
                status[name]["ok"] = json!(true);
                status[name]["files"] = json!(n);
                status[name]["changed"] = json!(c);
                if c > 0 {
                    status[name]["published"] = json!(now())
                }
            }
            Err(e) => {
                eprintln!("{name} deferred: {e}");
                status[name]["ok"] = json!(false);
                ok = false
            }
        }
    }
    atomic(&path, &status)?;
    if !ok {
        return Err("Some sources unavailable".into());
    }
    Ok(())
}
fn main() -> Result<()> {
    unsafe {
        libc::umask(0o077);
    }
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("HOME")?).canonicalize()?;
    let base = home.join("Library/Application Support/AgentTempo");
    regular(&base)?;
    match std::env::args().nth(1).as_deref() {
        Some("sync") => sync(&home, &base),
        Some("check") => check(&base),
        _ => Err("Expected sync or check".into()),
    }
}

fn output(exe: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(exe).args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}
fn sys(key: &str) -> Option<u64> {
    output("/usr/sbin/sysctl", &["-n", key])?
        .split_once("sec = ")?
        .1
        .split(',')
        .next()?
        .parse()
        .ok()
}
fn api(path: &str) -> Result<V> {
    let s = output(
        "/usr/bin/curl",
        &[
            "-q",
            "--noproxy",
            "*",
            "--fail",
            "--silent",
            "--max-time",
            "6",
            "--max-filesize",
            "8388608",
            &format!("http://127.0.0.1:4319/{path}"),
        ],
    )
    .ok_or("No local response")?;
    Ok(serde_json::from_str(&s)?)
}
fn events() -> Result<()> {
    use std::io::{BufRead, BufReader};
    let mut stream = std::net::TcpStream::connect_timeout(
        &([127, 0, 0, 1], 4319).into(),
        Duration::from_secs(2),
    )?;
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    write!(stream,"GET /api/page-presence?tabId=menu-recovery-check HTTP/1.1\r\nHost: 127.0.0.1:4319\r\nConnection: close\r\n\r\n")?;
    for line in BufReader::new(stream.take(4096)).lines() {
        if line? == "event: ready" {
            return Ok(());
        }
    }
    Err("Missing SSE handshake".into())
}
fn inspect(deep: bool) -> Result<V> {
    let h = api("health")?;
    if h["ok"] != true || h["service"] != "human-workstream-codex-adapter" {
        return Err("Unexpected service".into());
    }
    let m = api("api/codex-sessions?view=menu")?;
    let threads = m["threads"].as_array().ok_or("Menu unavailable")?;
    let ssh = m["sources"]["remote"]
        .as_array()
        .is_some_and(|a| a.iter().all(|s| s["ok"] == true));
    let mut status = json!({"local":true,"remote":ssh,"sessions":threads.len()});
    if deep {
        let full = api("api/codex-sessions")?;
        let focus = api("api/v1/core/views/focus")?;
        if full["sources"]["jsonl"]["ok"] != true
            || full["sources"]["appServer"]["ok"] != true
            || !full["projects"].is_array()
            || !focus["projects"].is_array()
            || !focus["revision"].is_u64()
        {
            return Err("Board or adapter unavailable".into());
        }
        events()?;
        status["sse"] = json!(true);
        status["revision"] = focus["revision"].clone();
        status["projects"] = json!(full["projects"].as_array().unwrap().len());
    }
    Ok(status)
}
fn trigger(prev: &V, session: &str, wake: u64) -> &'static str {
    if !prev["session"].is_string() {
        "baseline"
    } else if prev["session"] != session {
        "login"
    } else if wake > prev["wake"].as_u64().unwrap_or(0) {
        "wake"
    } else {
        "periodic"
    }
}
fn check(base: &Path) -> Result<()> {
    let p = base.join("recovery-status.json");
    let mut history = load(&p);
    let label = format!("gui/{}/local.agenttempo", unsafe { libc::getuid() });
    let field = |s: &str, k: &str| {
        s.lines()
            .filter_map(|l| l.trim().split_once(" = "))
            .find(|(a, _)| *a == k)
            .and_then(|(_, v)| v.parse::<u64>().ok())
    };
    let mut info = output("/bin/launchctl", &["print", &label]).unwrap_or_default();
    for delay in [1, 3, 6] {
        if field(&info, "asid").is_some() {
            break;
        }
        thread::sleep(Duration::from_secs(delay));
        info = output("/bin/launchctl", &["print", &label]).unwrap_or_default();
    }
    // KeepAlive covers process exits. Never kill a live process or reopen a deliberately closed app.
    if field(&info, "pid").is_none() && !info.is_empty() {
        let _ = output("/bin/launchctl", &["kickstart", &label]);
        thread::sleep(Duration::from_secs(3));
        info = output("/bin/launchctl", &["print", &label]).unwrap_or_default()
    }
    let session = format!(
        "{}:{}",
        sys("kern.boottime").ok_or("boot time")?,
        field(&info, "asid").ok_or("login session")?
    );
    let wake = sys("kern.waketime").unwrap_or(0);
    let event = trigger(&history, &session, wake);
    let pid = field(&info, "pid").unwrap_or(0);
    let restart = history["pid"].is_u64() && history["pid"] != pid;
    let deep = event != "periodic"
        || restart
        || history["latest"]["local"] != true
        || history["latest"]["remote"] != true
        || now().saturating_sub(history["lastDeep"].as_u64().unwrap_or(0)) >= 3600;
    let mut state = json!({});
    for attempt in 0..4 {
        if attempt > 0 {
            thread::sleep(Duration::from_secs([0, 4, 12, 50][attempt]))
        }
        state = inspect(deep).unwrap_or_else(|_| json!({"local":false,"remote":false}));
        state["attempts"] = json!(attempt + 1);
        if deep {
            let connected = output(
                "/usr/sbin/lsof",
                &[
                    "-nP",
                    "-a",
                    "-c",
                    "AgentTempo",
                    "-iTCP:4319",
                    "-sTCP:ESTABLISHED",
                    "-t",
                ],
            )
            .is_some_and(|s| !s.trim().is_empty());
            state["appConnected"] = json!(connected);
            if event == "login" && !connected {
                continue;
            }
        }
        if state["local"] == true && state["remote"] == true {
            break;
        }
    }
    state["at"] = json!(now());
    state["event"] = json!(event);
    state["restart"] = json!(restart);
    state["pid"] = json!(pid);
    state["appRunning"] = json!(output("/usr/bin/pgrep", &["-x", "AgentTempo"]).is_some());
    if let Some(rss) = output("/bin/ps", &["-p", &pid.to_string(), "-o", "rss="])
        .and_then(|s| s.trim().parse::<u64>().ok())
    {
        state["rssKiB"] = json!(rss)
    }
    let healthy = state["local"] == true
        && state["remote"] == true
        && (event != "login" || state["appConnected"] == true);
    state["healthy"] = json!(healthy);
    if event != "periodic" {
        history["events"][event] = state.clone()
    }
    if deep && healthy {
        history["lastDeep"] = json!(now())
    }
    history["session"] = json!(session);
    history["pid"] = json!(pid);
    history["wake"] = json!(wake);
    history["latest"] = state.clone();
    if !healthy {
        history["lastFailure"] = state.clone()
    }
    if restart {
        history["lastRestart"] = state.clone()
    }
    let mut log = history["samples"]
        .take()
        .as_array()
        .cloned()
        .unwrap_or_default();
    let cutoff = now().saturating_sub(8 * 86400);
    log.retain(|x| x["at"].as_u64().unwrap_or(0) > cutoff);
    log.push(state);
    history["window"] = json!({
        "since":log[0]["at"], "checks":log.len(),
        "retries":log.iter().filter(|x| x["attempts"] != 1).count(),
        "failures":log.iter().filter(|x| x["healthy"] == false || x["local"] != true || x["remote"] != true).count(),
        "restarts":log.iter().filter(|x| x["restart"] == true).count()
    });
    history["samples"] = V::Array(log);
    atomic(&p, &history)?;
    if !healthy {
        return Err("Recovery pending".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wake_and_login() {
        assert_eq!(trigger(&V::Null, "boot:1", 1), "baseline");
        let s = json!({"session":"boot:1","wake":12});
        assert_eq!(trigger(&s, "boot:1", 12), "periodic");
        assert_eq!(trigger(&s, "boot:1", 13), "wake");
        assert_eq!(trigger(&s, "boot:2", 12), "login");
        assert_eq!(trigger(&s, "new:1", 0), "login");
    }
}
