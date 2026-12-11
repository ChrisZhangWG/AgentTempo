function normalizeWheelState(thread, state) {
  if (state.attention.unreadSince[thread.id] || thread.state === "waiting") return "unread";
  if (thread.state === "running") return "running";
  return "ready";
}

function orderedMembershipIds(state, workstreamId) {
  const taskIds = state.timeline.tasks
    .filter((task) => task.workstreamId === workstreamId)
    .flatMap((task) => task.sessionIds);
  const manualIds = Object.entries(state.memberships.manual)
    .flatMap(([threadId, workstreamIds]) => workstreamIds.includes(workstreamId) ? [threadId] : []);
  const primaryIds = Object.entries(state.memberships.primaryAssignments)
    .flatMap(([threadId, assignedWorkstreamId]) => assignedWorkstreamId === workstreamId ? [threadId] : []);
  const order = state.overview.sessionOrderByWorkstream[workstreamId] ?? [];
  const available = new Set([...taskIds, ...manualIds, ...primaryIds]);
  const base = [...new Set([...order.filter((threadId) => available.has(threadId)), ...available])];
  const pins = state.overview.pinnedSessionKeys ?? {};
  return base.sort((a, b) => Number(Boolean(pins[`${workstreamId}:${b}`])) - Number(Boolean(pins[`${workstreamId}:${a}`])));
}

function hasThread(listByWorkstream, workstreamId, threadId) {
  return (listByWorkstream[workstreamId] ?? []).includes(threadId);
}

function activeForFocus(thread, state) {
  return Boolean(state.attention.unreadSince[thread.id]) || thread.state === "waiting" || thread.state === "running";
}

function isOnDeck(state, workstreamId) {
  const lane = state.overview.projectLanes[workstreamId];
  return lane === "on-deck" || lane === "onDeck";
}

/** Every Session with a durable AgentTempo Project membership. */
export function linkedThreadIds(state) {
  return [...new Set([
    ...Object.keys(state.memberships.primaryAssignments),
    ...Object.keys(state.memberships.manual),
    ...state.timeline.tasks.flatMap((task) => task.sessionIds),
  ])];
}

/** IDs that must be retained by the Codex adapter even beyond its normal page. */
export function focusThreadIds(state) {
  const hidden = new Set([...state.workstreams.hiddenIds, ...state.overview.hiddenWorkstreamIds]);
  const ids = [];
  for (const workstream of state.workstreams.items) {
    if (hidden.has(workstream.id) || isOnDeck(state, workstream.id)) continue;
    ids.push(...orderedMembershipIds(state, workstream.id));
  }
  return [...new Set(ids)];
}

export function focusView(state, snapshot = { threads: [] }, { maxProjects = 12, maxSessions = 12 } = {}) {
  const workstreams = new Map(state.workstreams.items.map((item) => [item.id, item]));
  const threads = new Map((snapshot?.threads ?? []).map((thread) => [thread.id, thread]));
  const hidden = new Set([...state.workstreams.hiddenIds, ...state.overview.hiddenWorkstreamIds]);
  const orderedWorkstreamIds = state.overview.projectOrderIds
    .filter((id) => !isOnDeck(state, id) && !hidden.has(id))
    .concat([...workstreams.keys()].filter((id) => !state.overview.projectOrderIds.includes(id)))
    .filter((id, index, ids) => ids.indexOf(id) === index && !isOnDeck(state, id) && !hidden.has(id));
  return orderedWorkstreamIds.flatMap((id) => {
    const project = workstreams.get(id);
    if (!project) return [];
    const sessions = orderedMembershipIds(state, id)
      .map((threadId) => ({ threadId, thread: threads.get(threadId) }))
      .filter(({ threadId, thread }) => Boolean(thread) && !state.attention.archivedThreads?.[threadId]
        && (hasThread(state.overview.selectedThreads, id, threadId)
          || (!hasThread(state.overview.dismissedThreads, id, threadId) && activeForFocus(thread, state))))
      .slice(0, maxSessions)
      .map(({ thread }) => ({
        id: thread.id,
        title: thread.name,
        state: normalizeWheelState(thread, state),
        threadID: thread.id,
      }));
    return sessions.length > 0 ? [{ id, name: project.title, shortName: project.title.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join("").toUpperCase() || "P", sessions }] : [];
  }).slice(0, maxProjects);
}
