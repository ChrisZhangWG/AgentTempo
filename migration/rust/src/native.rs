use crate::{
    index::{self, Result},
    search,
};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub fn archive(home: &Path, root: &Path) -> Result<(rusqlite::Connection, usize, u64, i64)> {
    let base = home.join(".codex/sessions");
    let mut roots = vec![base.clone()];
    let old = home.join(".codex/archived_sessions");
    if old.try_exists()? {
        roots.push(old)
    }
    if roots
        .iter()
        .any(|p| !p.canonicalize().is_ok_and(|q| q == *p))
    {
        return Err("Invalid archive directory".into());
    }
    let hash = format!("{:x}", Sha256::digest(base.as_os_str().as_encoded_bytes()));
    let folder = root.join("search");
    fs::create_dir_all(&folder)?;
    if folder.canonicalize()? != folder {
        return Err("Unexpected search path".into());
    }
    let mut db = index::open_named(&folder, &format!("messages-{}.sqlite", &hash[..16]))?;
    db.busy_timeout(std::time::Duration::from_secs(10))?;
    let (n, bytes, rev) = index::refresh(&mut db, &roots)?;
    Ok((db, n, bytes, rev))
}
fn dispatch(home: &Path, root: &Path, path: &str, b: &V) -> Result<(u16, V)> {
    match path {
        "/api/ai-session-search" => crate::ai::run(home, root, b, home == root),
        "search" | "preview" => {
            let (db, n, bytes, revision) = archive(home, root)?;
            let q = b["q"].as_str().unwrap_or("");
            if path == "preview" {
                let v = search::preview(
                    &db,
                    b["id"].as_str().ok_or("Missing id")?,
                    q,
                    b["anchor"].as_str().unwrap_or(""),
                )?;
                return if v.is_null() {
                    Ok((
                        404,
                        json!({"error":"This conversation is no longer in the local archive."}),
                    ))
                } else {
                    Ok((200, v))
                };
            }
            let mut results = search::search(&db, q)?;
            for v in &mut results {
                if let Some(o) = v.as_object_mut() {
                    o.shift_remove("score");
                    o.shift_remove("path");
                }
            }
            Ok((
                200,
                json!({"query":q,"scanned":n,"indexBytesRead":bytes,"revision":revision,"results":results}),
            ))
        }
        "/api/v1/core/migrations/local-storage" => crate::legacy::import(root, &b["legacy"]),
        "titles" | "/api/v1/core/sessions" | "/api/v1/core/project-availability" => {
            crate::sessions::dispatch(root, path, b, root == home)
        }
        _ => crate::services::run(home, path, b, root == home),
    }
}
pub fn worker(test: bool) -> Result<()> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("Missing home")?).canonicalize()?;
    let root = if test {
        crate::store::fixture_root(&home)?
    } else {
        home.join("Library/Application Support/AgentTempo/state")
    };
    if root.canonicalize()? != root {
        return Err("Invalid state directory".into());
    }
    let req: V = serde_json::from_reader(io::stdin().lock())?;
    let (status, result) = dispatch(
        &home,
        &root,
        req["path"].as_str().unwrap_or(""),
        &req["body"],
    )
    .unwrap_or((503, json!({"error":"Local service unavailable"})));
    println!("{}", json!({"status":status,"result":result}));
    Ok(())
}
