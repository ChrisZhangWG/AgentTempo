use serde_json::{json, Map, Value as V};
use std::collections::{HashMap, HashSet};
pub fn rows(v: &V) -> impl Iterator<Item = &V> {
    v.as_array().into_iter().flatten()
}
fn strings(v: &V) -> impl Iterator<Item = &str> {
    rows(v).filter_map(V::as_str)
}
fn entries(v: &V) -> impl Iterator<Item = (&String, &V)> {
    v.as_object().into_iter().flatten()
}
fn has(v: &V, k: &str) -> bool {
    strings(v).any(|s| s == k)
}
pub fn retained(s: &V) -> Vec<String> {
    let mut ids = HashSet::new();
    for m in [
        &s["memberships"]["manual"],
        &s["memberships"]["primaryAssignments"],
        &s["attention"]["archivedThreads"],
    ] {
        ids.extend(entries(m).map(|(k, _)| k.clone()))
    }
    for t in rows(&s["timeline"]["tasks"]) {
        ids.extend(strings(&t["sessionIds"]).map(str::to_owned))
    }
    ids.into_iter().collect()
}
pub fn focus(s: &V, snapshot: &V) -> V {
    let o = &s["overview"];
    let w = &s["workstreams"];
    let a = &s["attention"];
    let m = &s["memberships"];
    let projects: HashMap<_, _> = rows(&w["items"])
        .filter_map(|p| Some((p["id"].as_str()?, p)))
        .collect();
    let threads: HashMap<_, _> = rows(&snapshot["threads"])
        .filter_map(|t| Some((t["id"].as_str()?, t)))
        .collect();
    let mut seen = HashSet::new();
    let mut result = vec![];
    for p in
        strings(&o["projectOrderIds"]).chain(rows(&w["items"]).filter_map(|p| p["id"].as_str()))
    {
        if !seen.insert(p)
            || has(&w["hiddenIds"], p)
            || has(&o["hiddenWorkstreamIds"], p)
            || o["projectLanes"][p] == "on-deck"
        {
            continue;
        }
        let Some(project) = projects.get(p) else {
            continue;
        };
        let mut available = vec![];
        for task in rows(&s["timeline"]["tasks"]).filter(|t| t["workstreamId"] == p) {
            available.extend(strings(&task["sessionIds"]))
        }
        for (k, v) in entries(&m["manual"]) {
            if has(v, p) {
                available.push(k)
            }
        }
        for (k, v) in entries(&m["primaryAssignments"]) {
            if v == p {
                available.push(k)
            }
        }
        let set: HashSet<_> = available.iter().copied().collect();
        let mut added = HashSet::new();
        let mut order: Vec<_> = strings(&o["sessionOrderByWorkstream"][p])
            .filter(|id| set.contains(id))
            .chain(available)
            .filter(|id| added.insert(*id))
            .collect();
        order.sort_by_key(|id| o["pinnedSessionKeys"][format!("{p}:{id}")] != true);
        let mut sessions = vec![];
        for id in order {
            let Some(t) = threads.get(id) else { continue };
            let status = if a["unreadSince"].get(id).is_some() || t["state"] == "waiting" {
                "unread"
            } else if t["state"] == "running" {
                "running"
            } else {
                "ready"
            };
            if a["archivedThreads"][id] == true
                || (!has(&o["selectedThreads"][p], id)
                    && (has(&o["dismissedThreads"][p], id) || status == "ready"))
            {
                continue;
            }
            sessions.push(json!({"id":id,"threadID":id,"state":status,"title":t["name"]}));
            if sessions.len() == 12 {
                break;
            }
        }
        if !sessions.is_empty() {
            let short = project["title"]
                .as_str()
                .unwrap_or("")
                .split_whitespace()
                .take(2)
                .filter_map(|x| x.chars().next())
                .collect::<String>()
                .to_uppercase();
            result.push(json!({"id":p,"name":project["title"],"shortName":if short.is_empty(){"P"}else{&short},"sessions":sessions}));
            if result.len() == 12 {
                break;
            }
        }
    }
    json!({"projects":result,"revision":s["revision"],"updatedAt":s["updatedAt"]})
}
pub(crate) fn internal(t: &V) -> bool {
    let src = &t["source"];
    let sub = src.get("subagent").unwrap_or(&src["subAgent"]);
    let spawn = sub.get("thread_spawn").unwrap_or(&sub["threadSpawn"]);
    t["attachedThread"] == true
        || sub["other"] == "guardian"
        || spawn["parent_thread_id"].is_string()
        || spawn["parentThreadId"].is_string()
        || spawn["depth"].as_i64().unwrap_or(0) > 0
}
fn evidence(t: &V) -> i64 {
    [
        "latestUserMessageAt",
        "latestAgentActivityAt",
        "latestTaskStartedAt",
        "latestTaskCompletedAt",
    ]
    .iter()
    .filter_map(|k| t[k].as_i64())
    .fold(t["recencyAt"].as_i64().unwrap_or(0) * 1000, i64::max)
}
pub fn merge(
    local: impl Iterator<Item = V>,
    app: &V,
    remote: &V,
    retain: &[String],
) -> (Vec<V>, usize) {
    let mut by_id = Map::new();
    for mut t in local {
        let Some(id) = t["id"].as_str().map(str::to_owned) else {
            continue;
        };
        if by_id
            .get(&id)
            .is_some_and(|old| evidence(old) >= evidence(&t))
        {
            continue;
        }
        t["evidence"] = json!(["jsonl"]);
        by_id.insert(id, t);
    }
    let count = by_id.len();
    for t in rows(&app["threads"]) {
        let Some(id) = t["id"].as_str() else { continue };
        let old = &by_id.get(id);
        let mut merged = old.cloned().unwrap_or(json!({}));
        merged
            .as_object_mut()
            .unwrap()
            .extend(t.as_object().unwrap().clone());
        if let Some(v) = old {
            if t["rawStatus"]["type"] == "notLoaded" {
                merged["state"] = v["state"].clone();
                if let Some(scope) = v.get("completionScope") {
                    merged["completionScope"] = scope.clone()
                } else {
                    merged.as_object_mut().unwrap().remove("completionScope");
                }
                merged["reason"] = json!(format!(
                    "{}; App Server sees the stored thread as notLoaded",
                    v["reason"].as_str().unwrap_or("")
                ));
            }
            merged["evidence"] = json!(["jsonl", "appServer"])
        } else {
            merged["evidence"] = json!(["appServer"])
        }
        by_id.insert(id.to_owned(), merged);
    }
    let mut threads = by_id
        .into_iter()
        .map(|(_, t)| t)
        .filter(|t| !internal(t))
        .collect::<Vec<_>>();
    threads.sort_by_key(|t| std::cmp::Reverse((t["recencyAt"].as_i64().unwrap_or(0), evidence(t))));
    let retained: HashSet<_> = retain.iter().map(String::as_str).collect();
    let remote_ids: HashSet<_> = rows(&remote["threads"])
        .filter_map(|t| t["id"].as_str())
        .collect();
    let mut out: Vec<_> = threads
        .into_iter()
        .enumerate()
        .filter(|(i, t)| {
            let id = t["id"].as_str().unwrap_or_default();
            (*i < 100 || retained.contains(id)) && !remote_ids.contains(id)
        })
        .map(|(_, v)| v)
        .collect();
    out.extend(rows(&remote["threads"]).cloned());
    (out, count)
}
pub fn projects(reg: &V, remote: &V, threads: &[V]) -> Vec<V> {
    let local = &reg["local-projects"];
    let mut out = vec![];
    let mut seen = HashSet::new();
    let name = |v: &V, root: &str| {
        v.as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| root.rsplit('/').next().unwrap_or(root))
            .to_owned()
    };
    for id in strings(&reg["project-order"])
        .chain(strings(&reg["pinned-project-ids"]))
        .chain(entries(local).map(|(id, _)| id.as_str()))
    {
        if !seen.insert(id) {
            continue;
        }
        let p = &local[id];
        let roots = strings(&p["rootPaths"])
            .map(|s| s.trim().trim_end_matches('/'))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        if let Some(root) = roots.first() {
            out.push(json!({"id":p["id"].as_str().unwrap_or(id),"name":name(&p["name"],root),"root":root,"roots":roots}))
        }
    }
    out.extend(rows(&remote["projects"]).cloned());
    if entries(local).next().is_none() {
        let mut saved = HashSet::new();
        for raw in strings(&reg["electron-saved-workspace-roots"])
            .chain(strings(&reg["active-workspace-roots"]))
            .chain(threads.iter().filter_map(|t| t["cwd"].as_str()))
        {
            let root = raw.trim().trim_end_matches('/');
            if root.starts_with('/') && saved.insert(root) {
                out.push(json!({"id":null,"name":name(&reg["electron-workspace-root-labels"][raw],root),"root":root,"roots":[root]}))
            }
        }
    }
    out
}
pub fn menu(snapshot: &V) -> V {
    let threads = rows(&snapshot["threads"])
        .map(|t| {
            let mut v = json!({});
            for k in [
                "id",
                "name",
                "hostId",
                "state",
                "currentTask",
                "latestTaskCompletedAt",
            ] {
                if let Some(x) = t.get(k) {
                    v[k] = x.clone()
                }
            }
            v
        })
        .collect::<Vec<_>>();
    json!({"codexWeekly":snapshot["codexWeekly"],"threads":threads,"sources":{"remote":snapshot["sources"]["remote"]}})
}

// One bounded baseline of fingerprints, never a second copy of chat text.
// Missing or stale baselines (including restarts) produce a complete snapshot.
#[derive(Default)]
pub struct BoardDelta {
    token: String,
    rows: HashMap<String, [u8; 32]>,
    state: [u8; 32],
}

impl BoardDelta {
    pub fn response(&mut self, since: &str, mut snap: V, state: V, bytes: &[u8]) -> V {
        use sha2::{Digest, Sha256};
        let delta = !since.is_empty() && since == self.token;
        let state_hash: [u8; 32] = Sha256::digest(bytes).into();
        let mut next = HashMap::new();
        let mut changes = Vec::new();
        let mut token = Sha256::new();
        token.update(state_hash);
        let mut buffer = Vec::new();
        for mut row in snap["threads"].take().as_array_mut().unwrap().drain(..) {
            let Some(fields) = row.as_object_mut() else {
                continue;
            };
            fields.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "id" | "name"
                        | "currentTask"
                        | "state"
                        | "hostId"
                        | "cwd"
                        | "projectId"
                        | "latestTaskCompletedAt"
                        | "latestMessageAt"
                        | "nativeActivityAt"
                        | "recencyAt"
                )
            });
            let Some(id) = row["id"].as_str() else {
                continue;
            };
            buffer.clear();
            serde_json::to_writer(&mut buffer, &row).unwrap();
            let hash: [u8; 32] = Sha256::digest(&buffer).into();
            token.update(hash);
            next.insert(id.to_owned(), hash);
            if !delta || self.rows.get(id) != Some(&hash) {
                changes.push(row)
            }
        }
        let removed: Vec<_> = if delta {
            self.rows
                .keys()
                .filter(|id| !next.contains_key(*id))
                .collect()
        } else {
            vec![]
        };
        let key = format!("{:x}", token.finalize());
        let mut result = json!({"codexWeekly":snap["codexWeekly"],"baseline":key,"delta":delta,"removed":removed,
            "sources":{"remote":snap["sources"]["remote"]}});
        result["folders"] = V::Array(
            rows(&snap["projects"])
                .filter(|p| {
                    p["discovered"] == true
                        || (p["hostId"].is_null()
                            && p["id"].is_string()
                            && p["root"]
                                .as_str()
                                .is_some_and(|path| path.starts_with('/') && path != "/"))
                })
                .cloned()
                .collect(),
        );
        result["threads"] = V::Array(changes);
        if !delta || self.state != state_hash {
            // Only the native model reads this payload. Full state, tokens
            // and revision-guarded writes remain on the existing endpoint.
            let mut state = state;
            if let Some(map) = state.as_object_mut() {
                map.retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "attention"
                            | "workstreams"
                            | "overview"
                            | "memberships"
                            | "timeline"
                            | "notifications"
                    )
                });
            }
            if let Some(a) = state["attention"].as_object_mut() {
                a.retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "archivedThreads" | "unreadSince" | "completionCursors"
                    )
                });
            }
            result["state"] = state
        }
        self.state = state_hash;
        if next.len() <= 10000 {
            self.rows = next;
            self.token = key
        } else {
            self.rows.clear();
            self.token.clear()
        }
        result
    }
}
