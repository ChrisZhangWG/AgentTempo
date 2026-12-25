use crate::{index::Result, store, views};
use serde_json::{json, Value as V};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
pub fn now() -> Result<String> {
    Ok(time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339)?)
}
pub fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}
fn availability(dir: &str) -> V {
    let p = Path::new(dir);
    let label = if dir.starts_with("ssh://") {
        "Create remote sessions in Codex"
    } else if !p.is_absolute() {
        "Project not connected"
    } else if !p.exists() && dir.starts_with("/Volumes/") {
        "Drive disconnected"
    } else if !p.is_dir()
        || !std::ffi::CString::new(p.as_os_str().as_encoded_bytes()).is_ok_and(|s| {
            // Same read and traversal check as the previous adapter. No directory enumeration.
            unsafe { libc::access(s.as_ptr(), libc::R_OK | libc::X_OK) == 0 }
        })
    {
        "Folder unavailable"
    } else {
        "Ready"
    };
    json!({"available":label=="Ready","label":label})
}
struct Client {
    proc: Child,
    rx: mpsc::Receiver<V>,
    seq: u64,
}
impl Drop for Client {
    fn drop(&mut self) {
        self.proc.stdin.take();
        for _ in 0..150 {
            if let Ok(Some(_)) = self.proc.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(20))
        }
        let _ = self.proc.kill();
        let _ = self.proc.wait();
    }
}
impl Client {
    fn new() -> Result<Self> {
        let mut proc =
            Command::new(std::env::var_os("CODEX_EXECUTABLE").ok_or("No Codex executable")?)
                .args(["app-server", "--listen", "stdio://"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()?;
        let (tx, rx) = mpsc::sync_channel(8);
        let out = proc.stdout.take().unwrap();
        thread::spawn(move || {
            for line in BufReader::new(out)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Ok(v) = serde_json::from_str::<V>(&line) {
                    if v["id"].is_u64() && tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        let mut client = Client { proc, rx, seq: 0 };
        client.call("initialize",json!({"clientInfo":{"name":"agenttempo","title":"AgentTempo","version":"1.0"},"capabilities":{"experimentalApi":true}}))?;
        writeln!(
            client.proc.stdin.as_mut().unwrap(),
            "{}",
            json!({"method":"initialized","params":{}})
        )?;
        Ok(client)
    }
    fn call(&mut self, method: &str, params: V) -> Result<V> {
        self.seq += 1;
        writeln!(
            self.proc.stdin.as_mut().unwrap(),
            "{}",
            json!({"method":method,"params":params,"id":self.seq})
        )?;
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            let v = self
                .rx
                .recv_timeout(end.saturating_duration_since(Instant::now()))?;
            if v["id"] == self.seq {
                if let Some(msg) = v["error"]["message"].as_str() {
                    return Err(msg.into());
                }
                return Ok(v["result"].clone());
            }
        }
    }
}
fn valid(t: &V, r: &V) -> bool {
    t["id"] == r["threadId"]
        && t["projectId"] == r["projectId"]
        && t["cwd"]
            .as_str()
            .and_then(|a| Path::new(a).canonicalize().ok())
            .is_some_and(|a| {
                Some(a)
                    == r["root"]
                        .as_str()
                        .and_then(|b| Path::new(b).canonicalize().ok())
            })
}
fn verify(r: &V, resume: bool, history: bool) -> Result<()> {
    let mut params = json!({"threadId":r["threadId"]});
    if resume {
        params["excludeTurns"] = json!(true)
    } else if history {
        params["includeTurns"] = json!(true)
    }
    let t = Client::new()?.call(
        if resume {
            "thread/resume"
        } else {
            "thread/read"
        },
        params,
    )?;
    if !valid(&t["thread"], r) || (history && t["thread"]["historyMode"] != "paginated") {
        return Err("Saved project mismatch".into());
    }
    Ok(())
}
fn save(path: &Path, r: &V) -> Result<()> {
    store::atomic(path, &serde_json::to_vec(r)?, false)
}
fn create(path: &Path, r: &mut V) -> Result<()> {
    let mut c = Client::new()?;
    let mut projects = vec![];
    let mut params = json!({});
    loop {
        let page = c.call("project/list", params)?;
        projects.extend(
            views::rows(&page["data"])
                .filter(|p| {
                    views::rows(&p["roots"]).any(|v| {
                        v["path"].as_str().is_some_and(|a| {
                            a.trim_end_matches('/')
                                == r["root"].as_str().unwrap().trim_end_matches('/')
                        })
                    })
                })
                .cloned(),
        );
        if page["nextCursor"].as_str().is_none_or(str::is_empty) {
            break;
        }
        params = json!({"cursor":page["nextCursor"]});
    }
    if projects.iter().any(|p| p["name"] == r["title"]) {
        projects.retain(|p| p["name"] == r["title"])
    }
    if projects.len() != 1
        || !projects[0]["id"].is_string()
        || availability(r["root"].as_str().unwrap())["available"] != true
    {
        return Err("Ambiguous project".into());
    }
    r["phase"] = json!("starting");
    save(path, r)?;
    let t=&c.call("thread/start",json!({"cwd":r["root"],"projectId":projects[0]["id"],"ephemeral":false,"historyMode":"paginated"}))?["thread"];
    if !t["id"].as_str().is_some_and(uuid) {
        return Err("Missing identity".into());
    }
    r["threadId"] = t["id"].clone();
    r["projectId"] = projects[0]["id"].clone();
    r["phase"] = json!("created");
    save(path, r)?;
    if !valid(t, r) || t["historyMode"] != "paginated" {
        return Err("Wrong workspace".into());
    }
    c.call(
        "thread/name/set",
        json!({"threadId":r["threadId"],"name":r["provisionalName"]}),
    )?;
    let t = &c.call("thread/read", json!({"threadId":r["threadId"]}))?["thread"];
    if !valid(t, r) || t["historyMode"] != "paginated" {
        return Err("Wrong persisted workspace".into());
    }
    let file = Path::new(t["path"].as_str().ok_or("No rollout")?);
    drop(c);
    for _ in 0..150 {
        if file.metadata().is_ok_and(|m| m.is_file() && m.len() > 0) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(100))
    }
    Err("Not saved".into())
}
pub fn dispatch(root: &Path, path: &str, b: &V, test: bool) -> Result<(u16, V)> {
    let (bytes, state) = store::read(root)?;
    let work = &state["workstreams"];
    let roots = &work["projectRoots"];
    if path.ends_with("availability") {
        let mut a = json!({});
        for id in views::rows(&work["items"]).filter_map(|p| p["id"].as_str()) {
            a[id] = availability(roots[id].as_str().unwrap_or(""))
        }
        return Ok((200, json!({"projects":a})));
    }
    let dir = store::history(root, "session-launches")?;
    if path == "titles" {
        for e in fs::read_dir(dir)? {
            let p = e?.path();
            if p.extension().and_then(|v| v.to_str()) != Some("json")
                || !p.file_stem().and_then(|s| s.to_str()).is_some_and(uuid)
                || !p.symlink_metadata()?.is_file()
            {
                continue;
            }
            let Ok(mut r) = serde_json::from_slice::<V>(&fs::read(&p)?) else {
                continue;
            };
            if r["phase"] != "ready" || r["titled"] == true {
                continue;
            }
            let Some(t) = views::rows(&b["threads"]).find(|t| t["id"] == r["threadId"]) else {
                continue;
            };
            let Some(text) = t["preview"].as_str().filter(|s| !s.trim().is_empty()) else {
                continue;
            };
            if t["name"] == r["provisionalName"] && !test {
                let name = text
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(72)
                    .collect::<String>();
                Client::new()?.call("thread/name/set", json!({"threadId":t["id"],"name":name}))?;
            }
            r["titled"] = json!(true);
            save(&p, &r)?
        }
        return Ok((200, json!({"ok":true})));
    }
    let id = b["requestId"].as_str().unwrap_or("");
    let w = b["workstreamId"].as_str().unwrap_or("");
    if !uuid(id) || w.is_empty() || !(b["taskId"].is_null() || b["taskId"].is_string()) {
        return Ok((400, json!({"error":"Invalid creation request"})));
    }
    let Some(project) = views::rows(&work["items"]).find(|p| p["id"] == w) else {
        return Ok((422, json!({"error":"Project not connected"})));
    };
    let folder = roots[w].as_str().unwrap_or("");
    let task = &b["taskId"];
    if !task.is_null()
        && !views::rows(&state["timeline"]["tasks"])
            .any(|t| t["id"] == *task && t["workstreamId"] == w)
    {
        return Ok((409, json!({"error":"Task changed"})));
    }
    let path = dir.join(format!("{id}.json"));
    let mut r = if path.try_exists()? {
        if !path.symlink_metadata()?.is_file() {
            return Err("Invalid receipt".into());
        }
        serde_json::from_slice::<V>(&fs::read(&path)?)?
    } else {
        json!({"requestId":id,"workstreamId":w,"taskId":task,"root":folder,"title":project["title"],"phase":"preparing","createdAt":time::OffsetDateTime::now_utc().unix_timestamp_nanos()/1000000,"provisionalName":"New session"})
    };
    if r["root"] != folder || r["workstreamId"] != w || r["taskId"] != *task {
        return Ok((409, json!({"error":"Project changed"})));
    }
    let available = availability(folder);
    if available["available"] != true {
        return Ok((422, json!({"error":available["label"]})));
    }
    if r["phase"] == "created" && !test {
        match verify(&r, true, false) {
            Ok(()) => r["phase"] = json!("ready"),
            Err(e)
                if r["linked"] != true
                    && e.to_string()
                        == format!(
                            "no rollout found for thread id {}",
                            r["threadId"].as_str().unwrap_or("")
                        ) =>
            {
                let t = &Client::new()?.call("thread/read", json!({"threadId":r["threadId"]}))?
                    ["thread"];
                if !valid(t, &r)
                    || t["preview"].as_str().is_some_and(|s| !s.is_empty())
                    || t["status"]["type"] == "active"
                {
                    return Err("Unconfirmed draft".into());
                }
                let old = r["threadId"].take();
                store::set_item(
                    &mut r,
                    "supersededThreadIds",
                    old.as_str().ok_or("Missing draft")?,
                    true,
                );
                r["projectId"] = V::Null;
                r["phase"] = json!("preparing")
            }
            Err(e) => return Err(e),
        }
        save(&path, &r)?
    }
    if r["phase"] == "preparing" {
        save(&path, &r)?;
        let start = Instant::now();
        if test {
            writeln!(
                fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(root.join("actions.log"))?,
                "create"
            )?;
            r["threadId"] = json!("11111111-1111-4111-8111-111111111111");
            r["projectId"] = json!("native-course");
        } else {
            create(&path, &mut r)?
        }
        let persisted = Instant::now();
        if !test {
            verify(&r, false, true)?
        }
        r["timingsMs"] = json!({"nativeCreate":persisted.duration_since(start).as_millis(),"savedHistoryCheck":persisted.elapsed().as_millis()});
        r["phase"] = json!("ready");
        save(&path, &r)?
    }
    if r["phase"] != "ready" {
        return Ok((
            409,
            json!({"error":"Unconfirmed launch","code":"session_creation_needs_new_request"}),
        ));
    }
    let t = r["threadId"]
        .as_str()
        .filter(|s| uuid(s))
        .ok_or("Missing verified thread")?
        .to_string();
    let mut saved = state.clone();
    if r["linked"] == true {
        if !test {
            verify(&r, false, false)?
        }
    } else {
        saved["memberships"]["primaryAssignments"][&t] = json!(w);
        store::show(&mut saved, w, &t);
        store::set_item(&mut saved["overview"]["dismissedThreads"], w, &t, false);
        if let Some(m) = saved["attention"]["hiddenThreads"].as_object_mut() {
            m.shift_remove(&t);
        }
        if !task.is_null() {
            for item in saved["timeline"]["tasks"].as_array_mut().unwrap() {
                if item["id"] == *task {
                    store::set_item(item, "sessionIds", &t, true)
                }
            }
        }
        saved = store::save(root, bytes, state, saved, &now()?, false)?;
        r["linked"] = json!(true);
        save(&path, &r)?
    }
    let url = format!("codex://threads/{t}");
    let opened = !test
        && std::env::var_os("AT_NO_OPEN").is_none()
        && Command::new("/usr/bin/open")
            .arg(&url)
            .status()
            .is_ok_and(|s| s.success());
    Ok((
        200,
        json!({"state":saved,"threadId":t,"projectId":r["projectId"],"url":url,"opened":opened}),
    ))
}
