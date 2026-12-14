// Waiting transitions only. No notification on initial load, retry, or a
// refresh of the same waiting thread. Delivery is off the watcher thread.
use serde_json::{json, Value as V};
use std::collections::HashMap;
#[derive(Default)]
pub struct Alerts {
    mode: Option<String>,
    current: Option<String>,
    links: HashMap<String, (String, String)>,
}
impl Alerts {
    pub fn configure(&mut self, p: &V) -> V {
        let mode = match p["mode"].as_str() {
            Some("quiet") => "quiet",
            Some("immediate") => "immediate",
            _ => "balanced",
        };
        self.mode = Some(mode.to_string());
        self.current = p["currentWorkstreamId"].as_str().map(str::to_owned);
        self.links = crate::views::rows(&p["links"])
            .take(5000)
            .filter_map(|v| {
                Some((
                    v["threadId"].as_str()?.to_owned(),
                    (
                        v["workstreamId"].as_str()?.to_owned(),
                        v["workstreamTitle"]
                            .as_str()
                            .unwrap_or("AgentTempo")
                            .chars()
                            .take(120)
                            .collect(),
                    ),
                ))
            })
            .collect();
        json!({"ok":true,"mode":mode,"tracked":self.links.len()})
    }
    pub fn health(&self) -> V {
        json!({"configured":self.mode.is_some(),"mode":self.mode,"tracked":self.links.len(),"baselineReady":self.mode.is_some()})
    }
    pub fn transition(&self, prev: Option<&V>, next: &V) -> Option<V> {
        let prev = prev?;
        if self.mode.as_deref()? == "quiet"
            || prev["id"] != next["id"]
            || prev["state"] == "waiting"
            || next["state"] != "waiting"
            || crate::views::internal(next)
        {
            return None;
        }
        let (id, label) = self.links.get(next["id"].as_str()?)?;
        if self.current.as_ref() == Some(id) {
            return None;
        }
        let title = if next["waitingKind"] == "approval" {
            "Approval required"
        } else {
            "Codex needs your input"
        };
        Some(
            json!({"title":title,"body":format!("{} · {}",next["name"].as_str().unwrap_or("Codex"),label)}),
        )
    }
}
