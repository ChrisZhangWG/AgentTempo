// Preserve JS insertion order: memberships also supply the fallback display order.
use serde_json::{json, Map, Value as V};
use std::collections::HashSet;
fn clip(s: &str, n: usize) -> String {
    let mut left = n;
    s.chars()
        .take_while(|c| {
            if c.len_utf16() > left {
                return false;
            }
            left -= c.len_utf16();
            true
        })
        .collect()
}
fn list(x: &V) -> V {
    let mut seen = HashSet::new();
    V::Array(
        x.as_array()
            .into_iter()
            .flatten()
            .filter_map(V::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| clip(s, 300))
            .filter(|s| seen.insert(s.clone()))
            .take(5000)
            .map(V::String)
            .collect(),
    )
}
fn number(v: &V) -> Option<f64> {
    let n = match v {
        V::String(s) if s.trim().is_empty() => 0.,
        V::String(s) => s.trim().parse().ok()?,
        V::Bool(b) => u8::from(*b) as f64,
        V::Null => 0.,
        _ => v.as_f64()?,
    };
    n.is_finite().then_some(n)
}
fn map(v: &V, key: &str) -> V {
    let mut out = Map::new();
    for (k, x) in v.as_object().into_iter().flatten() {
        let val = match key {
            "projectRoots" | "primaryAssignments" => {
                if let Some(s) = x.as_str() {
                    json!(clip(s, 300))
                } else {
                    continue;
                }
            }
            "manual" | "selectedThreads" | "dismissedThreads" | "sessionOrderByWorkstream" => {
                list(x)
            }
            "projectLanes" if matches!(x.as_str(), Some("focus" | "on-deck")) => x.clone(),
            "sessionSortByWorkstream" if x == "custom" && k.encode_utf16().count() <= 300 => {
                x.clone()
            }
            "unreadSince" | "completionCursors" | "activationCursors" => {
                if let Some(n) = number(x).filter(|n| *n > 0.) {
                    if n.fract() == 0. && n < 9.01e15 {
                        json!(n as u64)
                    } else {
                        json!(n)
                    }
                } else {
                    continue;
                }
            }
            "hiddenThreads" | "archivedThreads" | "pinnedSessionKeys" if x == true => json!(true),
            _ => continue,
        };
        out.insert(
            clip(k, if key == "pinnedSessionKeys" { 601 } else { 300 }),
            val,
        );
        if out.len() == 5000 {
            break;
        }
    }
    V::Object(out)
}
pub fn state(s: &V) -> V {
    let w = &s["workstreams"];
    let mut projects = Map::new();
    for p in w["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["id"].is_string() && p["title"].is_string())
        .take(1000)
    {
        let id = clip(p["id"].as_str().unwrap().trim(), 300);
        let title = clip(p["title"].as_str().unwrap().trim(), 240);
        if !id.is_empty() && !title.is_empty() {
            projects.insert(id.clone(),json!({"id":id,"title":title,"subtitle":clip(p["subtitle"].as_str().unwrap_or("Local workstream"),400)}));
        }
    }
    let mut tasks = vec![];
    for t in s["timeline"]["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| t["id"].is_string())
        .take(5000)
    {
        let id = clip(t["id"].as_str().unwrap(), 300);
        let p = clip(t["workstreamId"].as_str().unwrap_or(""), 300);
        if !id.is_empty() && !p.is_empty() {
            tasks.push(json!({"id":id,"workstreamId":p,"title":clip(t["title"].as_str().unwrap_or("Untitled task"),300),"completed":t["completed"]==true,"sessionIds":list(&t["sessionIds"])}))
        }
    }
    let n = &s["notifications"];
    let volume = n.get("volume").and_then(number).unwrap_or(1.).clamp(0., 1.);
    let mode = match n["mode"].as_str() {
        Some("quiet") => "quiet",
        Some("immediate") => "immediate",
        _ => "balanced",
    };
    let mut out = json!({"schemaVersion":1,"revision":s["revision"],"createdAt":s["createdAt"],"updatedAt":s["updatedAt"],"migration":null,"pendingSessionIntent":null,
 "workstreams":{"items":projects.into_iter().map(|(_,v)|v).collect::<Vec<_>>(),"hiddenIds":list(&w["hiddenIds"]),"projectRoots":map(&w["projectRoots"],"projectRoots")},
 "timeline":{"tasks":tasks},"memberships":{},"attention":{"autoRouteKnownThreadIds":list(&s["attention"]["autoRouteKnownThreadIds"])},"overview":{},
 "notifications":{"mode":mode,"volume":volume,"sentMessageSound":n["sentMessageSound"]!=false}});
    let m = &s["migration"];
    if m.is_object() || m.is_array() {
        out["migration"] = json!({"source":clip(m["source"].as_str().unwrap_or("unknown"),100),"sourceHash":clip(m["sourceHash"].as_str().unwrap_or(""),128),"completedAt":m["completedAt"].as_str().unwrap_or(s["updatedAt"].as_str().unwrap_or(""))})
    }
    let intent = &s["pendingSessionIntent"];
    if intent.is_object() || intent.is_array() {
        out["pendingSessionIntent"] = intent.clone()
    }
    for (section, keys) in [
        ("memberships", &["primaryAssignments", "manual"][..]),
        (
            "attention",
            &[
                "unreadSince",
                "completionCursors",
                "activationCursors",
                "hiddenThreads",
                "archivedThreads",
            ][..],
        ),
        (
            "overview",
            &[
                "selectedThreads",
                "dismissedThreads",
                "projectLanes",
                "sessionOrderByWorkstream",
                "pinnedSessionKeys",
                "sessionSortByWorkstream",
            ][..],
        ),
    ] {
        for &key in keys {
            let v = map(&s[section][key], key);
            if !matches!(
                key,
                "pinnedSessionKeys"
                    | "archivedThreads"
                    | "activationCursors"
                    | "sessionSortByWorkstream"
            ) || v.as_object().is_some_and(|m| !m.is_empty())
            {
                out[section][key] = v
            }
        }
    }
    for k in [
        "pinnedWorkstreamIds",
        "hiddenWorkstreamIds",
        "projectOrderIds",
        "shelfPinnedWorkstreamIds",
        "cabinetWorkstreamIds",
    ] {
        let v = list(&s["overview"][k]);
        if !matches!(k, "shelfPinnedWorkstreamIds" | "cabinetWorkstreamIds")
            || v.as_array().is_some_and(|a| !a.is_empty())
        {
            out["overview"][k] = v
        }
    }
    for k in ["projectRailHidden", "sessionRailHidden"] {
        out["overview"][k] = json!(s["overview"][k] == true)
    }
    out
}
