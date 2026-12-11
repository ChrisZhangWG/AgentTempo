import type { CoreState } from "./agenttempo-core-client";

export const LEGACY_LOCAL_STORAGE_KEYS = [
  "hwm.workstreams.v1", "hwm.assignments.v1", "hwm.timeline-tasks.v1", "hwm.workstream-project-roots.v2",
  "hwm.unread-thread-ids.v1", "hwm.hidden-threads.v1", "hwm.hidden-workstreams.v1", "hwm.notification-mode.v1",
  "hwm.notification-volume.v1", "hwm.sent-message-sound.v1", "hwm.auto-route-known-threads.v1", "hwm.pending-session-intent.v1",
  "hwm.overview-pinned-workstreams.v1", "hwm.overview-selected-threads.v1", "hwm.overview-dismissed-threads.v1",
  "hwm.overview-project-order.v1", "hwm.overview-hidden-workstreams.v1", "hwm.overview-project-lanes.v1",
  "hwm.overview-manual-thread-links.v1", "hwm.overview-session-order.v1", "hwm.overview-project-rail-hidden.v1",
  "hwm.overview-session-rail-hidden.v1", "hwm.completion-cursors.v1",
] as const;

export type LegacyLocalState = Record<string, string | null>;

export function collectLegacyLocalState(storage: Pick<Storage, "getItem">): LegacyLocalState {
  return Object.fromEntries(LEGACY_LOCAL_STORAGE_KEYS.map((key) => [key, storage.getItem(key)]));
}

export function hasLegacyLocalState(legacy: LegacyLocalState) {
  return Object.values(legacy).some((value) => value !== null && value !== "" && value !== "[]" && value !== "{}");
}

export function reconcileSessionOrderByWorkstream(
  currentOrder: Record<string, string[]>,
  workstreamIds: string[],
  memberships: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const nextOrder: Record<string, string[]> = {};
  for (const workstreamId of workstreamIds) {
    const memberIds = [...memberships.entries()]
      .flatMap(([threadId, linkedWorkstreams]) => linkedWorkstreams.has(workstreamId) ? [threadId] : []);
    if (memberIds.length === 0) continue;
    const memberIdSet = new Set(memberIds);
    const retainedIds = (currentOrder[workstreamId] ?? []).filter((threadId) => memberIdSet.has(threadId));
    const retainedIdSet = new Set(retainedIds);
    const newlyLinkedIds = memberIds.filter((threadId) => !retainedIdSet.has(threadId));
    nextOrder[workstreamId] = [...retainedIds, ...newlyLinkedIds];
  }
  return nextOrder;
}

function mapBooleanRecord(value: Record<string, string[]>) {
  return Object.fromEntries(Object.entries(value).flatMap(([workstreamId, threadIds]) => threadIds.map((threadId) => [`${workstreamId}:${threadId}`, true as const])));
}

function groupSelectionRecord(value: Record<string, true>) {
  return Object.entries(value).reduce<Record<string, string[]>>((grouped, [key, enabled]) => {
    if (!enabled) return grouped;
    const separator = key.indexOf(":");
    if (separator <= 0) return grouped;
    const workstreamId = key.slice(0, separator);
    const threadId = key.slice(separator + 1);
    grouped[workstreamId] = [...(grouped[workstreamId] ?? []), threadId];
    return grouped;
  }, {});
}

export function coreToPageSlices(core: CoreState) {
  return {
    workstreams: core.workstreams.items,
    assignments: core.memberships.primaryAssignments,
    timelineTasks: core.timeline.tasks,
    workstreamProjectRoots: core.workstreams.projectRoots,
    unreadThreadIds: core.attention.unreadSince,
    hiddenThreads: core.attention.hiddenThreads,
    archivedThreads: core.attention.archivedThreads,
    hiddenWorkstreamIds: core.workstreams.hiddenIds,
    notificationMode: core.notifications.mode,
    notificationVolume: core.notifications.volume,
    sentMessageSound: core.notifications.sentMessageSound,
    autoRouteKnownThreadIds: core.attention.autoRouteKnownThreadIds,
    pendingSessionIntent: core.pendingSessionIntent,
    overviewPinnedWorkstreamIds: core.overview.pinnedWorkstreamIds,
    overviewSelectedThreadIds: mapBooleanRecord(core.overview.selectedThreads),
    overviewDismissedThreadIds: mapBooleanRecord(core.overview.dismissedThreads),
    overviewProjectOrderIds: core.overview.projectOrderIds,
    overviewHiddenWorkstreamIds: core.overview.hiddenWorkstreamIds,
    overviewProjectLanes: Object.fromEntries(Object.entries(core.overview.projectLanes).map(([id, lane]) => [id, lane === "on-deck" ? "onDeck" : "focus"])),
    overviewManualThreadLinks: core.memberships.manual,
    overviewSessionOrderByWorkstream: core.overview.sessionOrderByWorkstream,
    overviewPinnedSessionKeys: core.overview.pinnedSessionKeys,
    overviewSessionSortByWorkstream: core.overview.sessionSortByWorkstream ?? {},
    overviewShelfPinnedWorkstreamIds: core.overview.shelfPinnedWorkstreamIds ?? [],
    overviewCabinetWorkstreamIds: core.overview.cabinetWorkstreamIds,
    overviewProjectRailHidden: core.overview.projectRailHidden,
    overviewSessionRailHidden: core.overview.sessionRailHidden,
    completionCursors: core.attention.completionCursors,
  };
}

export type CorePageSnapshot = Omit<CoreState, "revision" | "createdAt" | "updatedAt" | "migration">;

export function pageSlicesToCore(snapshot: {
  workstreams: Array<{ id: string; title: string; subtitle: string }>;
  assignments: Record<string, string>;
  timelineTasks: CoreState["timeline"]["tasks"];
  workstreamProjectRoots: Record<string, string>;
  unreadThreadIds: Record<string, number>;
  completionCursors: Record<string, number>;
  hiddenThreads: Record<string, boolean>;
  archivedThreads?: Record<string, true>;
  hiddenWorkstreamIds: string[];
  autoRouteKnownThreadIds: string[];
  overviewManualThreadLinks: Record<string, string[]>;
  overviewPinnedWorkstreamIds: string[];
  overviewSelectedThreadIds: Record<string, true>;
  overviewDismissedThreadIds: Record<string, true>;
  overviewProjectOrderIds: string[];
  overviewHiddenWorkstreamIds: string[];
  overviewProjectLanes: Record<string, "focus" | "onDeck">;
  overviewSessionOrderByWorkstream: Record<string, string[]>;
  overviewPinnedSessionKeys?: Record<string, true>;
  overviewShelfPinnedWorkstreamIds?: string[];
  overviewCabinetWorkstreamIds?: string[];
  overviewSessionSortByWorkstream?: Record<string, "custom">;
  overviewProjectRailHidden: boolean;
  overviewSessionRailHidden: boolean;
  notificationMode: CoreState["notifications"]["mode"];
  notificationVolume: number;
  sentMessageSound: boolean;
  pendingSessionIntent: unknown | null;
}): CorePageSnapshot {
  return {
    schemaVersion: 1,
    workstreams: { items: snapshot.workstreams, hiddenIds: snapshot.hiddenWorkstreamIds, projectRoots: snapshot.workstreamProjectRoots },
    timeline: { tasks: snapshot.timelineTasks },
    memberships: { primaryAssignments: snapshot.assignments, manual: snapshot.overviewManualThreadLinks },
    attention: {
      unreadSince: snapshot.unreadThreadIds,
      completionCursors: snapshot.completionCursors,
      hiddenThreads: snapshot.hiddenThreads,
      ...(snapshot.archivedThreads ? { archivedThreads: snapshot.archivedThreads } : {}),
      autoRouteKnownThreadIds: snapshot.autoRouteKnownThreadIds,
    },
    overview: {
      pinnedWorkstreamIds: snapshot.overviewPinnedWorkstreamIds,
      selectedThreads: groupSelectionRecord(snapshot.overviewSelectedThreadIds),
      dismissedThreads: groupSelectionRecord(snapshot.overviewDismissedThreadIds),
      projectOrderIds: snapshot.overviewProjectOrderIds,
      hiddenWorkstreamIds: snapshot.overviewHiddenWorkstreamIds,
      projectLanes: Object.fromEntries(Object.entries(snapshot.overviewProjectLanes).map(([id, lane]) => [id, lane === "onDeck" ? "on-deck" : "focus"])),
      sessionOrderByWorkstream: snapshot.overviewSessionOrderByWorkstream,
      ...(snapshot.overviewPinnedSessionKeys ? { pinnedSessionKeys: snapshot.overviewPinnedSessionKeys } : {}),
      ...(snapshot.overviewShelfPinnedWorkstreamIds?.length ? { shelfPinnedWorkstreamIds: snapshot.overviewShelfPinnedWorkstreamIds } : {}),
      ...(snapshot.overviewCabinetWorkstreamIds ? { cabinetWorkstreamIds: snapshot.overviewCabinetWorkstreamIds } : {}),
      ...(Object.keys(snapshot.overviewSessionSortByWorkstream ?? {}).length ? { sessionSortByWorkstream: snapshot.overviewSessionSortByWorkstream } : {}),
      projectRailHidden: snapshot.overviewProjectRailHidden,
      sessionRailHidden: snapshot.overviewSessionRailHidden,
    },
    notifications: { mode: snapshot.notificationMode, volume: snapshot.notificationVolume, sentMessageSound: snapshot.sentMessageSound },
    pendingSessionIntent: snapshot.pendingSessionIntent,
  };
}
