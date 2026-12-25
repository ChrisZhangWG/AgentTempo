// Route genuine user turns and first launches of explicit delegations, never file touches, agent output or UI refreshes.
use crate::{index::Result, store, views};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Default)]
pub struct Turns {
    pub floor: u64,
    pub pending: std::collections::BTreeMap<String, V>,
}
impl Turns {
    pub fn observe(&mut self, v: &V) {
        let Some(id) = v["id"].as_str().filter(|s| !s.is_empty()) else {
            return;
        };
        let user = v["latestUserMessageAt"].as_u64().unwrap_or_default();
        let created = v["delegatedAt"].as_u64().unwrap_or_default();
        let at = user.max(created);
        if at == 0
            || at < self.floor
            || views::internal(v)
            || v["source"].is_object()
                && (v["source"].get("subagent").is_some() || v["source"].get("subAgent").is_some())
        {
            return;
        }
        self.pending.insert(
            id.into(),
            json!({"cwd":v["cwd"],"projectId":v["projectId"],"hostId":v["hostId"],"at":at,"creationOnly":created>user}),
        );
    }
}
fn contains(list: &V, id: &str) -> bool {
    views::rows(list).any(|x| x == id)
}
fn within(dir: &str, root: &str) -> bool {
    !root.is_empty() && root != "/" && Path::new(dir).starts_with(root)
}
pub(crate) fn open(base: &Path, name: &str) -> Result<Option<Connection>> {
    let p = base.join(name);
    if !p.try_exists()? {
        return Ok(None);
    }
    if !p.symlink_metadata()?.is_file() {
        return Err("Unexpected Codex database path".into());
    }
    Ok(Some(Connection::open_with_flags(
        p,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?))
}
fn resolve(
    base: &Path,
    id: &str,
    v: &V,
    known_link: bool,
) -> Result<Option<(String, String, String)>> {
    let mut dir = v["cwd"]
        .as_str()
        .unwrap_or("")
        .trim_end_matches('/')
        .to_owned();
    let mut owner = v["projectId"].as_str().unwrap_or("").to_owned();
    let mut title = String::new();
    if v["hostId"].is_null() {
        if let Some(db) = open(base, "state_5.sqlite")? {
            let row=db.query_row("SELECT t.archived,t.attached_thread_parent_id,t.project_id,p.name,r.path FROM threads t LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN project_roots r ON r.project_id=p.id WHERE t.id=?1 ORDER BY r.position LIMIT 1",[id],|r|Ok((r.get::<_,bool>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?))).optional()?;
            if let Some((archived, parent, p, name, path)) = row {
                if archived || parent.is_some_and(|s| !s.is_empty()) {
                    return Ok(None);
                }
                if let Some(p) = p {
                    owner = p
                }
                if let Some(name) = name {
                    title = name
                }
                if let Some(path) = path {
                    dir = path
                }
            }
        }
        if let Some(db) = open(base, ".codex-global-state.sqlite")? {
            let assignment=db.query_row("SELECT j.value FROM settings s,json_each(s.value) j WHERE s.key='thread-project-assignments' AND j.key=?1",[id],|r|r.get::<_,String>(0)).optional()?;
            if let Some(raw) = assignment {
                let a: V = serde_json::from_str(&raw)?;
                if a["projectKind"] != "local" {
                    return Ok(None);
                }
                if let Some(p) = a["projectId"].as_str() {
                    owner = p.to_owned()
                }
            }
            let raw = db
                .query_row(
                    "SELECT value FROM settings WHERE key='local-projects'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
                .unwrap_or_else(|| "{}".into());
            let projects: V = serde_json::from_str(&raw)?;
            let mut matches = projects
                .as_object()
                .into_iter()
                .flatten()
                .flat_map(|(k, p)| {
                    views::rows(&p["rootPaths"])
                        .filter_map(V::as_str)
                        .map(move |r| (k, p, r))
                })
                .filter(|(k, _, r)| {
                    if owner.is_empty() {
                        within(&dir, r)
                    } else {
                        **k == owner
                    }
                })
                .collect::<Vec<_>>();
            matches.sort_by_key(|(_, _, r)| std::cmp::Reverse((within(&dir, r), r.len())));
            if let Some(&(k, p, r)) = matches.first() {
                if owner.is_empty() && matches.get(1).is_some_and(|x| x.2 == r && x.0 != k) {
                    // A unique saved AT association can restore the chat without
                    // choosing between Codex projects that share a directory.
                    if !known_link {
                        return Ok(None);
                    }
                } else {
                    owner = k.clone();
                    dir = r.into();
                    title = p["name"].as_str().unwrap_or("").into();
                }
            }
        }
        if !dir.starts_with('/') || dir == "/" {
            return Ok(None);
        }
    } else if !dir.starts_with("ssh://") {
        return Ok(None);
    }
    if title.trim().is_empty() {
        title = dir.rsplit('/').next().unwrap_or("").into()
    }
    if owner.is_empty() {
        owner = format!("local-{:x}", Sha256::digest(dir.as_bytes()))
    }
    Ok(Some((format!("codex-project-{owner}"), title, dir)))
}

pub fn apply(root: &Path, s: &mut V, id: &str, v: &V) -> Result<()> {
    let at = v["at"].as_u64().unwrap_or_default();
    let previous = s["attention"]["activationCursors"][id]
        .as_u64()
        .unwrap_or_default();
    let archived = s["attention"]["archivedThreads"][id] == true;
    // Replaying a launch on restart must never undo a later hide.
    if v["creationOnly"] == true && (archived || previous >= at) {
        return Ok(());
    }
    let may_restore = archived
        && at > previous
        && (previous > 0 || at >= store::archived_activation_floor(root)?);
    // A failed lookup is retried by store::completions. Only acknowledge
    // the user turn after routing (including deliberate skips) succeeds.
    route(root, s, id, v, archived, may_restore)?;
    if at > previous {
        s["attention"]["activationCursors"][id] = json!(at);
    }
    Ok(())
}

fn route(root: &Path, s: &mut V, id: &str, v: &V, archived: bool, may_restore: bool) -> Result<()> {
    if archived && !may_restore {
        return Ok(());
    }
    let o = &s["overview"];
    if s["attention"]["hiddenThreads"][id] == true {
        return Ok(());
    }
    if !archived
        && s["overview"]["selectedThreads"]
            .as_object()
            .into_iter()
            .flatten()
            .any(|(_, a)| contains(a, id))
    {
        return Ok(());
    }
    let w = &s["workstreams"];
    let projects: Vec<_> = views::rows(&w["items"])
        .filter_map(|p| p["id"].as_str())
        .collect();
    let linked: Vec<_> = projects
        .iter()
        .copied()
        .filter(|p| store::member(s, p, id))
        .collect();
    // A move dismisses the source project only. Require a unique saved
    // destination before ignoring dismissals belonging to other projects.
    if o["dismissedThreads"]
        .as_object()
        .into_iter()
        .flatten()
        .any(|(p, ids)| contains(ids, id) && (linked.len() != 1 || p == linked[0]))
    {
        return Ok(());
    }
    let Some((key, title, dir)) = resolve(
        &crate::host::home(root).join(".codex"),
        id,
        v,
        linked.len() == 1,
    )?
    else {
        return Ok(());
    };
    let roots: Vec<_> = projects
        .into_iter()
        .filter(|p| *p == key || w["projectRoots"][p] == dir)
        .collect();
    let p = match (linked.as_slice(), roots.as_slice()) {
        ([p], _) | ([], [p]) => p.to_string(),
        ([], []) => {
            if views::rows(&w["items"]).count() >= 1000 || title.trim().is_empty() {
                return Ok(());
            }
            s["workstreams"]["items"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":key,"title":title,"subtitle":dir}));
            s["workstreams"]["projectRoots"][&key] = json!(dir);
            s["overview"]["projectOrderIds"]
                .as_array_mut()
                .unwrap()
                .push(json!(key));
            key
        }
        _ => return Ok(()),
    };
    if contains(&s["workstreams"]["hiddenIds"], &p) {
        return Ok(());
    }
    if archived {
        if let Some(a) = s["attention"]["archivedThreads"].as_object_mut() {
            a.remove(id);
        }
    }
    store::show(s, &p, id);
    s["overview"]["projectLanes"][&p] = json!("focus");
    if let Some(a) = s["overview"]["hiddenWorkstreamIds"].as_array_mut() {
        a.retain(|i| i != &p)
    }
    Ok(())
}
