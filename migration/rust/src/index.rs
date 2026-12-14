use crate::rollout::rollout_id;
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::LazyLock,
};
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
static REQUEST: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("(?i)## My request(?: for Codex)?:").unwrap());
static IMAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<image\b.*?</image>").unwrap());

fn body(p: &Value) -> String {
    let user = p["role"] == "user";
    if p["type"] != "message"
        || (!user
            && (p["role"] != "assistant"
                || (p["channel"] != "final" && p["phase"] != "final_answer")))
    {
        return String::new();
    }
    if user
        && p["internal_chat_message_metadata_passthrough"]["content_item_kinds"]
            .as_array()
            .is_some_and(|k| {
                !k.iter()
                    .any(|a| a.as_str().is_some_and(|s| s.starts_with("user.")))
            })
    {
        return String::new();
    }
    let mut s = p["content"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|a| a["text"].as_str().unwrap_or_default())
        .collect::<Vec<_>>()
        .join(" ");
    if user {
        if let Some(m) = REQUEST.find_iter(&s).last() {
            s = s[m.end()..].to_string()
        } else if [
            "<recommended_plugins",
            "<environment_context",
            "<external_codex_apps_open_page",
            "# AGENTS.md instructions",
        ]
        .iter()
        .any(|prefix| s.trim_start().starts_with(prefix))
        {
            return String::new();
        }
        s = IMAGE.replace_all(&s, " ").to_string()
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}
fn collect(dir: &Path, paths: &mut Vec<PathBuf>) -> Result<()> {
    for e in fs::read_dir(dir)? {
        let e = e?;
        let t = e.file_type()?;
        if t.is_dir() {
            collect(&e.path(), paths)?
        } else if t.is_file()
            && [".jsonl", ".jsonl.zst"]
                .iter()
                .any(|suffix| e.file_name().to_string_lossy().ends_with(suffix))
        {
            paths.push(e.path())
        }
    }
    Ok(())
}
fn fingerprint(f: &mut File, n: u64) -> Result<String> {
    let len = n.min(256);
    let mut v = vec![0; len as usize * 2];
    f.rewind()?;
    f.read_exact(&mut v[..len as usize])?;
    f.seek(SeekFrom::Start(n - len))?;
    f.read_exact(&mut v[len as usize..])?;
    Ok(format!("{:x}", Sha256::digest(&v)))
}
const SCHEMA: &str = include_str!("schema.sql");
pub fn open(dir: &Path) -> Result<Connection> {
    open_named(dir, "at-migration.sqlite")
}
pub(crate) fn open_named(dir: &Path, name: &str) -> Result<Connection> {
    fs::create_dir_all(dir)?;
    let path = dir.join(name);
    if !path.exists() {
        File::options()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)?;
    }
    if path.symlink_metadata()?.file_type().is_symlink() {
        return Err("Index symlink refused".into());
    }
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    let db = Connection::open(path)?;
    db.execute_batch(SCHEMA)?;
    Ok(db)
}
pub fn refresh(db: &mut Connection, roots: &[PathBuf]) -> Result<(usize, u64, i64)> {
    let mut paths = vec![];
    for root in roots {
        collect(&root.canonicalize()?, &mut paths)?
    }
    paths.sort();
    paths.dedup();
    let mut bytes = 0;
    let tx = db.transaction()?;
    let mut changed = false;
    let known = tx
        .prepare("SELECT path FROM files")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for p in known {
        if paths.binary_search(&PathBuf::from(&p)).is_err() {
            for table in ["messages", "files", "fingerprints"] {
                tx.execute(&format!("DELETE FROM {table} WHERE path=?"), [&p])?;
            }
            changed = true
        }
    }
    for path in &paths {
        let name = path.to_str().ok_or("Invalid filename")?;
        let mut f = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)?;
        let m = f.metadata()?;
        let size = m.len();
        let ms = m.mtime() as f64 * 1000. + m.mtime_nsec() as f64 / 1e6;
        let old=tx.query_row("SELECT size,mtime,offset,title,internal,digest FROM files LEFT JOIN fingerprints USING(path) WHERE path=?",[name],|r| Ok((r.get::<_,u64>(0)?,r.get::<_,f64>(1)?,r.get::<_,u64>(2)?,r.get::<_,String>(3)?,r.get::<_,bool>(4)?,r.get::<_,Option<String>>(5)?))).optional()?;
        let compressed = name.ends_with(".zst");
        let (mut offset, mut title, mut internal) = (0, String::new(), false);
        if let Some((n, t, pos, prev, hidden, digest)) = old {
            if n == size && t == ms && n == pos {
                continue;
            }
            if !compressed && size > n && pos <= n && Some(fingerprint(&mut f, pos)?) == digest {
                offset = pos;
                title = prev;
                internal = hidden
            }
        }
        changed = true;
        let id = rollout_id(path);
        if offset == 0 {
            tx.execute("DELETE FROM messages WHERE path=?", [name])?;
        }
        f.seek(SeekFrom::Start(offset))?;
        let input = (&mut f).take(size - offset);
        let stream: Box<dyn Read + '_> = if compressed {
            Box::new(zstd::Decoder::new(input)?)
        } else {
            Box::new(input)
        };
        let mut reader = BufReader::new(stream);
        let mut buf = vec![];
        let mut insert =
            tx.prepare_cached("INSERT INTO messages(path,role,body) VALUES (?,?,?)")?;
        loop {
            buf.clear();
            let n = reader.read_until(b'\n', &mut buf)?;
            bytes += n as u64;
            if !buf.ends_with(b"\n") {
                break;
            }
            offset += n as u64;
            let Ok(e) = serde_json::from_slice::<Value>(&buf) else {
                continue;
            };
            let p = &e["payload"];
            if e["type"] == "session_meta" {
                let source = &p["source"];
                let sub = if source["subagent"].is_null() {
                    &source["subAgent"]
                } else {
                    &source["subagent"]
                };
                let spawn = if sub["thread_spawn"].is_null() {
                    &sub["threadSpawn"]
                } else {
                    &sub["thread_spawn"]
                };
                internal = sub["other"] == "guardian"
                    || spawn["parent_thread_id"].is_string()
                    || spawn["parentThreadId"].is_string()
                    || spawn["depth"].as_i64().unwrap_or(0) > 0;
            }
            if internal || id.is_none() || e["type"] != "response_item" {
                continue;
            }
            let text = body(p);
            if text.is_empty() {
                continue;
            }
            if title.is_empty() && p["role"] == "user" {
                title = text.chars().take(100).collect()
            }
            insert.execute(params![name, p["role"].as_str(), text])?;
        }
        drop(reader);
        if compressed {
            offset = size
        }
        if internal {
            tx.execute("DELETE FROM messages WHERE path=?", [name])?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO files VALUES (?,?,?,?,?,?,?)",
            params![name, size, ms, offset, id, title, internal],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO fingerprints VALUES (?,?)",
            params![name, fingerprint(&mut f, offset)?],
        )?;
    }
    if changed {
        tx.execute_batch("UPDATE at_meta SET revision=revision+1")?;
    }
    let rev = tx.query_row("SELECT revision FROM at_meta", [], |r| r.get(0))?;
    tx.commit()?;
    Ok((paths.len(), bytes, rev))
}
