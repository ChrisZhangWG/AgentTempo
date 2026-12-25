// Isolated SSH collector. No shell interpolation of project names or user text.
// Lifecycle processing is local. Windows emits only filesystem notifications.
use crate::index::Result;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use serde_json::{json, Value as V};
use std::sync::mpsc;
use std::{
    collections::{HashMap, HashSet},
    io::{self, BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

fn alias(host: &str) -> Result<&str> {
    let a = host.strip_prefix("remote-ssh-discovered:").unwrap_or("");
    if !Regex::new(r"^[a-zA-Z0-9][a-zA-Z0-9._-]*$")?.is_match(a) {
        return Err("Unsupported SSH host configuration".into());
    }
    Ok(a)
}
fn norm(path: &str) -> String {
    path.trim_start_matches(r"\\?\")
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_string()
}
fn string<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn projects(state: &V) -> Vec<V> {
    const SAFE: percent_encoding::AsciiSet = NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'!')
        .remove(b'~')
        .remove(b'*')
        .remove(b'\'')
        .remove(b'(')
        .remove(b')');
    state["remote-projects"].as_array().into_iter().flatten().filter(|p|["hostId","id","remotePath"].iter().all(|k|!string(p,k).is_empty())).map(|p|{
 let path=norm(string(p,"remotePath"));let root=format!("ssh://{}/{}",utf8_percent_encode(string(p,"hostId"),&SAFE),path.to_lowercase());
 json!({"hostId":p["hostId"],"id":p["id"],"name":if string(p,"label").is_empty(){&p["remotePath"]}else{&p["label"]},"remotePath":path,"root":root,"roots":[root]})
 }).collect()
}
fn map_row(row: &V, projects: &[V], state: &V, now: i64) -> Option<V> {
    if !string(row, "attached_thread_parent_id").is_empty() {
        return None;
    }
    let src =
        serde_json::from_str::<V>(string(row, "source")).unwrap_or_else(|_| row["source"].clone());
    let sub = src.get("subagent").unwrap_or(&src["subAgent"]);
    if sub["other"] == "guardian" || !sub["thread_spawn"].is_null() || !sub["threadSpawn"].is_null()
    {
        return None;
    }
    let id = string(row, "id");
    let a = &state["thread-project-assignments"][id];
    let cwd = norm(string(row, "cwd"));
    let low = cwd.to_lowercase();
    let project = projects
        .iter()
        .filter(|p| {
            if !a.is_null() {
                return a["projectKind"] == "remote"
                    && a["projectId"] == p["id"]
                    && (a["hostId"].is_null() || a["hostId"] == p["hostId"]);
            }
            let root = string(p, "remotePath").to_lowercase();
            row["project_id"] == p["id"] || low == root || low.starts_with(&(root + "/"))
        })
        .max_by_key(|p| string(p, "remotePath").len())?;
    let latest = |key: &str| {
        row["events"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|e| e["type"] == key)
            .filter_map(|e| e["at"].as_i64())
            .max()
            .unwrap_or(0)
    };
    let start = latest("task_started");
    let end = latest("task_complete");
    let user = latest("user");
    let status = if end > 0 && end >= start.max(user) {
        "completed"
    } else if start > end
        && row["mtimeMs"]
            .as_f64()
            .is_some_and(|t| now as f64 - t < 600000.)
    {
        "running"
    } else {
        "stale"
    };
    let reason = if status == "stale" {
        "No recent remote lifecycle evidence".to_owned()
    } else {
        format!("Remote rollout: {status}")
    };
    let title = ["name", "title", "preview"]
        .iter()
        .map(|k| string(row, k))
        .find(|s| !s.is_empty())
        .unwrap_or("Untitled Codex thread");
    let preview = row["preview"].as_str().filter(|v| !v.is_empty());
    let mut t = json!({"id":id,"name":title,"currentTask":preview,"cwd":project["root"],"remoteCwd":cwd,"hostId":project["hostId"],"projectId":project["id"],"recencyAt":row["recency_at"].as_i64().unwrap_or(0),"state":status,"reason":reason,"latestTaskStartedAt":start,"latestTaskCompletedAt":end,"latestUserMessageAt":user,"evidence":["ssh","sqlite","jsonl-tail"]});
    if row.get("source").is_some() {
        t["source"] = src
    }
    Some(t)
}
#[derive(Default)]
pub struct Catalog {
    last: HashMap<String, Vec<V>>,
    folders: HashMap<String, Vec<V>>,
}
impl Catalog {
    pub fn merge(&mut self, state: &V, updates: &V) -> V {
        let mut projects = projects(state);
        // Only expose registered children of an already configured SSH root.
        // A stable host-qualified ID keeps equal names on different machines apart.
        let mut roots: HashSet<_> = projects
            .iter()
            .map(|p| string(p, "root").to_owned())
            .collect();
        let mut children = Vec::new();
        for parent in &projects {
            let host = string(parent, "hostId");
            if let Some(list) = updates[host]["folders"].as_array() {
                self.folders.insert(host.to_owned(), list.clone());
            }
            let prefix = norm(string(parent, "remotePath")).to_lowercase() + "/";
            for folder in self.folders.get(host).into_iter().flatten() {
                let path = norm(string(folder, "path"));
                let lower = path.to_lowercase();
                let Some(relative) = lower.strip_prefix(&prefix) else {
                    continue;
                };
                if relative.split('/').any(|s| matches!(s, "" | "." | "..")) {
                    continue;
                }
                let root = format!("{}/{}", string(parent, "root"), relative);
                if !roots.insert(root.clone()) {
                    continue;
                }
                use sha2::{Digest, Sha256};
                let id = format!("ssh-folder-{:x}", Sha256::digest(root.as_bytes()));
                children.push(
                    json!({"id":id,"hostId":host,"name":folder["name"],"remotePath":path,
                    "root":root,"roots":[root],"discovered":true}),
                );
            }
        }
        projects.extend(children);
        let mut hosts = HashSet::new();
        let mut threads = vec![];
        let mut sources = vec![];
        let mut seen = HashSet::new();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        for p in &projects {
            let host = string(p, "hostId");
            if !hosts.insert(host) {
                continue;
            }
            let entries = projects
                .iter()
                .filter(|p| p["hostId"] == host)
                .cloned()
                .collect::<Vec<_>>();
            let update = &updates[host];
            let rows = update.as_array().or_else(|| update["threads"].as_array());
            let ok = rows.is_some();
            if let Some(rows) = rows {
                self.last.insert(host.into(), rows.clone());
            }
            let error = update.as_str().unwrap_or("offline");
            let prev = threads.len();
            for row in self.last.get(host).into_iter().flatten() {
                if let Some(mut t) = map_row(row, &entries, state, now) {
                    if !seen.insert((host, t["id"].clone())) {
                        continue;
                    }
                    if !ok {
                        t["state"] = json!("stale");
                        t["reason"] = json!(error);
                        t["remoteOffline"] = json!(true)
                    }
                    threads.push(t)
                }
            }
            let mut source = json!({"hostId":host,"ok":ok,"count":threads.len()-prev});
            if !ok {
                source["error"] = json!(error)
            }
            sources.push(source)
        }
        self.folders.retain(|h, _| hosts.contains(h.as_str()));
        self.last.retain(|h, _| hosts.contains(h.as_str()));
        json!({"projects":projects,"threads":threads,"sources":sources})
    }
}
struct Managed(Child);
impl Drop for Managed {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn ssh(host: &str, subsystem: bool) -> Result<Command> {
    let mut c = Command::new("ssh");
    if subsystem {
        c.arg("-s");
    }
    c.args([
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=5",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=2",
        "--",
        alias(host)?,
    ]);
    c.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    Ok(c)
}
pub fn fetch(host: &str) -> Result<V> {
    let mut c = Managed(ssh(host, true)?.arg("sftp").spawn()?);
    let input = c.0.stdin.take().unwrap();
    let output = c.0.stdout.take().unwrap();
    let (tx, rx) = mpsc::sync_channel(1);
    let h = host.to_owned();
    thread::spawn(move || {
        let _ = tx.send(crate::sftp::fetch(&h, input, output).ok());
    });
    rx.recv_timeout(Duration::from_secs(15))?
        .ok_or_else(|| "Remote metadata unavailable".into())
}
pub fn watch(host: &str, mut notify: impl FnMut(&str) -> Result<()>) -> Result<()> {
    // Windows PowerShell wraps Console.In in SyncTextReader. Its ReadLineAsync
    // blocks until SSH closes stdin, so the watcher used to stop after "ready".
    let script = include_str!("remote-watch.ps1");
    let command = format!(
        "powershell.exe -NoProfile -NonInteractive -Command '{}'",
        script.replace(char::from(39), "'\\''")
    );
    let mut c = Managed(ssh(host, false)?.arg(command).spawn()?);
    for line in BufReader::new(c.0.stdout.take().unwrap()).lines() {
        let s = line?;
        if s == "ping" {
            c.0.stdin
                .as_mut()
                .ok_or("Missing watcher input")?
                .write_all(b"ok\n")?;
        } else if s == "ready" || s == "changed" {
            notify(&s)?;
        }
    }
    Err("SSH watcher disconnected".into())
}

// Local file delivery must not wait for a slow SSH connection. The supervisor
// owns a single host, refreshes after each handshake, and backs off on failure.
pub fn supervise(state: V) -> Result<()> {
    let mapped = projects(&state);
    let host = string(mapped.first().ok_or("No project")?, "hostId").to_owned();
    alias(&host)?;
    if mapped.iter().any(|p| p["hostId"] != host) {
        return Err("Expected one host per supervisor".into());
    }
    thread::spawn(move || {
        let mut catalog = Catalog::default();

        let mut backoff = 1;
        let mut emit = |rows: V| -> Result<()> {
            let snapshot = catalog.merge(&state, &json!({(host.as_str()):rows}));
            writeln!(io::stdout(), "{}", json!({"remote":snapshot}))?;
            Ok(())
        };
        loop {
            let _ = watch(&host, |_| {
                emit(fetch(&host)?)?;
                backoff = 1;
                Ok(())
            });
            if emit(json!("offline")).is_err() {
                break;
            }
            thread::sleep(Duration::from_secs(backoff));
            backoff = (backoff * 2).min(60);
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registered_children_stay_in_scope_and_survive_disconnect() {
        let mut catalog = Catalog::default();
        let state =
            json!({"remote-projects":[{"hostId":"win","id":"parent","remotePath":"D:/work"}]});
        let updates = json!({"win":{"folders":[
            {"name":"Paper","path":"D:/WORK/Paper"},
            {"name":"Other","path":"D:/working/Other"},
            {"name":"Escape","path":"D:/work/../private"}
        ],"threads":[{"id":"a","cwd":"d:/work/paper/code","events":[]}]}});
        let first = catalog.merge(&state, &updates);
        assert_eq!(first["projects"].as_array().unwrap().len(), 2);
        assert_eq!(first["threads"][0]["projectId"], first["projects"][1]["id"]);
        let last = catalog.merge(&state, &json!({"win":"offline"}));
        assert_eq!(last["projects"], first["projects"]);
        assert_eq!(last["threads"][0]["remoteOffline"], true);
    }
}

// Resolve only saved Windows roots and the same registered child IDs used by Catalog.
// The request supplies a board ID, never an SSH alias or command.
pub struct LaunchTarget {
    pub host: String,
    pub cwd: String,
    pub child: bool,
}
pub fn launch_target(reg: &V, id: &str, root: &str) -> Option<LaunchTarget> {
    use sha2::{Digest, Sha256};
    let id = id.strip_prefix("codex-project-")?;
    for parent in projects(reg) {
        let host = string(&parent, "hostId");
        let base = string(&parent, "root");
        let path = string(&parent, "remotePath");
        if alias(host).is_err()
            || !path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            || path.get(1..3) != Some(":/")
        {
            continue;
        }
        let child = root != base;
        let cwd = if !child && id == string(&parent, "id") {
            path.to_string()
        } else if child && id == format!("ssh-folder-{:x}", Sha256::digest(root.as_bytes())) {
            let Some(rel) = root.strip_prefix(&format!("{base}/")) else {
                continue;
            };
            if rel.split('/').any(|v| {
                v.is_empty()
                    || v.ends_with(['.', ' '])
                    || v.contains([':', '\\'])
                    || v.chars().any(char::is_control)
            }) {
                continue;
            }
            format!("{path}/{rel}")
        } else {
            continue;
        };
        return Some(LaunchTarget {
            host: host.to_owned(),
            cwd: cwd.replace('/', "\\"),
            child,
        });
    }
    None
}
pub fn codex(host: &str) -> Result<Command> {
    let mut cmd = ssh(host, false)?;
    cmd.arg("codex app-server --listen stdio://");
    Ok(cmd)
}
pub fn same_windows_path(a: &str, b: &str) -> bool {
    norm(a).to_lowercase() == norm(b).to_lowercase()
}
