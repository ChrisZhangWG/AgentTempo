use crate::{
    http::{head, header, reply},
    index, search,
};
use percent_encoding::percent_decode_str;
use serde_json::{json, Value as V};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    thread,
};
use tiny_http::{Request, Response};

pub(crate) fn mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "mjs" | "js" => "text/javascript; charset=utf-8",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "jpg" | "jpeg" => "image/jpeg",
        "json" => "application/json; charset=utf-8",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "webm" => "video/webm",
        "webp" => "image/webp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}
fn range(s: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = s.strip_prefix("bytes=")?.split_once('-')?;
    if size == 0 {
        return None;
    }
    if a.is_empty() {
        let n = b.parse::<u64>().ok()?;
        return (n > 0).then_some((size.saturating_sub(n), size - 1));
    }
    let start = a.parse().ok()?;
    let end = if b.is_empty() {
        size - 1
    } else {
        b.parse::<u64>().ok()?.min(size - 1)
    };
    (start <= end).then_some((start, end))
}
fn asset(r: Request, root: &Path, path: &str) {
    let Ok(rel) = percent_decode_str(path.trim_start_matches("/self-tools")).decode_utf8() else {
        return reply(r, 400, json!({}));
    };
    let rel = rel.trim_start_matches('/');
    let base = if crate::host::active() {
        std::env::current_dir()
            .unwrap_or_default()
            .join("self-tools")
    } else {
        root.join("self-tools")
    };
    if rel.contains('\0')
        || Path::new(rel)
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return reply(r, 403, json!({}));
    }
    let name = if rel.is_empty() { "index.html" } else { rel };
    let Ok(file) = base.join(name).canonicalize() else {
        return reply(r, 404, json!({}));
    };
    if !file.starts_with(&base) {
        return reply(r, 403, json!({}));
    }
    let Ok(mut f) = File::open(&file) else {
        return reply(r, 404, json!({}));
    };
    let Ok(meta) = f.metadata() else {
        return reply(r, 404, json!({}));
    };
    if !meta.is_file() {
        return reply(r, 404, json!({}));
    }
    transfer(r, &file, meta.len(), move |start, _| {
        f.seek(SeekFrom::Start(start))?;
        Ok(f)
    })
}
fn transfer<T: Read + Send + 'static>(
    r: Request,
    file: &Path,
    size: u64,
    reader: impl FnOnce(u64, u64) -> std::io::Result<T>,
) {
    let mut headers = vec![
        header("Content-Type", mime(&file)),
        header("Accept-Ranges", "bytes"),
        header("Cache-Control", "no-store"),
        header("X-Content-Type-Options", "nosniff"),
    ];
    let (status, start, len) = if let Some(spec) = head(&r, "Range") {
        let Some((start, end)) = range(&spec, size) else {
            let _ = r.respond(
                Response::empty(416)
                    .with_header(header("Content-Range", &format!("bytes */{size}"))),
            );
            return;
        };
        headers.push(header(
            "Content-Range",
            &format!("bytes {start}-{end}/{size}"),
        ));
        (206, start, end - start + 1)
    } else {
        (200, 0, size)
    };
    let Ok(f) = reader(start, len) else {
        return reply(r, 503, json!({}));
    };
    let _ = r.respond(
        Response::new(
            status.into(),
            headers,
            f.take(len),
            Some(len as usize),
            None,
        )
        .with_chunked_threshold(usize::MAX),
    );
}
pub(crate) fn param(query: &str, key: &str) -> String {
    query
        .split('&')
        .filter_map(|s| s.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| {
            percent_decode_str(&v.replace('+', " "))
                .decode_utf8_lossy()
                .into_owned()
        })
        .unwrap_or_default()
}
fn lookup(root: &Path, preview: bool, query: &str) -> index::Result<(u16, V)> {
    let q = param(query, "q");
    let q = q.trim();
    let id = param(query, "id");
    let anchor = param(query, "anchor");
    if q.encode_utf16().count() > 300
        || (!preview && q.encode_utf16().count() < 2)
        || (preview
            && (anchor.encode_utf16().count() > 600
                || id.len() != 36
                || !id.bytes().enumerate().all(|(i, c)| {
                    if matches!(i, 8 | 13 | 18 | 23) {
                        c == b'-'
                    } else {
                        c.is_ascii_hexdigit()
                    }
                })))
    {
        return Ok((400, json!({"error":"Invalid search or preview request"})));
    }
    if crate::host::active() {
        return crate::optional::invoke(
            root,
            if preview { "preview" } else { "search" },
            json!({"id":id,"q":q,"anchor":anchor}),
        );
    }
    let mut roots = vec![];
    for name in ["sessions", "archived_sessions"] {
        let dir = root.join(".codex").join(name);
        if dir.is_dir() && dir.canonicalize()?.starts_with(root) {
            roots.push(dir)
        }
    }
    if roots.is_empty() {
        return Err("No fixture archive".into());
    }
    let mut db = index::open(root)?;
    let (scanned, bytes, revision) = index::refresh(&mut db, &roots)?;
    if preview {
        let v = search::preview(&db, &id, q, &anchor)?;
        if v.is_null() {
            return Ok((
                404,
                json!({"error":"This conversation is no longer in the local archive."}),
            ));
        }
        return Ok((200, v));
    }
    let mut results = search::search(&db, q)?;
    for v in &mut results {
        if let Some(obj) = v.as_object_mut() {
            obj.shift_remove("path");
            obj.shift_remove("score");
        }
    }
    Ok((
        200,
        json!({"query":q,"scanned":scanned,"indexBytesRead":bytes,"revision":revision,"results":results}),
    ))
}
// Separate bounded workers prevent large media transfers and archive queries
// from delaying menu requests. No background polling or resident search worker.
#[derive(Default)]
pub struct Workers {
    media: Arc<AtomicUsize>,
    search: Arc<AtomicUsize>,
}
impl Workers {
    pub fn start(&self, r: Request, root: &Path, path: &str, query: &str) {
        let preview = path == "/api/session-preview";
        if preview && head(&r, "Origin").is_none() {
            return reply(
                r,
                403,
                json!({"error":"Open AgentTempo to preview a conversation."}),
            );
        }
        let media = path.starts_with("/self-tools");
        let (counter, limit) = if media {
            (&self.media, 8)
        } else {
            (&self.search, 1)
        };
        if counter
            .try_update(Ordering::AcqRel, Ordering::Relaxed, |n| {
                (n < limit).then_some(n + 1)
            })
            .is_err()
        {
            return reply(r, 503, json!({"error":"Busy"}));
        }
        let count = counter.clone();
        let root = root.to_owned();
        let path = path.to_owned();
        let query = query.to_owned();
        thread::spawn(move || {
            if media {
                asset(r, &root, &path)
            } else {
                match lookup(&root, preview, &query) {
                    Ok((code, data)) => reply(r, code, data),
                    Err(_) => reply(r, 500, json!({"error":"Index unavailable"})),
                }
            }
            count.fetch_sub(1, Ordering::Release);
        });
    }
}
