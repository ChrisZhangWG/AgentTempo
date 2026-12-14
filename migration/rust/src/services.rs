use crate::index::Result;
use serde_json::{json, Value as V};
use std::{
    fs,
    io::{self, Read, Write},
    net::TcpStream,
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::Duration,
};
fn probe(port: u16, path: &str, stop: bool) -> Result<Option<V>> {
    let mut client = match TcpStream::connect_timeout(
        &([127, 0, 0, 1], port).into(),
        Duration::from_millis(1200),
    ) {
        Ok(c) => c,
        Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    client.set_read_timeout(Some(Duration::from_millis(1500)))?;
    write!(client,"{} {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",if stop{"POST"}else{"GET"})?;
    let mut text = String::new();
    client.take(16384).read_to_string(&mut text)?;
    let (head, payload) = text.split_once("\r\n\r\n").ok_or("Invalid response")?;
    if head.split_whitespace().nth(1) != Some("200") {
        return Err("Unexpected status".into());
    }
    Ok(Some(serde_json::from_str(payload)?))
}
fn service(home: &Path, path: &str) -> Result<V> {
    let jj = path.starts_with("/api/jujian/");
    let port = if jj { 4318 } else { 8766 };
    let root = std::env::var_os("AGENTTEMPO_REPLYLOOP_ROOT")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join("Documents/codex projects/New project/english-practice"));
    let status = || -> Result<V> {
        let Some(v) = probe(port, if jj { "/api/health" } else { "/api/service" }, false)? else {
            return Ok(json!({"running":false}));
        };
        if jj && v["app"] != "jujian"
            || !jj && (v["service"] != "replyloop" || v["root"].as_str() != root.to_str())
        {
            return Err("Unrecognized service".into());
        }
        let mut out = json!({"running":true,"url":format!("http://127.0.0.1:{port}")});
        if !jj {
            out["busy"] = v["busy"].clone();
            out["stopping"] = v["stopping"].clone()
        }
        Ok(out)
    };
    let v = status()?;
    if path.ends_with("status") {
        return Ok(v);
    }
    let start = path.ends_with("start");
    if start && v["stopping"] == true {
        return Err("Stopping".into());
    }
    if v["running"] == start {
        return Ok(v);
    }
    let mut proc = None;
    if start {
        let mut cmd = if jj {
            let mut cmd = Command::new(std::env::current_exe()?);
            cmd.arg("jujian");
            cmd
        } else {
            let mut cmd = Command::new(
                std::env::var_os("AGENTTEMPO_REPLYLOOP_PYTHON")
                    .unwrap_or_else(|| "/usr/bin/python3".into()),
            );
            cmd.current_dir(&root).arg(root.join("server.py"));
            cmd
        };
        proc = Some(
            cmd.process_group(0)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?,
        );
    } else if !jj {
        probe(port, "/api/service/stop", true)?;
    }
    for _ in 0..40 {
        thread::sleep(Duration::from_millis(250));
        if let Some(child) = proc.as_mut() {
            if child.try_wait()?.is_some() {
                break;
            }
        }
        if let Ok(s) = status() {
            if s["running"] == start {
                return Ok(s);
            }
        }
    }
    Err("Service timeout".into())
}
pub fn run(home: &Path, path: &str, b: &V, test: bool) -> Result<(u16, V)> {
    let invalid = || Ok((400, json!({"error":"Invalid request"})));
    let data = match path {
        "/api/jujian/status"
        | "/api/jujian/start"
        | "/api/replyloop/status"
        | "/api/replyloop/start"
        | "/api/replyloop/stop" => {
            if test {
                json!({"running":path.ends_with("start")})
            } else {
                service(home, path)?
            }
        }
        "/api/local-page" => {
            let target = match b["page"].as_str() {
                Some("agenttempo") => home.join("Applications/AgentTempo.app"),
                Some("self-tools") => "http://127.0.0.1:4319/self-tools/".into(),
                _ => return invalid(),
            };
            if !test
                && !Command::new("/usr/bin/open")
                    .arg(target)
                    .status()?
                    .success()
            {
                return Err("Open failed".into());
            }
            json!({"ok":true,"page":b["page"],"result":if test{"simulated"}else{"opened"}})
        }
        "/api/native-alert" => {
            let text = |k: &str, n| {
                b[k].as_str()
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(n)
                    .collect::<String>()
            };
            let title = text("title", 120);
            let body = text("body", 280);
            if title.is_empty() || body.is_empty() {
                return invalid();
            }
            if test{writeln!(fs::OpenOptions::new().create(true).append(true).open(home.join("actions.log"))?,"silent-test")?}
 else if !Command::new("/usr/bin/osascript").args(["-e","on run argv\nset t to item 1 of argv\nset b to item 2 of argv\ndisplay notification b with title t\nend run","--",&title,&body]).status()?.success(){return Err("Notification failed".into())}
            json!({"ok":true,"delivery":"macOS","silent":true})
        }
        "/api/still-reader/speech" => {
            if !b["text"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 1000)
                || !matches!(
                    b["voice"].as_str(),
                    Some("zh-CN-YunyangNeural" | "zh-CN-XiaoxiaoNeural")
                )
            {
                return invalid();
            }
            if test {
                json!({"simulated":true})
            } else {
                let mut p = Command::new(
                    home.join("Library/Application Support/Still Reader/speech-runtime/bin/python"),
                )
                .arg("edge-speech.py")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()?;
                p.stdin.take().unwrap().write_all(&serde_json::to_vec(
                    &json!({"text":b["text"],"voice":b["voice"]}),
                )?)?;
                let out = p.wait_with_output()?;
                if !out.status.success() {
                    return Err("Speech unavailable".into());
                }
                serde_json::from_slice(&out.stdout)?
            }
        }
        _ => return Ok((404, json!({}))),
    };
    Ok((200, data))
}
pub fn jujian(port: u16) -> Result<()> {
    use crate::http::header;
    use tiny_http::{Response, Server};
    let s = Server::http(("127.0.0.1", port)).map_err(|e| e.to_string())?;
    println!("{}", s.server_addr());
    for r in s.incoming_requests() {
        let path = r.url().split('?').next().unwrap_or("/");
        let path = if path == "/" { "/index.html" } else { path };
        let (status, mime, bytes) = if !matches!(r.method().as_str(), "GET" | "HEAD") {
            (405, "text/plain", vec![])
        } else if path == "/api/health" {
            (
                200,
                "application/json; charset=utf-8",
                br#"{"app":"jujian","version":"0.1.0","selfToolsEmbed":true}"#.to_vec(),
            )
        } else if matches!(
            path,
            "/index.html"
                | "/src/app.js"
                | "/src/engine.js"
                | "/src/corpus.js"
                | "/src/pinyin.js"
                | "/src/feedback.js"
                | "/src/input-view.js"
                | "/src/self-tools.js"
                | "/src/storage.js"
                | "/src/style.css"
                | "/favicon.svg"
        ) {
            let p = Path::new("jujian").join(&path[1..]);
            match fs::read(&p) {
                Ok(v) => (200, crate::tools::mime(&p), v),
                Err(_) => (500, "text/plain", vec![]),
            }
        } else {
            (404, "text/plain", vec![])
        };
        let _=r.respond(Response::from_data(bytes).with_status_code(status).with_header(header("Content-Type",mime)).with_header(header("Cache-Control","no-store")).with_header(header("X-Content-Type-Options","nosniff")).with_header(header("Referrer-Policy","no-referrer")).with_header(header("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; font-src 'self'; object-src 'none'; frame-ancestors 'self' http://127.0.0.1:4319 http://localhost:4319; base-uri 'none'; form-action 'none'")));
    }
    Ok(())
}
