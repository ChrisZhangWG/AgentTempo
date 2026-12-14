// Read-only Codex stdio client. Only initialize, list and metadata reads.
// An isolated command is injected by the fixture runner.
use crate::{index::Result, views::rows};
use serde_json::{json, Value as V};
use std::{
    collections::HashSet,
    io::{BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        self.0.stdin.take();
        for _ in 0..20 {
            if matches!(self.0.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(10))
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn project(t: &V) -> V {
    let status = &t["status"];
    let flag = |k: &str| rows(&status["activeFlags"]).any(|v| v == k);
    let mut v = json!({"id":t["id"],"name":([&t["name"],&t["preview"]]).into_iter().filter_map(V::as_str).find(|s|!s.is_empty()).unwrap_or("Untitled Codex thread"),
 "preview":t["preview"].as_str().unwrap_or(""),"cwd":t["cwd"].as_str().filter(|s|!s.is_empty()),"projectId":t["projectId"],"recencyAt":t["recencyAt"],"nativeActivityAt":t["recencyAt"].as_i64().unwrap_or(0).saturating_mul(1000)});
    for k in ["sessionId", "source"] {
        if let Some(x) = t.get(k) {
            v[k] = x.clone()
        }
    }
    if t.get("status").is_some() {
        v["rawStatus"] = status.clone()
    }
    let (state, reason) = match status["type"].as_str() {
        Some("active") if flag("waitingOnApproval") => {
            v["waitingKind"] = json!("approval");
            ("waiting", "Waiting on approval")
        }
        Some("active") if flag("waitingOnUserInput") => {
            v["waitingKind"] = json!("userInput");
            ("waiting", "Waiting on user input")
        }
        Some("active") => ("running", "App Server reports an active thread"),
        Some("idle") => {
            v["completionScope"] = json!("turn");
            ("completed", "Current turn is idle")
        }
        Some("notLoaded") => (
            "stale",
            "Thread is stored but not loaded in this App Server",
        ),
        Some(other) => {
            v["state"] = json!("stale");
            v["reason"] = json!(format!("App Server status: {other}"));
            return v;
        }
        None => ("stale", "App Server did not return a runtime status"),
    };
    v["state"] = json!(state);
    v["reason"] = json!(reason);
    v
}
pub fn collect(mut command: Command, retained: &[String]) -> Result<V> {
    let mut process = Process(
        command
            .args(["app-server", "--listen", "stdio://"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?,
    );
    let reader = BufReader::new(process.0.stdout.take().unwrap());
    let (send, rx) = mpsc::sync_channel(8);
    thread::spawn(move || {
        for line in reader.lines().map_while(std::result::Result::ok) {
            let Ok(v) = serde_json::from_str::<V>(&line) else {
                continue;
            };
            if v["id"].is_u64() && send.send(v).is_err() {
                break;
            }
        }
    });
    let input = process.0.stdin.as_mut().unwrap();
    let mut pending = std::collections::HashMap::new();
    let mut receive = |id: u64, until: Instant| -> Result<V> {
        loop {
            let v: V = if let Some(v) = pending.remove(&id) {
                v
            } else {
                rx.recv_timeout(until.saturating_duration_since(Instant::now()))?
            };
            if v["id"] == id {
                return if v["error"].is_null() {
                    Ok(v["result"].clone())
                } else {
                    Err("Codex RPC failed".into())
                };
            }
            if pending.len() < 8 {
                pending.insert(v["id"].as_u64().unwrap(), v);
            }
            if Instant::now() >= until {
                return Err("Codex timeout".into());
            }
        }
    };
    writeln!(
        input,
        "{}",
        json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"human_workstream_manager_probe","title":"Human Workstream Manager Probe","version":"0.1.0"}}})
    )?;
    receive(1, Instant::now() + Duration::from_secs(8))?;
    writeln!(input, "{}", json!({"method":"initialized","params":{}}))?;
    writeln!(
        input,
        "{}",
        json!({"id":2,"method":"thread/list","params":{"limit":100,"archived":false,"sourceKinds":["cli","vscode","exec","appServer","subAgent","subAgentReview","subAgentCompact","subAgentThreadSpawn","subAgentOther","unknown"],"modelProviders":[],"sortKey":"recency_at","sortDirection":"desc"}})
    )?;
    let result = receive(2, Instant::now() + Duration::from_secs(15))?;
    let mut threads = rows(&result["data"]).map(project).collect::<Vec<_>>();
    let mut seen = threads
        .iter()
        .filter_map(|t| t["id"].as_str().map(str::to_owned))
        .collect::<HashSet<_>>();
    let missing: Vec<_> = retained
        .iter()
        .filter(|id| seen.insert((*id).clone()))
        .collect();
    let until = Instant::now() + Duration::from_secs(8);
    let mut seq = 3u64;
    for batch in missing.chunks(8) {
        if Instant::now() >= until {
            break;
        }
        for (i, id) in batch.iter().enumerate() {
            writeln!(
                input,
                "{}",
                json!({"method":"thread/read","id":seq+i as u64,"params":{"threadId":id,"includeTurns":false}})
            )?;
        }
        for id in batch {
            if let Ok(r) = receive(seq, until) {
                if r["thread"]["id"] == **id {
                    threads.push(project(&r["thread"]))
                }
            }
            seq += 1;
        }
    }
    Ok(json!({"ok":true,"threads":threads,"nextCursor":result["nextCursor"]}))
}

// No user session, configuration, token or environment is inherited. Only an
// empty fixture home is permitted. This checks the installed protocol version.
pub fn empty_probe(dir: &std::path::Path) -> Result<()> {
    let root = crate::store::fixture_root(dir)?;
    if std::fs::read_dir(&root)?.next().is_some() {
        return Err("Empty fixture required".into());
    }
    let home = root.join(".codex");
    std::fs::create_dir(&home)?;
    let mut command = Command::new(
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    );
    command
        .env_clear()
        .env("HOME", &root)
        .env("CODEX_HOME", &home)
        .env("TMPDIR", &root)
        .env("PATH", "/usr/bin:/bin")
        .current_dir(&root);
    let snapshot = collect(command, &[])?;
    if !snapshot["threads"].as_array().is_some_and(Vec::is_empty) {
        return Err("Expected empty test home".into());
    }
    println!("PASS installed Codex, isolated initialize and read-only thread/list, 0 sessions");
    Ok(())
}

// Local protocol fixture, no subprocess tools or external services.
pub fn simulate() -> Result<()> {
    let data: V = serde_json::from_slice(&std::fs::read(".codex/runtime.json")?)?;
    let mut pending = vec![];
    for l in std::io::stdin().lock().lines() {
        let v: V = serde_json::from_str(&l?)?;
        let id = &v["id"];
        match v["method"].as_str() {
            Some("initialize") => println!("{}", json!({"id":id,"result":{}})),
            Some("initialized") => continue,
            Some("thread/list")
                if data["offline"] != true
                    && v["params"]["limit"] == 100
                    && v["params"]["archived"] == false =>
            {
                println!("{}", json!({"id":id,"result":{"data":data["listed"]}}))
            }
            Some("thread/read") if v["params"]["includeTurns"] == false => {
                pending.push(json!({"id":id,"result":{"thread":rows(&data["retained"]).find(|t|t["id"]==v["params"]["threadId"])}}));
                if pending.len() == rows(&data["retained"]).count() {
                    for reply in pending.drain(..).rev() {
                        println!("{reply}")
                    }
                }
            }
            _ => return Err("Unexpected request".into()),
        }
    }
    Ok(())
}
