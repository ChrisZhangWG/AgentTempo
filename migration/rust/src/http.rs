// Loopback service. Fixture and shadow modes use a random port.
use crate::{index::Result, store};
use serde_json::{json, Value as V};
use std::{
    io::{Read, Write},
    path::Path,
    sync::mpsc::{self, RecvTimeoutError, SyncSender},
    thread,
    time::Duration,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use tiny_http::{Header, Request, Response, Server};
pub(crate) fn head(r: &Request, k: &'static str) -> Option<String> {
    r.headers()
        .iter()
        .find(|h| h.field.equiv(k))
        .map(|h| h.value.to_string())
}
pub(crate) fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name, value).unwrap()
}
pub(crate) fn reply(r: Request, status: u16, data: V) {
    let revision = data["state"]["revision"]
        .as_u64()
        .or_else(|| data["revision"].as_u64());
    reply_json(r, status, data.to_string(), revision)
}
fn reply_json(r: Request, status: u16, body: String, revision: Option<u64>) {
    let mut res = Response::from_string(body)
        .with_status_code(status)
        .with_header(header("Content-Type", "application/json; charset=utf-8"))
        .with_header(header("Cache-Control", "no-store"));
    if let Some(origin) = head(&r, "Origin").filter(|x| store::allowed(Some(x))) {
        res.add_header(header("Access-Control-Allow-Origin", &origin));
        res.add_header(header("Vary", "Origin"));
    }
    res.add_header(header(
        "Access-Control-Allow-Methods",
        "GET, POST, PUT, OPTIONS",
    ));
    res.add_header(header(
        "Access-Control-Allow-Headers",
        "Content-Type, If-Match, X-AgentTempo-Core-Token, X-Reader-Speech-Token",
    ));
    if let Some(rev) = revision {
        res.add_header(header("ETag", &format!("\"core-{rev}\"")));
    }
    let _ = r.respond(res);
}
pub(crate) fn subscribe(r: Request) -> SyncSender<String> {
    let (tx, rx) = mpsc::sync_channel::<String>(16);
    thread::spawn(move || -> std::io::Result<()> {
        let cors = head(&r, "Origin")
            .map(|s| format!("Access-Control-Allow-Origin: {s}\r\nVary: Origin\r\n"))
            .unwrap_or_default();
        let mut w = r.into_writer();
        write!(w,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache, no-transform\r\n{cors}Connection: close\r\n\r\nevent: ready\ndata: connected\n\n")?;
        loop {
            w.flush()?;
            match rx.recv_timeout(Duration::from_secs(15)) {
                Ok(event) if event.is_empty() => write!(w, ": keepalive\n\n")?,
                Ok(event) => write!(w, "{event}")?,
                Err(RecvTimeoutError::Timeout) => write!(w, ": keepalive\n\n")?,
                Err(_) => return Ok(()),
            }
        }
    });
    tx
}
pub fn serve(dir: &Path) -> Result<()> {
    let prod = crate::host::active();
    let shadow = crate::host::shadow();
    let root = if prod {
        dir.to_owned()
    } else {
        store::fixture_root(dir)?
    };
    let token: String = if prod {
        let mut bytes = [0u8; 32];
        std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    } else {
        std::env::var("AT_TEST_TOKEN")?
    };
    if token.len() < 24 {
        return Err("Fixture requires test token".into());
    }
    let server = Server::http(if prod && !shadow {
        "127.0.0.1:4319"
    } else {
        "127.0.0.1:0"
    })
    .map_err(|e| e.to_string())?;
    let recovery = if shadow {
        Ok(V::Null)
    } else {
        store::recover(&root)
    };
    use std::sync::{Arc, Mutex};
    let live = Arc::new(crate::live::Live::start(&root)?);
    let active = Arc::new(Mutex::new(std::collections::HashSet::<String>::new()));
    let mut entropy = [0u8; 24];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut entropy)?;
    let speech_token: String = entropy.iter().map(|b| format!("{b:02x}")).collect();

    println!("{}", server.server_addr());

    let tools = crate::tools::Workers::default();
    // Cache one serialized menu response. Events invalidate it immediately,
    // and the TTL bounds time-dependent status changes in quiet periods.
    // Coalesce requests and release temporary buffers after the burst.
    let (trim, queue) = mpsc::sync_channel::<()>(1);
    if prod {
        thread::spawn(move || {
            while queue.recv().is_ok() {
                let start = std::time::Instant::now();
                while start.elapsed() < Duration::from_secs(15)
                    && queue.recv_timeout(Duration::from_secs(2)).is_ok()
                {}
                crate::host::trim();
            }
        });
    }
    let mut board_cache = crate::views::BoardDelta::default();
    let mut menu_cache: Option<(_, std::time::Instant, String)> = None;
    for mut r in server.incoming_requests() {
        let origin = head(&r, "Origin");
        let offered = head(&r, "X-AgentTempo-Core-Token");
        let url = r.url().to_owned();
        let (path, query) = url.split_once('?').unwrap_or((&url, ""));
        let op = path.strip_prefix("/api/v1/core/").unwrap_or("").to_owned();
        let method = r.method().as_str().to_owned();
        if prod
            && !matches!(head(&r,"Host").as_deref(),Some(h) if h==server.server_addr().to_string()||h=="localhost:4319")
            || shadow
                && (!matches!(method.as_str(), "GET" | "HEAD")
                    || crate::optional::route(&method, path)
                    || path.starts_with("/api/session-"))
        {
            reply(r, 403, json!({}));
            continue;
        }
        if origin.is_some() && !store::allowed(origin.as_deref()) {
            reply(r, 403, json!({"error":"Origin not allowed"}));
            continue;
        }
        if method == "OPTIONS" {
            reply(r, 204, V::Null);
            continue;
        }
        if (matches!(method.as_str(), "GET" | "HEAD")
            && (path == "/self-tools" || path.starts_with("/self-tools/")))
            || (method == "GET"
                && matches!(path, "/api/session-content-search" | "/api/session-preview"))
        {
            tools.start(r, &root, path, query);
            continue;
        }
        let Ok(degraded) = &recovery else {
            reply(
                r,
                503,
                json!({"error":"Core state unavailable","readOnly":true}),
            );
            continue;
        };
        if method == "GET" && path == "/api/still-reader/speech-token" {
            reply(r, 200, json!({"token":speech_token}));
            continue;
        }
        if method == "POST" && path == "/api/alert-config" {
            let mut buf = Vec::new();
            if r.as_reader().take(1_000_001).read_to_end(&mut buf).is_err() || buf.len() > 1_000_000
            {
                reply(r, 400, json!({}));
                continue;
            }
            match serde_json::from_slice::<V>(&buf) {
                Ok(body) if body.is_object() => reply(r, 200, live.configure(&body)),
                _ => reply(r, 400, json!({})),
            }
            continue;
        }
        if crate::optional::route(&method, path) {
            let auth = match path {
                "/api/still-reader/speech" => {
                    head(&r, "X-Reader-Speech-Token").as_deref() == Some(speech_token.as_str())
                }
                "/api/ai-session-search" | "/api/native-alert" | "/api/local-page" => true,
                _ => offered.as_deref() == Some(token.as_str()),
            };
            if method == "POST" && (!auth || origin.is_none()) {
                reply(r, 403, json!({"error":"Unauthorized local request"}));
                continue;
            }
            let limit = match path {
                "/api/v1/core/migrations/local-storage" => 1_000_000,
                "/api/ai-session-search" => 64000,
                "/api/still-reader/speech" => 12000,
                _ => 4096,
            };
            let mut bytes = Vec::new();
            if r.as_reader()
                .take(limit + 1)
                .read_to_end(&mut bytes)
                .is_err()
                || bytes.len() as u64 > limit
            {
                reply(r, 400, json!({}));
                continue;
            }
            let body = if bytes.is_empty() {
                json!({})
            } else if let Ok(v) = serde_json::from_slice::<V>(&bytes) {
                v
            } else {
                reply(r, 400, json!({}));
                continue;
            };
            let key = if path.starts_with("/api/replyloop/") {
                "replyloop"
            } else if path.starts_with("/api/jujian/") {
                "jujian"
            } else {
                path
            }
            .to_owned();
            let tasks = active.clone();
            {
                let mut busy = tasks.lock().unwrap();
                if busy.len() >= 2 || !busy.insert(key.clone()) {
                    reply(r, 429, json!({"error":"Worker busy"}));
                    continue;
                }
            }
            let root = root.clone();
            let path = path.to_owned();
            let token = token.clone();
            let live = live.clone();

            thread::spawn(move || {
                let (code, mut result) = crate::optional::invoke(&root, &path, body)
                    .unwrap_or((503, json!({"error":"Worker unavailable"})));
                if code == 200 && path.ends_with("/status") {
                    result["writeToken"] = json!(token);
                }
                if code == 200 && (path == "/api/v1/core/sessions" || result["imported"] == true) {
                    if let Some(host) = result["hostId"].as_str() {
                        live.refresh_remote(host)
                    } else {
                        live.refresh()
                    }
                    let s = &result["state"];

                    let mut event =
                        json!({"type":"state","revision":s["revision"],"updatedAt":s["updatedAt"]});
                    if result["imported"] == true {
                        event["migration"] = json!(true)
                    }
                    live.publish(&event);
                }
                tasks.lock().unwrap().remove(&key);
                reply(r, code, result);
            });
            continue;
        }
        if method == "GET" {
            match path {
                "/health" => {
                    reply(
                        r,
                        200,
                        json!({"ok":true,"service":"human-workstream-codex-adapter","alerts":live.alerts()}),
                    );
                    continue;
                }
                "/api/codex-project-sessions" => {
                    let id = crate::tools::param(query, "projectId");
                    if id.is_empty() {
                        reply(r, 400, json!({"error":"Project ID is required"}));
                        continue;
                    }
                    let tasks = active.clone();
                    {
                        let mut busy = tasks.lock().unwrap();
                        if !busy.insert("picker".into()) {
                            reply(r, 429, json!({"error":"Project lookup busy"}));
                            continue;
                        }
                    }
                    let live = live.clone();
                    thread::spawn(move || {
                        let result = live.project(&id);
                        tasks.lock().unwrap().remove("picker");
                        match result {
                            Ok(v) => reply(r, 200, v),
                            Err(_) => reply(r, 503, json!({"error":"Project unavailable"})),
                        }
                    });
                    continue;
                }
                "/api/page-presence" => {
                    if let Some(id) = query
                        .split('&')
                        .find_map(|x| x.strip_prefix("tabId="))
                        .filter(|x| !x.is_empty())
                    {
                        live.page(id.into(), subscribe(r))
                    } else {
                        reply(r, 400, json!({"error":"Missing tabId"}))
                    }
                    continue;
                }
                "/api/codex-sessions" | "/api/v1/core/views/focus" => {
                    if prod {
                        let _ = trim.try_send(());
                    }
                    if path == "/api/codex-sessions" && query.starts_with("view=native&since=") {
                        let since = query.trim_start_matches("view=native&since=");
                        match store::read(&root).and_then(|(bytes, state)| {
                            let snap = live.snapshot(&state, &[])?;
                            Ok(board_cache.response(since, snap, state, &bytes))
                        }) {
                            Ok(data) => reply(r, 200, data),
                            Err(_) => reply(r, 503, json!({"error":"Snapshot unavailable"})),
                        }
                        continue;
                    }
                    if path == "/api/codex-sessions" && query == "view=menu" {
                        let version = live.version();
                        if let Some((key, at, body)) = &menu_cache {
                            if *key == version && at.elapsed() < Duration::from_millis(2500) {
                                reply_json(r, 200, body.clone(), None);
                                continue;
                            }
                        }
                        match store::read(&root).and_then(|(_, s)| live.snapshot(&s, &[])) {
                            Ok(snapshot) => {
                                let body = crate::views::menu(&snapshot).to_string();
                                if body.len() <= 512 * 1024 {
                                    menu_cache =
                                        Some((version, std::time::Instant::now(), body.clone()))
                                }
                                reply_json(r, 200, body, None)
                            }
                            Err(_) => reply(r, 503, json!({"error":"Snapshot unavailable"})),
                        }
                        continue;
                    }
                    let retained = query
                        .split('&')
                        .filter_map(|x| x.strip_prefix("retain="))
                        .filter(|id| {
                            id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                        })
                        .take(200)
                        .map(str::to_owned)
                        .collect::<Vec<_>>();
                    match store::read(&root)
                        .and_then(|(_, s)| Ok((live.snapshot(&s, &retained)?, s)))
                    {
                        Ok((snap, state)) => {
                            let data = if path.ends_with("/focus") {
                                crate::views::focus(&state, &snap)
                            } else if query.split('&').any(|v| v == "priority=active") {
                                live.priority(snap)
                            } else if query.split('&').any(|v| v == "view=menu") {
                                crate::views::menu(&snap)
                            } else {
                                snap
                            };
                            reply(r, 200, data)
                        }
                        Err(_) => reply(r, 503, json!({"error":"Snapshot unavailable"})),
                    }
                    continue;
                }
                _ => {}
            }
        }
        match (method.as_str(), op.as_str()) {
            ("GET", "events") => {
                live.subscribe_state(r);
                continue;
            }
            ("GET", "state") => {
                match store::read(&root) {
                    Ok((_, state)) => reply(
                        r,
                        200,
                        json!({"state":state,"writeToken":token,"degraded":degraded}),
                    ),
                    Err(_) => reply(r, 503, json!({"error":"Unreadable fixture"})),
                }
                continue;
            }
            ("PUT", "state")
            | ("POST", "thread-read-state" | "overview-dismissals" | "session-moves") => {}
            _ => {
                reply(r, 404, json!({}));
                continue;
            }
        }
        if origin.is_none() || offered.as_deref() != Some(token.as_str()) {
            reply(
                r,
                403,
                json!({"error":"Core writes require an authorized local page"}),
            );
            continue;
        }
        let limit = if op == "state" { 2000000 } else { 4096 };
        let mut bytes = Vec::new();
        if r.as_reader()
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .is_err()
            || bytes.len() as u64 > limit
        {
            reply(r, 400, json!({}));
            continue;
        }
        let Ok(mut body) = serde_json::from_slice::<V>(&bytes) else {
            reply(r, 400, json!({}));
            continue;
        };
        let now = OffsetDateTime::now_utc();
        if op == "thread-read-state"
            && body["unread"] == true
            && body["unreadSince"].as_f64().unwrap_or(0.) <= 0.
        {
            body["unreadSince"] = json!(now.unix_timestamp_nanos() / 1000000)
        }
        let req = json!({"op":op,"token":offered,"origin":origin,"body":body,"ifMatch":head(&r,"If-Match"),"now":now.format(&Rfc3339)?});
        match store::commit(&root, &req, &token) {
            Ok(mut out) => {
                let status = out["status"].as_u64().unwrap_or(500) as u16;
                if status == 200 {
                    live.publish(&out["event"]);
                }
                out.as_object_mut().unwrap().remove("event");
                out.as_object_mut().unwrap().remove("status");
                reply(r, status, out)
            }
            Err(_) => reply(r, 503, json!({"error":"State write failed"})),
        }
    }
    Ok(())
}
