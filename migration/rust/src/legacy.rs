use crate::{index::Result, normalize, store};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::path::Path;
const KEYS: &[&str] = &[
    "hwm.workstreams.v1",
    "hwm.assignments.v1",
    "hwm.timeline-tasks.v1",
    "hwm.workstream-project-roots.v2",
    "hwm.unread-thread-ids.v1",
    "hwm.hidden-threads.v1",
    "hwm.hidden-workstreams.v1",
    "hwm.notification-mode.v1",
    "hwm.notification-volume.v1",
    "hwm.auto-route-known-threads.v1",
    "hwm.pending-session-intent.v1",
    "hwm.overview-pinned-workstreams.v1",
    "hwm.overview-selected-threads.v1",
    "hwm.overview-dismissed-threads.v1",
    "hwm.overview-project-order.v1",
    "hwm.overview-hidden-workstreams.v1",
    "hwm.overview-project-lanes.v1",
    "hwm.overview-manual-thread-links.v1",
    "hwm.overview-session-order.v1",
    "hwm.overview-project-rail-hidden.v1",
    "hwm.overview-session-rail-hidden.v1",
    "hwm.completion-cursors.v1",
];
pub fn import(root: &Path, b: &V) -> Result<(u16, V)> {
    if !b.is_object() {
        return Ok((400, json!({})));
    }
    let mut ordered = json!({});
    for k in KEYS {
        ordered[*k] = json!(b[*k].as_str())
    }
    let hash = format!("{:x}", Sha256::digest(serde_json::to_vec(&ordered)?));
    let path =
        store::history(root, "migration-sources")?.join(format!("local-storage-v1.{hash}.json"));
    if !path.exists() {
        store::atomic(&path, &serde_json::to_vec(b)?, false)?
    }
    let (bytes, old) = store::read(root)?;
    if !old["migration"].is_null() || old["revision"] != 0 {
        let reason = if old["migration"]["sourceHash"] == hash {
            "already-migrated"
        } else {
            "core-exists"
        };
        return Ok((200, json!({"state":old,"imported":false,"reason":reason})));
    }
    let now = crate::sessions::now()?;
    let parse =
        |i: usize| serde_json::from_str::<V>(b[KEYS[i]].as_str().unwrap_or("")).unwrap_or_default();
    let group = |i| {
        let mut v = json!({});
        for (k, x) in parse(i).as_object().into_iter().flatten() {
            if let Some((p, t)) = k.split_once(':') {
                if x == true && !p.is_empty() && !t.is_empty() {
                    store::set_item(&mut v, p, t, true)
                }
            }
        }
        v
    };
    let mut lanes = parse(16);
    for x in lanes
        .as_object_mut()
        .into_iter()
        .flat_map(|m| m.values_mut())
    {
        if x == "onDeck" {
            *x = json!("on-deck")
        }
    }
    let mut unread = json!({});
    let stamp = time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1000000;
    for (k, v) in parse(4).as_object().into_iter().flatten() {
        if v == true {
            unread[k] = json!(stamp)
        } else if v.as_f64().is_some_and(|n| n > 0.) {
            unread[k] = v.clone()
        }
    }
    for id in parse(4)
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(V::as_str)
    {
        unread[id] = json!(stamp)
    }
    let state = json!({"revision":0,"createdAt":old["createdAt"],"updatedAt":now,
 "workstreams":{"items":parse(0),"hiddenIds":parse(6),"projectRoots":parse(3)},
 "timeline":{"tasks":parse(2)},"memberships":{"primaryAssignments":parse(1),"manual":parse(17)},
 "attention":{"unreadSince":unread,"completionCursors":parse(21),"hiddenThreads":parse(5),"autoRouteKnownThreadIds":parse(9)},
 "overview":{"pinnedWorkstreamIds":parse(11),"selectedThreads":group(12),"dismissedThreads":group(13),"projectOrderIds":parse(14),"hiddenWorkstreamIds":parse(15),"projectLanes":lanes,"sessionOrderByWorkstream":parse(18),"projectRailHidden":b[KEYS[19]]=="true","sessionRailHidden":b[KEYS[20]]=="true"},
 "notifications":{"mode":b[KEYS[7]],"volume":parse(8)},"pendingSessionIntent":parse(10),"migration":{"source":"localStorage-v1","sourceHash":hash,"completedAt":now}});
    let next = store::save(root, bytes, old, normalize::state(&state), &now, false)?;
    Ok((
        200,
        json!({"state":next,"imported":true,"reason":"imported"}),
    ))
}
