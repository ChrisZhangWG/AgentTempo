export const CORE_SCHEMA_VERSION = 1;
export const CORE_FILE_NAME = "core-v1.json";

export function createCoreState(now = new Date().toISOString()) {
  return {
    schemaVersion: CORE_SCHEMA_VERSION,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    migration: null,
    workstreams: { items: [], hiddenIds: [], projectRoots: {} },
    timeline: { tasks: [] },
    memberships: { primaryAssignments: {}, manual: {} },
    attention: {
      unreadSince: {},
      completionCursors: {},
      hiddenThreads: {},
      autoRouteKnownThreadIds: [],
    },
    overview: {
      pinnedWorkstreamIds: [],
      selectedThreads: {},
      dismissedThreads: {},
      projectOrderIds: [],
      hiddenWorkstreamIds: [],
      projectLanes: {},
      sessionOrderByWorkstream: {},
      projectRailHidden: false,
      sessionRailHidden: false,
    },
    notifications: { mode: "balanced", volume: 1, sentMessageSound: true },
    pendingSessionIntent: null,
  };
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Deliberately validates the durable document shape before normalisation. The
 * normaliser is permissive by design (it cleans user supplied fields), but it
 * must never turn a truncated/corrupt state file into a silently empty Core.
 */
export function assertCoreDocument(value) {
  if (!isRecord(value) || value.schemaVersion !== CORE_SCHEMA_VERSION) {
    throw new Error("Unsupported or missing Core schema version");
  }
  if (!Number.isInteger(value.revision) || value.revision < 0) {
    throw new Error("Core revision is missing or invalid");
  }
  if (typeof value.createdAt !== "string" || typeof value.updatedAt !== "string") {
    throw new Error("Core timestamps are missing");
  }
  for (const key of ["workstreams", "timeline", "memberships", "attention", "overview", "notifications"]) {
    if (!isRecord(value[key])) throw new Error(`Core ${key} section is missing`);
  }
  if (!Array.isArray(value.workstreams.items) || !Array.isArray(value.timeline.tasks)) {
    throw new Error("Core collection sections are invalid");
  }
  for (const [section, keys] of Object.entries({
    memberships: ["primaryAssignments", "manual"],
    attention: ["unreadSince", "completionCursors", "hiddenThreads", "autoRouteKnownThreadIds"],
    overview: ["pinnedWorkstreamIds", "selectedThreads", "dismissedThreads", "projectOrderIds", "hiddenWorkstreamIds", "projectLanes", "sessionOrderByWorkstream"],
  })) {
    for (const key of keys) {
      if (!(key in value[section])) throw new Error(`Core ${section}.${key} is missing`);
    }
  }
  return value;
}
