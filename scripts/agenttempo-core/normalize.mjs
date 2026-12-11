import { CORE_SCHEMA_VERSION, createCoreState } from "./schema.mjs";

const notificationModes = new Set(["quiet", "balanced", "immediate"]);
const projectLanes = new Set(["focus", "on-deck"]);

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function strings(value, max = 5000) {
  return [...new Set((Array.isArray(value) ? value : [])
    .filter((item) => typeof item === "string" && item.trim())
    .map((item) => item.trim().slice(0, 300)))]
    .slice(0, max);
}

function stringMap(value, max = 5000) {
  return Object.fromEntries(Object.entries(object(value))
    .filter(([key, item]) => typeof key === "string" && typeof item === "string")
    .slice(0, max)
    .map(([key, item]) => [key.slice(0, 300), item.slice(0, 300)]));
}

function booleanMap(value, max = 5000, maxKeyLength = 300) {
  return Object.fromEntries(Object.entries(object(value))
    .filter(([key, item]) => typeof key === "string" && item === true)
    .slice(0, max)
    .map(([key]) => [key.slice(0, maxKeyLength), true]));
}

function numericMap(value, max = 5000) {
  return Object.fromEntries(Object.entries(object(value))
    .filter(([key, item]) => typeof key === "string" && Number.isFinite(Number(item)) && Number(item) > 0)
    .slice(0, max)
    .map(([key, item]) => [key.slice(0, 300), Number(item)]));
}

function arrayMap(value, maxEntries = 5000, maxValues = 5000) {
  return Object.fromEntries(Object.entries(object(value))
    .filter(([key]) => typeof key === "string")
    .slice(0, maxEntries)
    .map(([key, item]) => [key.slice(0, 300), strings(item, maxValues)]));
}

function normalizeWorkstreams(value) {
  const input = object(value);
  const items = (Array.isArray(input.items) ? input.items : [])
    .filter((item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.title === "string")
    .slice(0, 1000)
    .map((item) => ({
      id: item.id.trim().slice(0, 300),
      title: item.title.trim().slice(0, 240),
      subtitle: typeof item.subtitle === "string" ? item.subtitle.slice(0, 400) : "Local workstream",
    }))
    .filter((item) => item.id && item.title);
  return {
    items: [...new Map(items.map((item) => [item.id, item])).values()],
    hiddenIds: strings(input.hiddenIds),
    projectRoots: stringMap(input.projectRoots),
  };
}

function normalizeTasks(value) {
  const tasks = Array.isArray(object(value).tasks) ? object(value).tasks : [];
  return tasks
    .filter((task) => task && typeof task === "object" && typeof task.id === "string")
    .slice(0, 5000)
    .map((task) => ({
      id: task.id.slice(0, 300),
      workstreamId: typeof task.workstreamId === "string" ? task.workstreamId.slice(0, 300) : "",
      title: typeof task.title === "string" ? task.title.slice(0, 300) : "Untitled task",
      completed: task.completed === true,
      sessionIds: strings(task.sessionIds),
    }))
    .filter((task) => task.id && task.workstreamId);
}

export function normalizeCoreState(candidate, { now = new Date().toISOString(), preserveRevision = true } = {}) {
  const fallback = createCoreState(now);
  const input = object(candidate);
  const overview = object(input.overview);
  const attention = object(input.attention);
  const archivedThreads = booleanMap(attention.archivedThreads);
  const memberships = object(input.memberships);
  const pinnedSessionKeys = booleanMap(overview.pinnedSessionKeys, 5000, 601);
  const notifications = object(input.notifications);
  const migration = input.migration && typeof input.migration === "object" ? {
    source: typeof input.migration.source === "string" ? input.migration.source.slice(0, 100) : "unknown",
    sourceHash: typeof input.migration.sourceHash === "string" ? input.migration.sourceHash.slice(0, 128) : "",
    completedAt: typeof input.migration.completedAt === "string" ? input.migration.completedAt : now,
  } : null;
  return {
    schemaVersion: CORE_SCHEMA_VERSION,
    revision: preserveRevision && Number.isInteger(input.revision) && input.revision >= 0 ? input.revision : 0,
    createdAt: typeof input.createdAt === "string" ? input.createdAt : fallback.createdAt,
    updatedAt: typeof input.updatedAt === "string" ? input.updatedAt : now,
    migration,
    workstreams: normalizeWorkstreams(input.workstreams),
    timeline: { tasks: normalizeTasks(input.timeline) },
    memberships: {
      primaryAssignments: stringMap(memberships.primaryAssignments),
      manual: arrayMap(memberships.manual),
    },
    attention: {
      unreadSince: numericMap(attention.unreadSince),
      completionCursors: numericMap(attention.completionCursors),
      hiddenThreads: booleanMap(attention.hiddenThreads),
      ...(Object.keys(archivedThreads).length ? { archivedThreads } : {}),
      autoRouteKnownThreadIds: strings(attention.autoRouteKnownThreadIds),
    },
    overview: {
      pinnedWorkstreamIds: strings(overview.pinnedWorkstreamIds),
      selectedThreads: arrayMap(overview.selectedThreads),
      dismissedThreads: arrayMap(overview.dismissedThreads),
      projectOrderIds: strings(overview.projectOrderIds),
      hiddenWorkstreamIds: strings(overview.hiddenWorkstreamIds),
      projectLanes: Object.fromEntries(Object.entries(object(overview.projectLanes))
        .filter(([key, lane]) => typeof key === "string" && projectLanes.has(lane))
        .slice(0, 5000)
        .map(([key, lane]) => [key.slice(0, 300), lane])),
      sessionOrderByWorkstream: arrayMap(overview.sessionOrderByWorkstream),
      ...(Object.keys(pinnedSessionKeys).length ? { pinnedSessionKeys } : {}),
      ...(strings(overview.shelfPinnedWorkstreamIds).length ? { shelfPinnedWorkstreamIds: strings(overview.shelfPinnedWorkstreamIds) } : {}),
      ...(strings(overview.cabinetWorkstreamIds).length ? { cabinetWorkstreamIds: strings(overview.cabinetWorkstreamIds) } : {}),
      ...(Object.values(object(overview.sessionSortByWorkstream)).includes("custom") ? {
        sessionSortByWorkstream: Object.fromEntries(Object.entries(object(overview.sessionSortByWorkstream))
          .filter(([key, value]) => key.length <= 300 && value === "custom").slice(0, 5000)),
      } : {}),
      projectRailHidden: overview.projectRailHidden === true,
      sessionRailHidden: overview.sessionRailHidden === true,
    },
    notifications: {
      mode: notificationModes.has(notifications.mode) ? notifications.mode : "balanced",
      volume: Math.max(0, Math.min(1, Number.isFinite(Number(notifications.volume)) ? Number(notifications.volume) : 1)),
      sentMessageSound: notifications.sentMessageSound !== false,
    },
    pendingSessionIntent: input.pendingSessionIntent && typeof input.pendingSessionIntent === "object" ? input.pendingSessionIntent : null,
  };
}

export function isCoreState(value) {
  return value && typeof value === "object" && value.schemaVersion === CORE_SCHEMA_VERSION;
}
