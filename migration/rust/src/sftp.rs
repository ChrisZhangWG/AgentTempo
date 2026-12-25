// Minimal read-only SFTP v3 client. Session tails stay in memory. Neither a
// program nor a database is installed or written on the SSH machine.
use crate::index::Result;
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    io::{Read, Write},
    process::{ChildStdin, ChildStdout},
    sync::{LazyLock, Mutex},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
fn u32be(b: &[u8]) -> Result<u32> {
    Ok(u32::from_be_bytes(
        b.get(..4).ok_or("Short packet")?.try_into()?,
    ))
}
fn string(b: &[u8]) -> Vec<u8> {
    [(b.len() as u32).to_be_bytes().as_slice(), b].concat()
}
fn value(b: &[u8]) -> Result<&[u8]> {
    b.get(4..4 + u32be(b)? as usize)
        .ok_or_else(|| "Bad field".into())
}
struct Wire {
    input: ChildStdin,
    output: ChildStdout,
    id: u32,
}
type State = (u64, u32, V);
static LAST: LazyLock<Mutex<HashMap<(String, String), State>>> = LazyLock::new(Default::default);
impl Wire {
    fn request(&mut self, code: u8, data: &[u8]) -> Result<u32> {
        self.id += 1;
        self.input.write_all(&string(
            &[&[code][..], &self.id.to_be_bytes(), data].concat(),
        ))?;
        Ok(self.id)
    }
    fn read(&mut self) -> Result<(u32, u8, Vec<u8>)> {
        let mut n = [0; 4];
        self.output.read_exact(&mut n)?;
        let len = u32be(&n)? as usize;
        if !(5..=262144).contains(&len) {
            return Err("Bad packet".into());
        }
        let mut b = vec![0; len];
        self.output.read_exact(&mut b)?;
        Ok((u32be(&b[1..])?, b[0], b.split_off(5)))
    }
    fn call(&mut self, code: u8, data: &[u8], expected: u8) -> Result<Option<Vec<u8>>> {
        let id = self.request(code, data)?;
        let (got, ty, res) = self.read()?;
        if got != id {
            return Err("Wrong response".into());
        }
        if ty == 101 && u32be(&res)? == 2 {
            return Ok(None);
        }
        if ty != expected || ty == 101 && u32be(&res)? != 0 {
            return Err("SFTP unavailable".into());
        }
        Ok(Some(res))
    }
    fn stat(&mut self, path: &str) -> Result<Option<(u64, u32)>> {
        let Some(a) = self.call(7, &string(path.as_bytes()), 105)? else {
            return Ok(None);
        };
        Self::attributes(&a).map(Some)
    }
    // Pipeline independent stats. A missing historical file is normal on Windows.
    fn stats(&mut self, paths: &[String]) -> Result<HashMap<String, (u64, u32)>> {
        let mut found = HashMap::new();
        for group in paths.chunks(24) {
            let mut pending = HashMap::new();
            for path in group {
                pending.insert(self.request(7, &string(path.as_bytes()))?, path);
            }
            while !pending.is_empty() {
                let (id, kind, data) = self.read()?;
                let path = pending.remove(&id).ok_or("Unexpected stat response")?;
                match kind {
                    105 => {
                        found.insert(path.clone(), Self::attributes(&data)?);
                    }
                    101 if matches!(u32be(&data)?, 2 | 3) => (),
                    _ => return Err("Session stat failed".into()),
                }
            }
        }
        Ok(found)
    }
    fn attributes(a: &[u8]) -> Result<(u64, u32)> {
        let flags = u32be(a)?;
        if flags & 9 != 9 {
            return Err("Incomplete stat".into());
        }
        let mut at = 12;
        if flags & 2 != 0 {
            at += 8
        }
        if flags & 4 != 0 {
            if u32be(a.get(at..).ok_or("Invalid mode")?)? & 0o170000 != 0o100000 {
                return Err("Expected regular file".into());
            }
            at += 4
        }
        Ok((
            u64::from_be_bytes(a.get(4..12).ok_or("Missing size")?.try_into()?),
            u32be(a.get(at + 4..).ok_or("Missing time")?)?,
        ))
    }
    fn bytes(&mut self, path: &str, offset: u64, n: usize) -> Result<Vec<u8>> {
        if n > 32 * 1024 * 1024 {
            return Err("Oversized metadata".into());
        }
        let open = [
            string(path.as_bytes()),
            1u32.to_be_bytes().to_vec(),
            vec![0; 4],
        ]
        .concat();
        let h = self.call(3, &open, 102)?.ok_or("File disappeared")?;
        let mut out = vec![0; n];
        for start in (0..n).step_by(524288) {
            let mut pending = HashMap::new();
            for i in (start..(start + 524288).min(n)).step_by(32768) {
                let len = (n - i).min(32768);
                let id = self.request(
                    5,
                    &[
                        h.as_slice(),
                        &(offset + i as u64).to_be_bytes(),
                        &(len as u32).to_be_bytes(),
                    ]
                    .concat(),
                )?;
                pending.insert(id, (i, len));
            }
            while !pending.is_empty() {
                let (id, ty, b) = self.read()?;
                let (i, len) = pending.remove(&id).ok_or("Unrequested read")?;
                if ty != 103 || value(&b)?.len() != len {
                    return Err("Partial SFTP read".into());
                }
                out[i..i + len].copy_from_slice(value(&b)?);
            }
        }
        self.call(4, &h, 101)?;
        Ok(out)
    }
}
fn lifecycle(b: &[u8], partial: bool) -> V {
    let mut events = vec![];
    for l in b.split(|c| *c == 10).skip(usize::from(partial)) {
        let Ok(v) = serde_json::from_slice::<V>(l) else {
            continue;
        };
        let p = &v["payload"];
        let kind = match (v["type"].as_str(), p["type"].as_str()) {
            (Some("event_msg"), Some(k @ ("task_started" | "task_complete"))) => k,
            (Some("response_item"), Some("message")) if p["role"] == "user" => "user",
            _ => continue,
        };
        if let Ok(t) = OffsetDateTime::parse(v["timestamp"].as_str().unwrap_or(""), &Rfc3339) {
            events.push(json!({"type":kind,"at":(t.unix_timestamp_nanos()/1000000) as i64}))
        }
    }
    V::Array(events)
}
fn merge_events(events: &mut V, old: &V) {
    let Some(out) = events.as_array_mut() else {
        return;
    };
    for kind in ["task_started", "task_complete", "user"] {
        if !out.iter().any(|e| e["type"] == kind) {
            if let Some(last) = old
                .as_array()
                .and_then(|a| a.iter().rev().find(|e| e["type"] == kind))
            {
                out.push(last.clone());
            }
        }
    }
}
fn rows(db: &rusqlite::Connection) -> Result<(Vec<V>, Vec<V>)> {
    db.execute_batch("PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;")?;
    let mut stmt=db.prepare("SELECT id,name,title,preview,cwd,project_id,source,recency_at,rollout_path,attached_thread_parent_id FROM threads WHERE archived=0 ORDER BY recency_at DESC LIMIT 5000")?;
    let mut rows = vec![];
    let mut q = stmt.query([])?;
    while let Some(row) = q.next()? {
        let mut v = json!({});
        for (i, k) in [
            "id",
            "name",
            "title",
            "preview",
            "cwd",
            "project_id",
            "source",
            "recency_at",
            "rollout_path",
            "attached_thread_parent_id",
        ]
        .iter()
        .enumerate()
        {
            v[*k] = if i == 7 {
                json!(row.get::<_, Option<i64>>(i)?)
            } else {
                json!(row.get::<_, Option<String>>(i)?)
            };
        }
        rows.push(v)
    }
    // Older hosts have threads but no project registry.
    let mut folders = Vec::new();
    if let Ok(mut roots) = db.prepare("SELECT p.name,r.path FROM projects p JOIN project_roots r ON r.project_id=p.id ORDER BY p.name,r.position") {
        let records = roots.query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?;
        for (name,path) in records.flatten() {
            folders.push(json!({"name":name,"path":path}));
        }
    }
    Ok((rows, folders))
}
fn metadata(mut data: Vec<u8>, wal: Vec<u8>) -> Result<(Vec<V>, Vec<V>)> {
    use rusqlite::Connection;
    if data.len() < 100 || !data.starts_with(b"SQLite format 3\0") {
        return Err("Not a database".into());
    }
    if wal.is_empty() {
        data[18] = 1;
        data[19] = 1;
        let mut db = Connection::open_in_memory()?;
        db.deserialize_read_exact("main", data.as_slice(), data.len(), true)?;
        return rows(&db);
    }
    // Let SQLite validate WAL checksums and commit boundaries on a private copy.
    use std::{fs, os::unix::fs::DirBuilderExt};
    struct Temp(std::path::PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let path = std::env::temp_dir().join(format!(
        "at-db-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos()
    ));
    fs::DirBuilder::new().mode(0o700).create(&path)?;
    let tmp = Temp(path);
    fs::write(tmp.0.join("data"), data)?;
    fs::write(tmp.0.join("data-wal"), wal)?;
    let db = Connection::open(tmp.0.join("data"))?;
    rows(&db)
}
pub fn fetch(host: &str, input: ChildStdin, output: ChildStdout) -> Result<V> {
    let mut w = Wire {
        input,
        output,
        id: 2,
    };
    w.call(1, &[], 2)?;
    let db = ".codex/state_5.sqlite";
    let wal = ".codex/state_5.sqlite-wal";
    let before = w.stat(db)?.ok_or("No database")?;
    let tail = w.stat(wal)?;
    let data = w.bytes(db, 0, before.0 as usize)?;
    let journal = match tail {
        Some((n, _)) if n > 0 => w.bytes(wal, 0, n as usize)?,
        _ => vec![],
    };
    // Concurrent appends leave the prefix intact. A different WAL generation
    // or checkpoint requires another snapshot. SQLite checks the frames locally.
    let after = w.stat(wal)?;
    if w.stat(db)? != Some(before)
        || (after != tail
            && !match (tail, after) {
                (Some((len, _)), Some((now, _))) if len >= 32 && now >= len => {
                    w.bytes(wal, 0, 32)? == journal[..32]
                }
                _ => false,
            })
    {
        return Err("Remote snapshot changed".into());
    }
    let (mut all, folders) = metadata(data, journal)?;
    let mut cache = HashMap::new();
    let mut paths = Vec::new();
    let mut indices = Vec::new();
    for (i, row) in all.iter_mut().enumerate() {
        let path = row
            .as_object_mut()
            .unwrap()
            .remove("rollout_path")
            .unwrap_or_default();
        row["events"] = json!([]);
        let norm = path.as_str().unwrap_or("").replace('\\', "/");
        let Some((_, rel)) = norm.rsplit_once("/.codex/sessions/") else {
            continue;
        };
        if rel
            .split('/')
            .any(|s| s == ".." || s == "." || s.is_empty() || s.contains(':'))
            || !rel.ends_with(".jsonl")
        {
            continue;
        }
        let p = format!(".codex/sessions/{rel}");
        paths.push(p);
        indices.push(i);
    }
    let stats = w.stats(&paths)?;
    for (i, p) in indices.into_iter().zip(paths) {
        let row = &mut all[i];
        let Some(&(n, t)) = stats.get(&p) else {
            continue;
        };
        let key = (host.to_owned(), p.clone());
        let hit = LAST.lock().unwrap().get(&key).cloned();
        let events =
            if let Some((_, _, v)) = hit.as_ref().filter(|(size, ts, _)| *size == n && *ts == t) {
                v.clone()
            } else {
                let start = n.saturating_sub(524288);
                let mut events = lifecycle(&w.bytes(&p, start, (n - start) as usize)?, start > 0);
                if let Some((size, _, old)) = hit {
                    // A long running turn can push its start beyond the tail.
                    if start > 0 && n > size && start < size {
                        merge_events(&mut events, &old);
                    }
                }
                events
            };
        row["events"] = events.clone();
        row["mtimeMs"] = json!(t as u64 * 1000);
        cache.insert(key, (n, t, events));
    }
    let mut old = LAST.lock().unwrap();
    old.retain(|(h, _), _| h != host);
    old.extend(cache);
    Ok(json!({"threads":all,"folders":folders}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_remote_turn_keeps_start_until_completion() {
        let prior = json!([{"type":"task_started","at":10},{"type":"user","at":11}]);
        let mut tail = json!([]);
        merge_events(&mut tail, &prior);
        assert_eq!(tail, prior);
        let mut done = json!([{"type":"task_complete","at":15}]);
        merge_events(&mut done, &tail);
        assert_eq!(done[0]["at"], 15);
        let mut next = json!([{"type":"task_started","at":20}]);
        merge_events(&mut next, &done);
        assert_eq!(next[0]["at"], 20);
        assert_eq!(next.as_array().unwrap().len(), 3);
    }
    #[test]
    fn active_wal() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("at-wal-test-{}", std::process::id()));
        std::fs::create_dir(&dir)?;
        let db = rusqlite::Connection::open(dir.join("data"))?;
        db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE threads(id,name,title,preview,cwd,project_id,source,recency_at,rollout_path,attached_thread_parent_id,archived); INSERT INTO threads(id,archived) VALUES ('abc',0);")?;
        let snapshot = metadata(
            std::fs::read(dir.join("data"))?,
            std::fs::read(dir.join("data-wal"))?,
        );
        drop(db);
        std::fs::remove_dir_all(dir)?;
        assert_eq!(snapshot?.0[0]["id"], "abc");
        Ok(())
    }
}
