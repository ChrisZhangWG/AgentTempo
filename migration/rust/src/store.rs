// Atomic state operations. Test CLI access is restricted to fixture directories.
use crate::index::Result;
use serde_json::{json, Value as V};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

fn valid(v: &V) -> bool {
    v["schemaVersion"] == 1
        && v["revision"].is_u64()
        && ["createdAt", "updatedAt"].iter().all(|k| v[k].is_string())
        && [
            "/workstreams/items",
            "/timeline/tasks",
            "/overview/projectOrderIds",
            "/overview/hiddenWorkstreamIds",
            "/overview/pinnedWorkstreamIds",
            "/attention/autoRouteKnownThreadIds",
        ]
        .iter()
        .all(|k| v.pointer(k).is_some_and(V::is_array))
        && [
            "/memberships/primaryAssignments",
            "/memberships/manual",
            "/attention/unreadSince",
            "/attention/completionCursors",
            "/attention/hiddenThreads",
            "/overview/projectLanes",
            "/overview/selectedThreads",
            "/overview/dismissedThreads",
            "/overview/sessionOrderByWorkstream",
            "/notifications",
        ]
        .iter()
        .all(|k| v.pointer(k).is_some_and(V::is_object))
}
pub(crate) fn atomic(path: &Path, bytes: &[u8], crash: bool) -> Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .create_new(true)
        .mode(0o600)
        .write(true)
        .open(&tmp)?;
    let res = (|| -> Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        if crash {
            std::process::exit(75)
        }
        fs::rename(&tmp, path)?;
        File::open(path.parent().unwrap())?.sync_all()?;
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(tmp);
    }
    res
}
fn delete(map: &mut V, key: &str) {
    if let Some(o) = map.as_object_mut() {
        o.remove(key);
    }
}
pub(crate) fn set_item(map: &mut V, key: &str, item: &str, add: bool) {
    let mut ids = map[key].as_array().cloned().unwrap_or_default();
    if add {
        if !ids.iter().any(|i| i == item) {
            ids.push(json!(item))
        }
    } else {
        ids.retain(|i| i != item)
    }
    if ids.is_empty() {
        delete(map, key)
    } else {
        map[key] = V::Array(ids)
    }
}
pub(crate) fn member(s: &V, p: &str, t: &str) -> bool {
    let contains = |a: &V, k: &str| a.as_array().is_some_and(|a| a.iter().any(|i| i == k));
    s["memberships"]["primaryAssignments"][t] == p
        || contains(&s["memberships"]["manual"][t], p)
        || s["timeline"]["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["workstreamId"] == p && contains(&v["sessionIds"], t))
}
fn unlink(s: &mut V, p: &str, t: &str) {
    let o = &mut s["overview"];
    if let Some(pins) = o.get_mut("pinnedSessionKeys") {
        delete(pins, &format!("{p}:{t}"));
    }
    if o["pinnedSessionKeys"]
        .as_object()
        .is_some_and(|m| m.is_empty())
    {
        delete(o, "pinnedSessionKeys")
    }
    set_item(&mut o["sessionOrderByWorkstream"], p, t, false);
    if s["memberships"]["primaryAssignments"][t] == p {
        delete(&mut s["memberships"]["primaryAssignments"], t)
    }
    set_item(&mut s["memberships"]["manual"], t, p, false);
    for task in s["timeline"]["tasks"].as_array_mut().unwrap() {
        if task["workstreamId"] == p {
            if let Some(ids) = task["sessionIds"].as_array_mut() {
                ids.retain(|i| i != t)
            }
        }
    }
}
pub(crate) fn show(s: &mut V, p: &str, t: &str) {
    set_item(&mut s["memberships"]["manual"], t, p, true);
    for key in ["selectedThreads", "sessionOrderByWorkstream"] {
        set_item(&mut s["overview"][key], p, t, true)
    }
}
fn apply(old: &V, op: &str, b: &V) -> Option<V> {
    let mut v = old.clone();
    let id = |k: &str| b[k].as_str().filter(|s| !s.trim().is_empty());
    let project = |p: &str| {
        old["workstreams"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["id"] == p)
    };
    match op {
        "state" => {
            if !valid(&b["state"]) {
                return None;
            }
            v = crate::normalize::state(&b["state"]);
            // Full board saves may contain stale React snapshots. Only the
            // completion watcher and explicit read-state route own these maps.
            for k in ["completionCursors", "unreadSince", "activationCursors"] {
                if !old["attention"][k].is_null() {
                    v["attention"][k] = old["attention"][k].clone();
                }
            }
            for k in ["createdAt", "updatedAt", "revision"] {
                v[k] = old[k].clone()
            }
            for (section, k) in [
                ("overview", "cabinetWorkstreamIds"),
                ("overview", "pinnedSessionKeys"),
                ("attention", "archivedThreads"),
            ] {
                if (b["state"][section].get(k).is_none()
                    || (k == "cabinetWorkstreamIds" && !b["state"][section][k].is_array()))
                    && !old[section][k].is_null()
                {
                    v[section][k] = old[section][k].clone()
                }
                if v[section][k].as_array().is_some_and(Vec::is_empty)
                    || v[section][k].as_object().is_some_and(|m| m.is_empty())
                {
                    delete(&mut v[section], k)
                }
            }
            for (p, threads) in old["overview"]["dismissedThreads"].as_object()? {
                for item in threads.as_array()? {
                    let t = item.as_str()?;
                    set_item(&mut v["overview"]["dismissedThreads"], p, t, true);
                    if !member(old, p, t) {
                        unlink(&mut v, p, t)
                    }
                }
            }
        }
        "overview-dismissals" => {
            let (p, t) = (id("workstreamId")?, id("threadId")?);
            let dismiss = b["dismissed"] == true;
            set_item(&mut v["overview"]["dismissedThreads"], p, t, dismiss);
            if dismiss {
                unlink(&mut v, p, t)
            }
            if b["showOnBoard"] == true {
                if dismiss || !project(p) {
                    return None;
                }
                show(&mut v, p, t);
                delete(&mut v["attention"]["hiddenThreads"], t);
            }
        }
        "session-moves" => {
            let (p, q, t) = (id("sourceId")?, id("targetId")?, id("threadId")?);
            if p == q {
                return Some(v);
            }
            if !project(p) || !project(q) {
                return None;
            }
            if !member(old, p, t) {
                return member(old, q, t).then_some(v);
            }
            unlink(&mut v, p, t);
            set_item(&mut v["overview"]["dismissedThreads"], p, t, true);
            set_item(&mut v["overview"]["dismissedThreads"], q, t, false);
            v["memberships"]["primaryAssignments"][t] = json!(q);
            show(&mut v, q, t);
        }
        "thread-read-state" => {
            let t = id("threadId")?;
            let a = &mut v["attention"];
            if b["unread"] == true {
                if b["unreadSince"].as_f64()? <= 0. {
                    return None;
                }
                a["unreadSince"][t] = b["unreadSince"].clone();
            } else {
                if b["completedAt"].as_f64().is_some_and(|at| {
                    at > 0. && at < a["completionCursors"][t].as_f64().unwrap_or(0.)
                }) {
                    return Some(v);
                }
                delete(&mut a["unreadSince"], t);
                if b["completedAt"].as_f64().unwrap_or(0.)
                    > a["completionCursors"][t].as_f64().unwrap_or(0.)
                {
                    a["completionCursors"][t] = b["completedAt"].clone()
                }
            }
            return Some(v);
        }
        _ => return None,
    }
    let o = &mut v["overview"];
    for (p, threads) in o["dismissedThreads"].as_object()?.clone() {
        for t in threads.as_array()? {
            set_item(&mut o["selectedThreads"], &p, t.as_str()?, false)
        }
    }
    Some(v)
}
pub fn fixture_root(dir: &Path) -> Result<std::path::PathBuf> {
    let root = dir.canonicalize()?;
    if root.parent() != Some(std::env::temp_dir().canonicalize()?.as_path())
        || !root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("at-store-")
    {
        return Err("Expected temporary fixture directory".into());
    }
    Ok(root)
}
pub fn allowed(origin: Option<&str>) -> bool {
    matches!(
        origin,
        Some(
            "http://localhost:3000"
                | "http://127.0.0.1:3000"
                | "http://localhost:4319"
                | "http://127.0.0.1:4319"
        )
    )
}
pub fn read(dir: &Path) -> Result<(Vec<u8>, V)> {
    let path = dir.join("core-v1.json");
    if path.symlink_metadata()?.is_symlink() {
        return Err("Invalid fixture".into());
    }
    let bytes = fs::read(&path)?;
    let old: V = serde_json::from_slice(&bytes)?;
    if !valid(&old) {
        return Err("Invalid state".into());
    }
    Ok((bytes, crate::normalize::state(&old)))
}
// The test transport supplies a fixed clock and an independent test token.
pub fn rehearse(dir: &Path, req: &V) -> Result<V> {
    let root = fixture_root(dir)?;
    commit(&root, req, &std::env::var("AT_TEST_TOKEN")?)
}
pub fn commit(root: &Path, req: &V, token: &str) -> Result<V> {
    let allowed = allowed(req["origin"].as_str());
    if !allowed || token.is_empty() || req["token"] != token {
        return Ok(json!({"status":403}));
    }
    let lock = File::open(&root)?;
    lock.lock()?;
    let (bytes, old) = read(&root)?;
    let rev = old["revision"].as_u64().unwrap();
    let op = req["op"].as_str().unwrap_or("");
    let b = &req["body"];
    if !b["mutationId"]
        .as_str()
        .is_some_and(|m| (1..=160).contains(&m.encode_utf16().count()))
    {
        return Ok(json!({"status":400}));
    }
    if op == "state" && req["ifMatch"] != format!("\"core-{rev}\"") {
        return Ok(json!({"status":409,"state":old,"error":"Core state has changed"}));
    }
    let Some(next) = apply(&old, op, b) else {
        return Ok(json!({"status":400}));
    };
    let next = save(
        root,
        bytes,
        old,
        next,
        req["now"].as_str().ok_or("clock")?,
        !crate::host::active() && req["crash"] == true,
    )?;
    Ok(
        json!({"status":200,"event":{"type":"state","revision":next["revision"],"updatedAt":next["updatedAt"]},"state":next}),
    )
}

pub(crate) fn history(root: &Path, name: &str) -> Result<std::path::PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    let dir = root.join(name);
    if !dir.exists() {
        fs::DirBuilder::new().mode(0o700).create(&dir)?
    }
    if !dir.symlink_metadata()?.is_dir() {
        return Err("Invalid history directory".into());
    }
    Ok(dir)
}
fn entries(dir: &Path, prefix: &str) -> Result<Vec<std::path::PathBuf>> {
    let mut files = vec![];
    for entry in fs::read_dir(dir)? {
        let e = entry?;
        let name = e.file_name();
        let n = name.to_string_lossy();
        if n.starts_with(prefix) && n.ends_with(".json") && e.file_type()?.is_file() {
            files.push(e.path());
        }
    }
    files.sort();
    Ok(files)
}
fn prune(dir: &Path, prefix: &str, max: usize) -> Result<()> {
    let mut files = entries(dir, prefix)?;
    if prefix == "core-v1." {
        files.sort_by_key(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .split('.')
                .skip(1)
                .take(2)
                .map(|s| s.parse::<u64>().unwrap_or(0))
                .collect::<Vec<_>>()
        });
    }
    for p in files.iter().take(files.len().saturating_sub(max)) {
        fs::remove_file(p)?
    }
    Ok(())
}
fn checkpoint(root: &Path, stamp: &str, bytes: &[u8]) -> Result<()> {
    use time::{format_description::well_known::Rfc3339, OffsetDateTime};
    OffsetDateTime::parse(stamp, &Rfc3339)?;
    let dir = history(root, "checkpoints")?;
    for (prefix, n, max) in [("daily-", 10, 14), ("hourly-", 13, 24)] {
        let path = dir.join(format!("{prefix}{}.json", &stamp[..n]));
        if !path.exists() {
            atomic(&path, bytes, false)?;
            prune(&dir, prefix, max)?
        }
    }
    Ok(())
}
// Run before accepting requests. Never repair on permission errors or follow
// links. Preserve corrupt bytes before installing the newest usable document.
pub fn recover(root: &Path) -> Result<V> {
    let lock = File::open(root)?;
    lock.lock()?;
    let current = root.join("core-v1.json");
    if !current.symlink_metadata()?.is_file() {
        return Err("Invalid state path".into());
    }
    let bytes = fs::read(&current)?;
    if serde_json::from_slice::<V>(&bytes).is_ok_and(|v| valid(&v)) {
        return Ok(V::Null);
    }
    let mut best = None;
    for (name, prefix) in [
        ("backups", "core-v1."),
        ("checkpoints", "daily-"),
        ("checkpoints", "hourly-"),
    ] {
        if !root.join(name).exists() {
            continue;
        }
        for p in entries(&history(root, name)?, prefix)? {
            let Ok(doc) = serde_json::from_slice::<V>(&fs::read(&p)?) else {
                continue;
            };
            if !valid(&doc) {
                continue;
            }
            let key = (
                doc["updatedAt"].as_str().unwrap().to_owned(),
                doc["revision"].as_u64().unwrap(),
            );
            if best.as_ref().is_none_or(|(last, _, _)| key > *last) {
                best = Some((key, p, doc))
            }
        }
    }
    let Some((_, backup, state)) = best else {
        return Err("No valid backups, state is read-only".into());
    };
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    atomic(
        &root.join(format!("unreadable-core-v1.{stamp}.json")),
        &bytes,
        false,
    )?;
    atomic(
        &current,
        &serde_json::to_vec_pretty(&crate::normalize::state(&state))?,
        false,
    )?;
    Ok(json!({"mode":"recovered-from-backup","backup":backup,"reason":"Invalid core document"}))
}

// Caller holds the state directory lock throughout the read/modify/write.
pub(crate) fn save(
    root: &Path,
    bytes: Vec<u8>,
    old: V,
    mut next: V,
    now: &str,
    crash: bool,
) -> Result<V> {
    let path = root.join("core-v1.json");
    let rev = old["revision"].as_u64().ok_or("revision")?;
    if next != old {
        next["updatedAt"] = json!(now);
        next["revision"] = json!(rev.checked_add(1).ok_or("revision overflow")?);
        checkpoint(&root, next["updatedAt"].as_str().unwrap(), &bytes)?;
        let backup = history(&root, "backups")?;
        let millis = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_millis();
        atomic(
            &backup.join(format!("core-v1.{millis}.{rev}.json")),
            &bytes,
            false,
        )?;
        prune(&backup, "core-v1.", 10)?;
        atomic(&path, &serde_json::to_vec_pretty(&next)?, crash)?;
    }
    Ok(next)
}

// The rollout files are the durable event log. Persist the cutover once so an
// offline restart replays new completions without reviving old read results.
pub fn completion_floor(root: &Path) -> Result<u64> {
    if crate::host::shadow() {
        return Ok(u64::MAX);
    }
    let path = root.join("completion-cutover-ms");
    if !path.try_exists()? {
        let now = time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000;
        atomic(&path, now.to_string().as_bytes(), false)?;
    }
    Ok(fs::read_to_string(path)?.trim().parse()?)
}

pub fn activation_floor(root: &Path) -> Result<u64> {
    if crate::host::shadow() {
        return Ok(u64::MAX);
    }
    let path = root.join("activation-cutover-ms");
    if !path.try_exists()? {
        let now = time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000;
        atomic(&path, now.to_string().as_bytes(), false)?;
    }
    Ok(fs::read_to_string(path)?.trim().parse()?)
}

pub fn archived_activation_floor(root: &Path) -> Result<u64> {
    let path = root.join("archived-activation-cutover-ms");
    if !path.try_exists()? {
        let now = time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000;
        atomic(&path, now.to_string().as_bytes(), false)?;
    }
    Ok(fs::read_to_string(path)?.trim().parse()?)
}

pub fn completions(
    root: &Path,
    pending: &std::collections::HashMap<String, u64>,
    turns: &mut crate::activation::Turns,
) -> Result<Option<V>> {
    let lock = File::open(root)?;
    lock.lock()?;
    let (bytes, old) = read(root)?;
    let mut next = old.clone();
    let a = &mut next["attention"];
    let mut ids = vec![];
    for (id, &at) in pending {
        if at <= a["completionCursors"][id].as_u64().unwrap_or(0) {
            continue;
        }
        a["completionCursors"][id] = json!(at);
        a["unreadSince"][id] = json!(at);
        ids.push(id);
    }
    let mut retry = std::collections::BTreeMap::new();
    for (id, v) in &turns.pending {
        if let Err(e) = crate::activation::apply(root, &mut next, id, v) {
            eprintln!("Activation lookup deferred: {e}");
            retry.insert(id.clone(), v.clone());
        }
    }
    if next == old {
        turns.pending = retry;
        return Ok(None);
    }
    let now =
        time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339)?;
    let saved = save(root, bytes, old, next, &now, false)?;
    turns.pending = retry;
    Ok(Some(
        json!({"type":"state","revision":saved["revision"],"updatedAt":now,"completed":ids}),
    ))
}
