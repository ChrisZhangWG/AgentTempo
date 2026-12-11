// Manual removal is a durable per-Project choice, regardless of new activity.
export function isSessionAutoPromotionAllowed(
  workstreamId: string,
  threadId: string,
  dismissedThreads: Record<string, true>,
  hiddenThreads: Record<string, boolean>,
) {
  return !dismissedThreads[`${workstreamId}:${threadId}`] && !hiddenThreads[threadId];
}

export function hasActivityAfterBaseline(
  latestUserMessageAt: number,
  latestTaskStartedAt: number,
  latestTaskCompletedAt: number,
  baselineAt: number,
  nativeActivityAt = 0,
) {
  // Codex reports its activity timestamp in whole seconds.
  return Math.max(latestUserMessageAt, latestTaskStartedAt, latestTaskCompletedAt) >= baselineAt
    || (nativeActivityAt > 0 && nativeActivityAt >= Math.floor(baselineAt / 1000) * 1000);
}

export function hasFreshTurn(
  current: { latestUserMessageAt: number; latestTaskStartedAt: number; nativeActivityAt?: number },
  previous: { latestUserMessageAt: number; latestTaskStartedAt: number; nativeActivityAt?: number } | undefined,
  baselineAt: number,
) {
  return (current.latestUserMessageAt >= baselineAt && current.latestUserMessageAt > (previous?.latestUserMessageAt ?? 0))
    || (current.latestTaskStartedAt >= baselineAt && current.latestTaskStartedAt > (previous?.latestTaskStartedAt ?? 0))
    || ((current.nativeActivityAt ?? 0) > (previous?.nativeActivityAt ?? 0)
      && hasActivityAfterBaseline(0, 0, 0, baselineAt, current.nativeActivityAt));
}

export function appendActivatedProjects(
  order: string[],
  projectIds: string[],
  activatedIds: string[],
  lanes: Record<string, string>,
  hiddenIds: string[],
) {
  const completeOrder = [...new Set([...order, ...projectIds])];
  const enteringFocus = activatedIds.filter((id) => lanes[id] !== "focus" || hiddenIds.includes(id));
  const entering = new Set(enteringFocus);
  return [...completeOrder.filter((id) => !entering.has(id)), ...new Set(enteringFocus)];
}

export function hasNewTimestampedCompletion(
  latestCompletion: number,
  observedCompletion: number,
  previousState: string | undefined,
  newlyDiscovered: boolean,
) {
  // A stale/unknown record gaining its first timestamp is history being loaded,
  // not a newly finished turn. Real running/waiting turns can start at zero.
  const hasCompletionBaseline = observedCompletion > 0
    || previousState === "running" || previousState === "waiting" || newlyDiscovered;
  return hasCompletionBaseline && latestCompletion > observedCompletion;
}
