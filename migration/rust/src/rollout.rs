use regex::Regex;
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    os::unix::fs::MetadataExt,
    path::Path,
    sync::LazyLock,
    time::{SystemTime, UNIX_EPOCH},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

static IMAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<image\b.*?</image>").unwrap());
static MD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"!\[[^\]]*\]\([^)]*\)").unwrap());
static UUID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}").unwrap());
static NOTES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?is)<response-annotations>(.*?)</response-annotations>").unwrap()
});

fn task(text: &str) -> Option<String> {
    let mut t = text.trim().to_owned();
    if t.starts_with("<heartbeat>") {
        t = t
            .split_once("<instructions>")
            .and_then(|(_, v)| v.split_once("</instructions>"))
            .map(|(v, _)| v.trim())
            .unwrap_or("Scheduled task running")
            .into();
    }
    if let Some(body) = t.strip_prefix("<send_user_message_question_reply>") {
        let parsed = serde_json::from_str::<V>(
            body.trim()
                .trim_end_matches("</send_user_message_question_reply>"),
        )
        .unwrap_or(V::Null);
        let mut answers = vec![];
        for r in parsed
            .as_array()
            .map(|v| v.as_slice())
            .unwrap_or(std::slice::from_ref(&parsed))
        {
            let a = if r["answer"].is_null() {
                &r["response"]
            } else {
                &r["answer"]
            };
            if let Some(s) = a.as_str() {
                answers.push(s)
            }
            if let Some(arr) = a.as_array() {
                answers.extend(arr.iter().filter_map(V::as_str))
            }
        }
        t = if answers.is_empty() {
            "Replied to a question".into()
        } else {
            answers.join(" · ")
        };
    }
    if let Some(i) = ["## My request for Codex:", "## My request:"]
        .iter()
        .filter_map(|k| t.rfind(k).map(|i| i + k.len()))
        .max()
    {
        let req = IMAGE.replace_all(&t[i..], " ");
        if !req.trim().is_empty() {
            t = req.trim().into()
        } else if let Some(a) = NOTES
            .captures(&t)
            .and_then(|c| serde_json::from_str::<Vec<V>>(&c[1]).ok())
        {
            if let Some(last) = a
                .iter()
                .rev()
                .filter_map(|v| v["annotation"].as_str())
                .find(|s| !s.trim().is_empty())
            {
                t = last.into()
            }
        }
    }
    let clean = MD
        .replace_all(&IMAGE.replace_all(&t, " "), " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if clean.is_empty() {
        return None;
    }
    if clean.encode_utf16().count() <= 180 {
        return Some(clean);
    }
    let units: Vec<_> = clean.encode_utf16().take(179).collect();
    Some(format!("{}…", String::from_utf16_lossy(&units).trim_end()))
}

#[derive(Default)]
struct Evidence {
    weekly: Option<(i64, u8, i64)>,
    id: Option<String>,
    cwd: V,
    source: V,
    attached: bool,
    fork: V,
    first: String,
    current: Option<String>,
    user: i64,
    message: i64,
    activity: i64,
    start: i64,
    end: i64,
    seq: u64,
    pending: HashMap<String, (u64, bool)>,
}
impl Evidence {
    fn ingest(&mut self, line: &[u8]) {
        let Ok(e) = serde_json::from_slice::<V>(line) else {
            return;
        };
        let p = &e["payload"];
        let kind = p["type"].as_str().unwrap_or("");
        let stamp = || {
            e["timestamp"]
                .as_str()
                .and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
                .map(|x| (x.unix_timestamp_nanos() / 1000000) as i64)
        };
        self.seq += 1;
        match e["type"].as_str() {
            Some("session_meta") if self.id.is_none() => {
                self.id = p["id"].as_str().filter(|s| !s.is_empty()).map(String::from);
                self.cwd = p["cwd"].clone();
                self.source = p["source"].clone();
                self.attached = p["attached_thread"] == true;
                self.fork = p["forked_from_id"].clone()
            }
            Some("event_msg") => {
                if let Some(at) = stamp() {
                    match kind {
                        "token_count" if p["rate_limits"]["limit_id"] == "codex" => {
                            // A weekly window can be primary or secondary. Never
                            // combine it with a short window or a model-specific pool.
                            for key in ["primary", "secondary"] {
                                let w = &p["rate_limits"][key];
                                if let (Some(used), Some(reset)) =
                                    (w["used_percent"].as_f64(), w["resets_at"].as_i64())
                                {
                                    if w["window_minutes"] == 10080
                                        && (0.0..=100.0).contains(&used)
                                        && reset > at / 1000
                                        && reset <= at / 1000 + 604801
                                        && self.weekly.is_none_or(|old| at >= old.0)
                                    {
                                        self.weekly =
                                            Some((at, (100.0 - used).floor() as u8, reset));
                                        break;
                                    }
                                }
                            }
                        }
                        "task_started" => self.start = at,
                        "task_complete" => {
                            self.end = at;
                            if at >= self.start {
                                self.pending.clear()
                            }
                        }
                        _ => (),
                    }
                }
            }
            Some("response_item") => {
                let at = stamp().unwrap_or_default();
                let mut human = false;
                if kind == "message" && p["role"] == "user" {
                    let text = p["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|v| v["text"].as_str().unwrap_or_default())
                        .collect::<Vec<_>>()
                        .join(" ");
                    let text = text.trim();
                    human = match p["internal_chat_message_metadata_passthrough"]
                        ["content_item_kinds"]
                        .as_array()
                    {
                        Some(kinds) => kinds
                            .iter()
                            .any(|v| v.as_str().is_some_and(|s| s.starts_with("user."))),
                        None => {
                            !(text.starts_with("<recommended_plugins>")
                                && text.ends_with("</environment_context>"))
                        }
                    };
                    if human {
                        if self.first.is_empty() {
                            self.first = text.into()
                        }
                        self.current = task(text);
                        self.user = at;
                    }
                }
                if human || (kind == "message" && p["role"] == "assistant") {
                    self.message = self.message.max(at)
                }
                if !human {
                    self.activity = at
                }
                if let Some(id) = p["call_id"].as_str().filter(|s| !s.is_empty()) {
                    match kind {
                        "custom_tool_call_output" | "function_call_output" => {
                            self.pending.remove(id);
                        }
                        "custom_tool_call" | "function_call"
                            if p["name"] == "request_permissions"
                                || p["name"] == "request_user_input" =>
                        {
                            self.pending
                                .insert(id.into(), (self.seq, p["name"] == "request_permissions"));
                        }
                        _ => (),
                    }
                }
            }
            _ => (),
        }
    }
    fn snapshot(&self, path: &Path, mtime: i64) -> V {
        let file = path.to_string_lossy();
        let id = self
            .id
            .as_deref()
            .or_else(|| UUID.find(path.file_name()?.to_str()?).map(|m| m.as_str()))
            .unwrap_or(&file);
        let mut v = json!({"id":id,"name":task(&self.first).unwrap_or_else(||"Untitled Codex thread".into()),"preview":self.first,"currentTask":self.current,"attachedThread":self.attached,"forkedFromId":self.fork,"latestUserMessageAt":self.user,"latestMessageAt":self.message,"cwd":self.cwd,"source":self.source,"recencyAt":mtime/1000,"rolloutPath":file,"latestTaskStartedAt":self.start,"latestTaskCompletedAt":self.end,"latestAgentActivityAt":self.activity});
        if let Some(weekly) = self.weekly {
            v["_weekly"] = json!(weekly);
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let (state, reason) = if let Some((_, approval)) = self.pending.values().max_by_key(|x| x.0)
        {
            v["waitingKind"] = json!(if *approval { "approval" } else { "userInput" });
            (
                "waiting",
                if *approval {
                    "JSONL shows an unresolved permission request"
                } else {
                    "JSONL shows an unresolved user-input request"
                },
            )
        } else if self.end > 0
            && self.start > self.end
            && self.user <= self.end
            && self.activity <= self.start
        {
            ("completed","JSONL contains task_complete; later task_started had no new user message or agent activity")
        } else if self.start > self.end {
            if now - mtime < 600000 {
                (
                    "running",
                    "Latest turn started and has no task_complete event",
                )
            } else {
                (
                    "stale",
                    "Turn has no completion event and the rollout stopped updating",
                )
            }
        } else if self.end > 0 {
            ("completed", "JSONL contains task_complete")
        } else {
            ("stale", "No reliable task lifecycle event found")
        };
        v["state"] = json!(state);
        v["reason"] = json!(reason);
        if state == "completed" {
            v["completionScope"] = json!("turn")
        }
        v
    }
}

#[derive(Default)]
pub struct Cursor {
    ino: u64,
    offset: u64,
    tail: Vec<u8>,
    ev: Evidence,
    mtime: i128,
}
fn boundary(f: &mut File, end: u64) -> io::Result<Vec<u8>> {
    let n = end.min(128);
    f.seek(SeekFrom::Start(end - n))?;
    let mut b = vec![0; n as usize];
    f.read_exact(&mut b)?;
    Ok(b)
}
pub fn rollout_id(p: &Path) -> Option<&str> {
    UUID.find(p.file_name()?.to_str()?).map(|m| m.as_str())
}
impl Cursor {
    pub fn unchanged(&self, s: i64, ns: i64, ino: u64, size: u64) -> bool {
        self.ino == ino && self.offset == size && self.mtime == s as i128 * 1000000000 + ns as i128
    }
    pub fn read(&mut self, path: &Path) -> io::Result<V> {
        let mut f = File::open(path)?;
        let m = f.metadata()?;
        let stamp = m.mtime() as i128 * 1000000000 + m.mtime_nsec() as i128;
        if self.ino != m.ino()
            || self.offset > m.len()
            || (self.offset == m.len() && self.mtime != stamp)
            || boundary(&mut f, self.offset)? != self.tail
        {
            *self = Self::default()
        }
        self.ino = m.ino();
        self.mtime = stamp;
        f.seek(SeekFrom::Start(self.offset))?;
        let mut reader = BufReader::with_capacity(65536, (&mut f).take(m.len() - self.offset));
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let n = reader.read_until(b'\n', &mut buf)?;
            if n == 0 {
                break;
            }
            if buf.last() != Some(&b'\n') {
                // Do not commit a torn record. A valid final object may have no newline.
                if serde_json::from_slice::<V>(&buf).is_err() {
                    break;
                }
            }
            self.ev.ingest(&buf);
            self.offset += n as u64;
        }
        self.tail = boundary(&mut f, self.offset)?;
        Ok(self.ev.snapshot(path, (stamp / 1000000) as i64))
    }
}

#[test]
fn weekly_quota_uses_the_latest_valid_codex_window() {
    let mut evidence = Evidence::default();
    let mut ingest = |pool: &str, slot: &str, minutes: i64, used: f64, reset: i64| {
        let event = json!({
            "timestamp": "2026-01-01T00:00:00Z",
            "type": "event_msg",
            "payload": {"type": "token_count", "rate_limits": {
                "limit_id": pool,
                (slot): {"used_percent": used, "window_minutes": minutes, "resets_at": reset}
            }}
        });
        evidence.ingest(event.to_string().as_bytes());
    };
    let reset = 1767225600 + 86400;
    ingest("codex", "primary", 10080, 10.0, reset);
    ingest("codex", "secondary", 10080, 62.4, reset);
    ingest("codex", "primary", 300, 97.0, reset);
    ingest("other", "primary", 10080, 30.0, reset);
    ingest("codex", "primary", 10080, 105.0, reset);
    ingest("codex", "primary", 10080, 13.0, reset - 86400);
    assert_eq!(evidence.weekly, Some((1767225600000, 37, reset)));
}
