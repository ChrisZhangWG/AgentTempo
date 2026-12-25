// Native event watcher with separate fixture and live data providers.
use crate::{index::Result, remote, store, views, watch};
use serde_json::{json, Map, Value as V};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        mpsc::{self, SyncSender},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
#[derive(Default)]
struct Model {
    names: Arc<std::collections::HashMap<String, String>>,
    weekly: Option<(i64, u8, i64)>,
    turns: crate::activation::Turns,
    floor: u64,
    pending: std::collections::HashMap<String, u64>,
    listeners: Vec<SyncSender<String>>,
    app: V,
    updates: V,
    refresh: Option<thread::Thread>,
    remote_refresh: std::collections::HashMap<String, SyncSender<()>>,
    generation: u64,
    alerts: crate::alerts::Alerts,
    files: Map<String, V>,
    pages: Vec<(String, SyncSender<String>)>,
    catalog: remote::Catalog,
}
pub struct Live {
    root: PathBuf,
    model: Arc<Mutex<Model>>,
}
fn fixture(path: &Path, empty: V) -> Result<V> {
    if !path.try_exists()? {
        return Ok(empty);
    }
    if !path.symlink_metadata()?.is_file() {
        return Err("Expected regular fixture".into());
    }
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
// Newer clients write project changes to SQLite before the legacy JSON export.
// Read just the catalog keys, retaining JSON fallback for older installations.
fn project_registry(base: &Path) -> Result<V> {
    let mut registry = fixture(&base.join(".codex-global-state.json"), json!({}))?;
    if let Ok(Some(db)) = crate::activation::open(base, ".codex-global-state.sqlite") {
        if let Ok(mut query) = db.prepare("SELECT key,value FROM settings WHERE key IN ('local-projects','project-order','thread-project-assignments')") {
            let records = query.query_map([], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?)))?;
            for (key, raw) in records.flatten() {
                if let Ok(value) = serde_json::from_str::<V>(&raw) {
                    if (key == "project-order" && value.is_array()) || (key != "project-order" && value.is_object()) {
                        registry[key] = value;
                    }
                }
            }
        }
    }
    Ok(registry)
}

// ChatGPT conversations are not Codex rollouts. Only include explicitly saved
// title links when the current project still has the same ChatGPT backing.
fn add_chat_links(root: &Path, registry: &V, threads: &mut Vec<V>) {
    let Ok(links) = fixture(&root.join("chatgpt-links.json"), V::Null) else {
        return;
    };
    for link in views::rows(&links) {
        let (Some(id), Some(project), Some(title), Some(backing)) = (
            link["id"].as_str(),
            link["projectId"].as_str(),
            link["title"].as_str(),
            link["chatGptProjectId"].as_str(),
        ) else {
            continue;
        };
        let item = &registry["local-projects"][project];
        if !crate::sessions::uuid(id)
            || title.trim().is_empty()
            || backing.is_empty()
            || item["chatGptBacking"]["projectId"] != backing
            || threads.iter().any(|row| row["id"] == id)
        {
            continue;
        }
        threads.push(
            json!({"id":id,"name":title,"state":"chatgpt","currentTask":"ChatGPT",
            "projectId":project,"cwd":item["rootPaths"][0],"recencyAt":link["updatedAt"]}),
        );
    }
}

// Codex appends title changes independently of the chat rollout. Read only
// on index events, ignoring incomplete writes and never following symlinks.
fn read_names(path: &Path) -> std::io::Result<std::collections::HashMap<String, String>> {
    use std::io::{BufRead, BufReader};
    use std::os::unix::fs::OpenOptionsExt;
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let mut names = std::collections::HashMap::new();
    if !file.metadata()?.is_file() {
        return Ok(names);
    }
    for line in BufReader::new(file).split(b'\n') {
        let Ok(row) = serde_json::from_slice::<V>(&line?) else {
            continue;
        };
        if let (Some(id), Some(name)) = (row["id"].as_str(), row["thread_name"].as_str()) {
            let name = name.trim();
            if id.len() == 36 && !name.is_empty() {
                names.insert(id.to_owned(), name.to_owned());
            }
        }
    }
    Ok(names)
}

impl Live {
    pub fn start(root: &Path) -> Result<Self> {
        let live = Self {
            root: root.into(),
            model: Default::default(),
        };
        let dir = crate::host::home(root).join(".codex/sessions");
        if !dir.is_dir() || store::read(root).is_err() {
            return Ok(live);
        }
        if !dir.canonicalize()?.starts_with(crate::host::home(root)) {
            return Err("Fixture escaped home".into());
        }
        live.model.lock().unwrap().floor = store::completion_floor(root)?;
        live.model.lock().unwrap().turns.floor = store::activation_floor(root)?;
        if !crate::host::shadow() {
            store::archived_activation_floor(root)?;
        }
        let mut retained = views::retained(&store::read(root)?.1);
        let home = root.to_owned();
        let shared = live.model.clone();
        let (notify, queue) = mpsc::sync_channel(16);
        let isolated = root.to_owned();
        thread::spawn(move || {
            for payload in queue {
                let _ = crate::optional::invoke(&isolated, "/api/native-alert", payload);
            }
        });
        let (tx, rx) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut ready = false;
            let names_path = dir.with_file_name("session_index.jsonl");
            let _ = watch::observe(
                &dir,
                Some(&names_path),
                || {
                    flush(&home, &mut shared.lock().unwrap());
                    if let Ok((_, state)) = store::read(&home) {
                        retained = views::retained(&state)
                    }
                    retained.clone()
                },
                |v| {
                    if v["namesChanged"] == true {
                        if let Ok(names) = read_names(&names_path) {
                            let mut model = shared.lock().unwrap();
                            if *model.names != names {
                                model.names = Arc::new(names);
                                if ready {
                                    changed(&mut model);
                                }
                            }
                        }
                        return;
                    }
                    if v["ready"] == true {
                        flush(&home, &mut shared.lock().unwrap());
                        ready = true;
                        let _ = tx.try_send(());
                        return;
                    }
                    let mut model = shared.lock().unwrap();

                    if let Some(p) = v["removed"].as_str() {
                        model.files.shift_remove(p);
                    } else if let Some(p) = v["rolloutPath"].as_str() {
                        if model.files.get(p).is_none_or(|old| {
                            old["id"] != v["id"]
                                || old["latestTaskCompletedAt"] != v["latestTaskCompletedAt"]
                                || old["latestUserMessageAt"] != v["latestUserMessageAt"]
                                || old["delegatedAt"] != v["delegatedAt"]
                        }) {
                            observe_completion(&mut model, v);
                            if ready {
                                flush(&home, &mut model)
                            }
                        }
                        if !crate::host::shadow() && ready && !model.pages.is_empty() {
                            if let Some(payload) = model.alerts.transition(model.files.get(p), v) {
                                let _ = notify.try_send(payload);
                            }
                        }
                        // Keep activity timestamps fresh for manual reads, but match
                        // the original visibleSignal before waking both UI clients.
                        let mut row = v.clone();
                        let mut quota_changed = false;
                        if let Some(raw) = row.as_object_mut().and_then(|r| r.remove("_weekly")) {
                            if let Ok((at, left, reset)) =
                                serde_json::from_value::<(i64, u8, i64)>(raw)
                            {
                                if model.weekly.is_none_or(|old| at > old.0) {
                                    quota_changed = model.weekly.is_none_or(|old| {
                                        (old.1, old.2) != (left, reset)
                                            || (left == 0 && at / 60000 != old.0 / 60000)
                                    });
                                    model.weekly = Some((at, left, reset));
                                }
                            }
                        }
                        let previous = model.files.insert(p.into(), row);
                        if !quota_changed && previous.is_some_and(|old| !visible_change(&old, v)) {
                            return;
                        }
                    }
                    if ready {
                        changed(&mut model)
                    }
                },
            );
        });
        if crate::host::active() {
            adapters(root, &live.model)?
        }
        rx.recv_timeout(Duration::from_secs(45))?;
        crate::host::trim();
        Ok(live)
    }
    pub fn refresh_remote(&self, host: &str) {
        if let Some(tx) = self.model.lock().unwrap().remote_refresh.get(host) {
            let _ = tx.try_send(());
        }
    }
    pub fn refresh(&self) {
        if let Some(t) = &self.model.lock().unwrap().refresh {
            t.unpark()
        }
    }
    pub fn configure(&self, body: &V) -> V {
        self.model.lock().unwrap().alerts.configure(body)
    }
    pub fn alerts(&self) -> V {
        self.model.lock().unwrap().alerts.health()
    }
    pub fn page(&self, id: String, tx: SyncSender<String>) {
        let mut m = self.model.lock().unwrap();
        m.pages
            .retain(|(old, tx)| *old != id && tx.try_send(": keepalive\n\n".into()).is_ok());
        if m.pages.len() < 32 {
            m.pages.push((id, tx))
        }
    }
    pub fn subscribe_state(&self, r: tiny_http::Request) {
        let mut m = self.model.lock().unwrap();
        if m.listeners.len() >= 16 {
            m.listeners.retain(|tx| tx.try_send(String::new()).is_ok());
        }
        if m.listeners.len() < 16 {
            m.listeners.push(crate::http::subscribe(r))
        } else {
            let _ = r.respond(tiny_http::Response::empty(503));
        }
    }
    pub fn publish(&self, event: &V) {
        publish(&mut self.model.lock().unwrap(), event);
    }
    pub fn version(&self) -> (u64, Vec<Option<(u64, i64, i64, u64)>>) {
        use std::os::unix::fs::MetadataExt;
        let generation = self.model.lock().unwrap().generation;
        let files = [
            "core-v1.json",
            "chatgpt-links.json",
            ".codex/.codex-global-state.sqlite",
            ".codex/.codex-global-state.sqlite-wal",
            ".codex/.codex-global-state.json",
            ".codex/app.json",
            ".codex/remote.json",
            ".codex/runtime.json",
        ]
        .into_iter()
        .map(|p| {
            if p.starts_with(".codex/") {
                crate::host::home(&self.root)
            } else {
                &self.root
            }
            .join(p)
            .symlink_metadata()
            .ok()
            .map(|m| (m.ino(), m.mtime(), m.mtime_nsec(), m.len()))
        })
        .collect();
        (generation, files)
    }
    pub fn snapshot(&self, state: &V, extra: &[String]) -> Result<V> {
        let base = crate::host::home(&self.root).join(".codex");
        let registry = project_registry(&base)?;
        let mut keep = views::retained(state);
        keep.extend_from_slice(extra);
        let app = if crate::host::active() {
            self.model.lock().unwrap().app.clone()
        } else if base.join("runtime.json").is_file() {
            let mut command = std::process::Command::new(std::env::current_exe()?);
            command
                .arg("simulate")
                .current_dir(&self.root)
                .env_clear()
                .env("HOME", &self.root)
                .env("PATH", std::env::var_os("PATH").unwrap_or_default());
            crate::runtime::collect(command, &keep)
                .unwrap_or_else(|_| json!({"ok":false,"threads":[],"error":"Codex unavailable"}))
        } else {
            fixture(&base.join("app.json"), json!({"ok":true,"threads":[]}))?
        };
        let updates = if crate::host::active() {
            self.model.lock().unwrap().updates.clone()
        } else {
            fixture(&base.join("remote.json"), json!({}))?
        };
        let (mut files, remote, weekly, names) = {
            let mut m = self.model.lock().unwrap();
            (
                m.files.clone(),
                m.catalog.merge(&registry, &updates),
                m.weekly,
                m.names.clone(),
            )
        };
        if (!crate::host::active() || !extra.is_empty()) && files.len() >= 100 {
            let present = files
                .values()
                .chain(views::rows(&app["threads"]))
                .chain(views::rows(&remote["threads"]))
                .filter_map(|t| t["id"].as_str())
                .collect::<std::collections::HashSet<_>>();
            let missing = keep
                .iter()
                .map(String::as_str)
                .filter(|id| id.len() == 36 && !present.contains(id))
                .collect();
            drop(present);
            watch::supplement(&base.join("sessions"), &missing, &mut files)?;
        }
        let quota =
            weekly.map(|(at, remaining, reset)| json!({"remaining":remaining,"resetsAt":reset,"observedAt":at / 1000}));
        let (mut threads, count) =
            views::merge(files.into_iter().map(|(_, v)| v), &app, &remote, &keep);
        for row in &mut threads {
            if row["hostId"].is_null() {
                if let Some(name) = row["id"].as_str().and_then(|id| names.get(id)) {
                    if name != "New session" && row["name"] != *name {
                        row["name"] = json!(name);
                    }
                }
            }
        }
        let projects = views::projects(&registry, &remote, &threads);
        add_chat_links(&self.root, &registry, &mut threads);
        let mut hidden = std::collections::HashSet::new();
        let receipts = self.root.join("session-launches");
        if receipts.is_dir() && receipts.canonicalize()?.starts_with(&self.root) {
            for entry in fs::read_dir(receipts)? {
                let path = entry?.path();
                if path.extension().is_none_or(|e| e != "json")
                    || path.file_stem().is_none_or(|s| s.len() != 36)
                {
                    continue;
                }
                let Ok(v) = fixture(&path, V::Null) else {
                    continue;
                };
                hidden.extend(
                    views::rows(&v["supersededThreadIds"])
                        .filter_map(V::as_str)
                        .map(str::to_owned),
                );
                if v["phase"] != "ready" && v["linked"] != true {
                    if let Some(id) = v["threadId"].as_str() {
                        hidden.insert(id.to_string());
                    }
                }
            }
        }
        threads.retain(|t| !hidden.contains(t["id"].as_str().unwrap_or_default()));
        let mut counts = json!({});
        for t in &threads {
            if let Some(k) = t["state"].as_str() {
                counts[k] = json!(counts[k].as_u64().unwrap_or(0) + 1)
            }
        }
        let mut app_info = json!({"ok":app["ok"],"count":views::rows(&app["threads"]).count()});
        if let Some(error) = app.get("error") {
            app_info["error"] = error.clone()
        }
        let mut result = json!({"codexWeekly":quota,"generatedAt":OffsetDateTime::now_utc().format(&Rfc3339)?,"threads":null,"counts":counts,"projects":projects,"projectsAuthoritative":registry["local-projects"].is_object(),
 "sources":{"remote":remote["sources"],"appServer":app_info,"jsonl":{"ok":true,"count":count}},
 "config":{"newProjectRoot":crate::host::home(&self.root).join("Documents/codex projects/New project")}});
        result["threads"] = V::Array(threads);
        Ok(result)
    }
}

impl Live {
    pub fn priority(&self, mut snapshot: V) -> V {
        let m = self.model.lock().unwrap();
        let mut priority = 0;
        let mut counts = json!({});
        if let Some(threads) = snapshot["threads"].as_array_mut() {
            for t in threads {
                if matches!(t["state"].as_str(), Some("running" | "waiting" | "stale")) {
                    if let Some(updated) = t["rolloutPath"].as_str().and_then(|p| m.files.get(p)) {
                        priority += 1;
                        for k in [
                            "state",
                            "reason",
                            "waitingKind",
                            "completionScope",
                            "recencyAt",
                            "currentTask",
                            "attachedThread",
                            "forkedFromId",
                            "latestUserMessageAt",
                            "latestMessageAt",
                            "latestTaskStartedAt",
                            "latestTaskCompletedAt",
                        ] {
                            if let Some(v) = updated.get(k) {
                                t[k] = v.clone()
                            } else if let Some(obj) = t.as_object_mut() {
                                obj.shift_remove(k);
                            }
                        }
                    }
                }
                if let Some(k) = t["state"].as_str() {
                    counts[k] = json!(counts[k].as_u64().unwrap_or(0) + 1)
                }
            }
        }
        snapshot["counts"] = counts;
        snapshot["refresh"] = json!({"tier":"active-first","priorityCount":priority});
        snapshot
    }
    pub fn project(&self, id: &str) -> Result<V> {
        use rusqlite::{params, Connection, OpenFlags};
        let base = crate::host::home(&self.root).join(".codex");
        let reg = project_registry(&base)?;
        if id.starts_with("ssh-folder-")
            || views::rows(&reg["remote-projects"]).any(|p| p["id"] == id)
        {
            let updates = if crate::host::active() {
                self.model.lock().unwrap().updates.clone()
            } else {
                fixture(&base.join("remote.json"), json!({}))?
            };
            let remote = self.model.lock().unwrap().catalog.merge(&reg, &updates);
            let project = views::rows(&remote["projects"])
                .find(|p| p["id"] == id)
                .ok_or("Missing remote project")?;
            if !views::rows(&remote["sources"])
                .any(|s| s["hostId"] == project["hostId"] && s["ok"] == true)
            {
                return Err("Remote host unavailable".into());
            }
            return Ok(
                json!({"threads":views::rows(&remote["threads"]).filter(|t|t["projectId"]==id).collect::<Vec<_>>()}),
            );
        }
        let project = &reg["local-projects"][id];
        if !project.is_object() {
            return Err("Codex project is unavailable".into());
        }
        let dbpath = base.join("state_5.sqlite").canonicalize()?;
        if !dbpath.starts_with(&base) {
            return Err("Invalid database".into());
        }
        let db = Connection::open_with_flags(dbpath, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut stmt=db.prepare("SELECT t.id,coalesce(nullif(t.name,''),nullif(t.title,''),nullif(t.preview,''),'Untitled Codex thread'),nullif(t.preview,''),nullif(t.cwd,''),t.project_id,t.source,coalesce(t.recency_at,0),t.rollout_path FROM threads t WHERE t.archived=0 AND coalesce(t.attached_thread_parent_id,'')='' AND (t.project_id=?1 OR t.project_id IN (SELECT id FROM projects WHERE name=?2) OR t.id IN (SELECT key FROM json_each(?3) WHERE json_extract(value,'$.projectId')=?1 AND json_extract(value,'$.projectKind')='local'))")?;
        let assignments = &reg["thread-project-assignments"];
        let mut cursor = stmt.query(params![
            id,
            project["name"].as_str(),
            assignments.to_string()
        ])?;
        let mut threads = vec![];
        while let Some(row) = cursor.next()? {
            let tid: String = row.get(0)?;
            let cwd: Option<String> = row.get(3)?;
            let owner: Option<String> = row.get(4)?;
            let a = &assignments[&tid];
            if !a.is_null() {
                if a["projectKind"] != "local" || a["projectId"] != id {
                    continue;
                }
            } else if owner.as_deref() != Some(id) {
                if owner
                    .as_ref()
                    .is_some_and(|k| reg["local-projects"].get(k).is_some())
                    || !views::rows(&project["rootPaths"])
                        .filter_map(V::as_str)
                        .any(|s| {
                            let root = s.trim_end_matches('/');
                            !root.is_empty()
                                && cwd.as_ref().is_some_and(|c| {
                                    c == root || c.starts_with(&format!("{root}/"))
                                })
                        })
                {
                    continue;
                }
            }
            let source: V =
                serde_json::from_str(&row.get::<_, Option<String>>(5)?.unwrap_or_default())
                    .unwrap_or_default();
            if views::internal(&json!({"source":source})) {
                continue;
            }
            let latest = row
                .get::<_, Option<String>>(7)?
                .and_then(|p| Path::new(&p).canonicalize().ok())
                .filter(|p| p.starts_with(&base) && p.is_file())
                .and_then(|p| crate::rollout::Cursor::default().read(&p).ok())
                .and_then(|v| v["latestMessageAt"].as_i64())
                .unwrap_or_default();
            threads.push(json!({"id":tid,"name":row.get::<_,String>(1)?,"currentTask":row.get::<_,Option<String>>(2)?,"cwd":cwd,"projectId":id,"latestMessageAt":latest,"recencyAt":row.get::<_,i64>(6)?,"state":"stale","reason":"Thread is stored but not loaded in this App Server"}));
        }
        let mut links = Vec::new();
        add_chat_links(&self.root, &reg, &mut links);
        threads.extend(links.into_iter().filter(|t| t["projectId"] == id));
        Ok(json!({"threads":threads}))
    }
}

fn observe_completion(m: &mut Model, v: &V) {
    m.turns.observe(v);
    let (Some(id), Some(at)) = (v["id"].as_str(), v["latestTaskCompletedAt"].as_u64()) else {
        return;
    };
    if at == 0 || at < m.floor || id.is_empty() || views::internal(v) {
        return;
    }
    let entry = m.pending.entry(id.to_owned()).or_default();
    *entry = (*entry).max(at);
}
fn flush(root: &Path, m: &mut Model) {
    if m.pending.is_empty() && m.turns.pending.is_empty() {
        return;
    }
    match store::completions(root, &m.pending, &mut m.turns) {
        Ok(event) => {
            m.pending.clear();
            if let Some(event) = event {
                publish(m, &event)
            }
        }
        Err(e) => eprintln!("Pending completion write will retry on reconciliation: {e}"),
    }
}
fn publish(m: &mut Model, event: &V) {
    let rev = &event["revision"];
    m.pages.retain(|(id, tx)| {
        id.starts_with("menu-")
            || tx
                .try_send(format!("event: board-revision\ndata: {rev}\n\n"))
                .is_ok()
    });
    m.listeners.retain(|tx| {
        tx.try_send(format!("event: state\ndata: {event}\n\n"))
            .is_ok()
    });
}
fn changed(m: &mut Model) {
    m.generation = m.generation.wrapping_add(1);
    m.pages.retain(|(_, tx)| {
        !matches!(
            tx.try_send("event: sessions-changed\ndata: refresh\n\n".into()),
            Err(mpsc::TrySendError::Disconnected(_))
        )
    });
}
fn adapters(root: &Path, model: &Arc<Mutex<Model>>) -> Result<()> {
    let registry = fixture(
        &crate::host::home(root).join(".codex/.codex-global-state.json"),
        json!({}),
    )?;
    let hosts = views::rows(&registry["remote-projects"])
        .filter_map(|p| p["hostId"].as_str())
        .filter(|s| s.starts_with("remote-ssh-discovered:"))
        .collect::<std::collections::BTreeSet<_>>();
    let mut ready = vec![];
    for h in hosts {
        let host = h.to_owned();
        let dir = root.to_owned();
        let registry = registry.clone();
        let shared = model.clone();
        let (tx, rx) = mpsc::sync_channel(1);
        ready.push(rx);
        thread::spawn(move || {
            let (wake, events) = mpsc::sync_channel(1);
            if !crate::host::shadow() {
                shared
                    .lock()
                    .unwrap()
                    .remote_refresh
                    .insert(host.clone(), wake.clone());
                let alias = host.clone();
                thread::spawn(move || {
                    let mut delay = 2;
                    loop {
                        let _ = remote::watch(&alias, |_| {
                            delay = 2;
                            let _ = wake.try_send(());
                            Ok(())
                        });
                        thread::sleep(Duration::from_secs(delay));
                        delay = (delay * 2).min(60);
                    }
                });
            }
            let mut failures = 0u32;
            loop {
                let data = match remote::fetch(&host) {
                    Ok(snapshot) => {
                        failures = 0;
                        snapshot
                    }
                    Err(_) => {
                        failures = failures.saturating_add(1);
                        if failures == 1 && !crate::host::shadow() {
                            // Keep the last good state during one short retry.
                            thread::sleep(Duration::from_millis(350));
                            continue;
                        }
                        json!("SSH unavailable")
                    }
                };
                {
                    let mut m = shared.lock().unwrap();
                    if m.updates[&host] != data {
                        m.updates[&host] = data;
                        let Model {
                            catalog, updates, ..
                        } = &mut *m;
                        let snapshot = catalog.merge(&registry, updates);
                        for row in views::rows(&snapshot["threads"]) {
                            observe_completion(&mut m, row)
                        }
                        flush(&dir, &mut m);
                        changed(&mut m)
                    }
                }
                let _ = tx.try_send(());
                if crate::host::shadow() {
                    break;
                }
                let interval = if failures == 0 {
                    60
                } else {
                    (2u64 << failures.min(5)).min(60)
                };
                if events.recv_timeout(Duration::from_secs(interval)).is_ok() {
                    thread::sleep(Duration::from_millis(250));
                    let _ = events.try_recv();
                }
            }
        });
    }
    let shared = model.clone();
    let dir = root.to_owned();
    let (tx, rx) = mpsc::sync_channel(1);
    ready.push(rx);
    let handle = thread::spawn(move || loop {
        if let Ok((_, s)) = store::read(&dir) {
            let mut keep = views::retained(&s);
            keep.sort();
            let cmd = std::process::Command::new(
                std::env::var_os("CODEX_EXECUTABLE").unwrap_or_else(|| "codex".into()),
            );
            let data = crate::runtime::collect(cmd, &keep)
                .unwrap_or_else(|_| json!({"ok":false,"threads":[],"error":"Codex unavailable"}));
            if !crate::host::shadow()
                && views::rows(&data["threads"]).any(|t| t["preview"].is_string())
                && fs::read_dir(dir.join("session-launches")).is_ok_and(|mut files| {
                    files.any(|e| {
                        e.ok()
                            .and_then(|e| fixture(&e.path(), V::Null).ok())
                            .is_some_and(|r| {
                                r["phase"] == "ready"
                                    && r["titled"] != true
                                    && views::rows(&data["threads"]).any(|t| {
                                        t["id"] == r["threadId"]
                                            && t["preview"]
                                                .as_str()
                                                .is_some_and(|s| !s.trim().is_empty())
                                    })
                            })
                    })
                })
            {
                let _ = crate::optional::invoke(&dir, "titles", json!({"threads":data["threads"]}));
            }
            let mut m = shared.lock().unwrap();
            let mut data = data;
            if data["ok"] == false && m.app["threads"].is_array() {
                data["threads"] = m.app["threads"].clone();
                for t in data["threads"].as_array_mut().unwrap() {
                    t["rawStatus"] = json!({"type":"notLoaded"});
                    t["state"] = json!("stale");
                    t["reason"] = json!("Codex unavailable");
                }
            }
            if m.app != data {
                m.app = data;
                changed(&mut m)
            }
        }
        let _ = tx.try_send(());
        thread::park_timeout(Duration::from_secs(60))
    });
    model.lock().unwrap().refresh = Some(handle.thread().clone());
    for rx in ready {
        rx.recv_timeout(Duration::from_secs(30))?
    }
    Ok(())
}

fn visible_change(old: &V, next: &V) -> bool {
    [
        "id",
        "state",
        "waitingKind",
        "latestTaskStartedAt",
        "latestTaskCompletedAt",
        "latestUserMessageAt",
        "currentTask",
        "name",
        "cwd",
        "source",
        "attachedThread",
        "forkedFromId",
    ]
    .iter()
    .any(|k| old[*k] != next[*k])
}
#[cfg(test)]
mod signals {
    use super::*;
    #[test]
    fn filter_tool_chatter() {
        let old = json!({"state":"running","recencyAt":12,"currentTask":"read"});
        let mut next = old.clone();
        next["recencyAt"] = json!(13);
        next["latestAgentActivityAt"] = json!(12345);
        assert!(!visible_change(&old, &next));
        for key in [
            "state",
            "currentTask",
            "waitingKind",
            "latestTaskCompletedAt",
            "latestUserMessageAt",
        ] {
            let mut change = next.clone();
            change[key] = json!("different");
            assert!(visible_change(&old, &change));
        }
    }
}

#[cfg(test)]
mod catalog_tests {
    use super::*;
    #[test]
    fn sqlite_project_with_only_a_chatgpt_link() -> Result<()> {
        let base = std::env::temp_dir().join(format!("at-project-{}", std::process::id()));
        fs::create_dir(&base)?;
        let path = base.join(".codex-global-state.json");
        fs::write(&path, br#"{"local-projects":{}}"#)?;
        let db = rusqlite::Connection::open(base.join(".codex-global-state.sqlite"))?;
        db.execute_batch("CREATE TABLE settings(key TEXT,value TEXT)")?;
        let projects = json!({"p":{"name":"示例项目","rootPaths":["/tmp/resume"],"chatGptBacking":{"projectId":"g-p-one"}}});
        db.execute(
            "INSERT INTO settings VALUES ('local-projects',?1)",
            [projects.to_string()],
        )?;
        let reg = project_registry(&base)?;
        let link = json!({"id":"11111111-1111-4111-8111-111111111111","title":"示例会话","projectId":"p","chatGptProjectId":"g-p-one"});
        fs::write(base.join("chatgpt-links.json"), json!([link]).to_string())?;
        let mut chats = vec![];
        add_chat_links(&base, &reg, &mut chats);
        let folders = views::projects(&reg, &V::Null, &chats);
        let mut delta = views::BoardDelta::default();
        let response = delta.response(
            "",
            json!({"threads":chats,"projects":folders}),
            json!({}),
            b"",
        );
        assert_eq!(response["folders"][0]["name"], "示例项目");
        assert_eq!(response["threads"][0]["state"], "chatgpt");
        let mut mismatch = vec![];
        add_chat_links(&base, &json!({}), &mut mismatch);
        assert!(mismatch.is_empty());
        drop(db);
        fs::remove_dir_all(&base)?;
        Ok(())
    }
}
