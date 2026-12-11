import { createHash } from "node:crypto";
import { normalizeCoreState } from "./normalize.mjs";

export const LEGACY_STORAGE_KEYS = [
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

function parse(value, fallback) {
  if (typeof value !== "string") return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

function object(values, key) {
  const parsed = parse(values[key], {});
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function strings(values, key) {
  const parsed = parse(values[key], []);
  return Array.isArray(parsed) ? parsed : [];
}

function array(values, key) {
  const parsed = parse(values[key], []);
  return Array.isArray(parsed) ? parsed : [];
}

function booleanRecord(values, key) {
  return Object.fromEntries(Object.entries(object(values, key))
    .filter(([id, value]) => typeof id === "string" && value === true)
    .map(([id]) => [id, true]));
}

/** Page state stores selection as a flat { "workstream:thread": true } map. */
function groupedThreadRecord(values, key) {
  const grouped = {};
  for (const [compound, enabled] of Object.entries(object(values, key))) {
    if (enabled !== true || typeof compound !== "string") continue;
    const separator = compound.indexOf(":");
    if (separator <= 0 || separator === compound.length - 1) continue;
    const workstreamId = compound.slice(0, separator);
    const threadId = compound.slice(separator + 1);
    (grouped[workstreamId] ??= []).push(threadId);
  }
  return grouped;
}

function canonicalProjectLanes(values) {
  return Object.fromEntries(Object.entries(object(values, "hwm.overview-project-lanes.v1"))
    .flatMap(([workstreamId, lane]) => {
      if (lane === "focus" || lane === "on-deck" || lane === "onDeck") {
        return [[workstreamId, lane === "onDeck" ? "on-deck" : lane]];
      }
      return [];
    }));
}

export function legacyPayloadHash(values) {
  return createHash("sha256").update(JSON.stringify(Object.fromEntries(
    LEGACY_STORAGE_KEYS.map((key) => [key, typeof values[key] === "string" ? values[key] : null]),
  ))).digest("hex");
}

export function migrateLegacyLocalStorage(values, { now = new Date().toISOString() } = {}) {
  const workstreams = array(values, "hwm.workstreams.v1").map((item) => ({
    id: item?.id,
    title: item?.title,
    subtitle: item?.subtitle,
  }));
  const rawUnread = parse(values["hwm.unread-thread-ids.v1"], {});
  const unreadSince = Array.isArray(rawUnread)
    ? Object.fromEntries(rawUnread.filter((id) => typeof id === "string").map((threadId) => [threadId, Date.parse(now) || 1]))
    : Object.fromEntries(Object.entries(rawUnread && typeof rawUnread === "object" ? rawUnread : {}).flatMap(([threadId, value]) => {
      if (typeof value === "number" && value > 0) return [[threadId, value]];
      return value === true ? [[threadId, Date.parse(now) || 1]] : [];
    }));
  const state = {
    workstreams: {
      items: workstreams,
      hiddenIds: strings(values, "hwm.hidden-workstreams.v1"),
      projectRoots: object(values, "hwm.workstream-project-roots.v2"),
    },
    timeline: { tasks: array(values, "hwm.timeline-tasks.v1") },
    memberships: {
      primaryAssignments: object(values, "hwm.assignments.v1"),
      manual: object(values, "hwm.overview-manual-thread-links.v1"),
    },
    attention: {
      unreadSince,
      completionCursors: object(values, "hwm.completion-cursors.v1"),
      hiddenThreads: booleanRecord(values, "hwm.hidden-threads.v1"),
      autoRouteKnownThreadIds: strings(values, "hwm.auto-route-known-threads.v1"),
    },
    overview: {
      pinnedWorkstreamIds: strings(values, "hwm.overview-pinned-workstreams.v1"),
      selectedThreads: groupedThreadRecord(values, "hwm.overview-selected-threads.v1"),
      dismissedThreads: groupedThreadRecord(values, "hwm.overview-dismissed-threads.v1"),
      projectOrderIds: strings(values, "hwm.overview-project-order.v1"),
      hiddenWorkstreamIds: strings(values, "hwm.overview-hidden-workstreams.v1"),
      projectLanes: canonicalProjectLanes(values),
      sessionOrderByWorkstream: object(values, "hwm.overview-session-order.v1"),
      projectRailHidden: values["hwm.overview-project-rail-hidden.v1"] === "true",
      sessionRailHidden: values["hwm.overview-session-rail-hidden.v1"] === "true",
    },
    notifications: {
      mode: values["hwm.notification-mode.v1"],
      volume: Number.parseFloat(values["hwm.notification-volume.v1"]),
    },
    pendingSessionIntent: parse(values["hwm.pending-session-intent.v1"], null),
    migration: { source: "localStorage-v1", sourceHash: legacyPayloadHash(values), completedAt: now },
  };
  return normalizeCoreState(state, { now, preserveRevision: false });
}
