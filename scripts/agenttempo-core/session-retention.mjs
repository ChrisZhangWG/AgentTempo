import { linkedThreadIds } from "./views.mjs";

function threadIds(values) {
  return (Array.isArray(values) ? values : [])
    .filter((value) => typeof value === "string" && value.trim())
    .map((value) => value.trim());
}

/**
 * The durable Core membership set is authoritative. Request and alert IDs only
 * extend it, so a parameterless background poll can never shrink the cache.
 */
export async function retainedThreadIdsForRefresh(coreStore, {
  requestedThreadIds = [],
  alertThreadIds = [],
} = {}) {
  const state = await coreStore.read();
  return [...new Set([
    ...linkedThreadIds(state),
    ...Object.keys(state.attention?.archivedThreads ?? {}),
    ...threadIds(requestedThreadIds),
    ...threadIds(alertThreadIds),
  ])].sort();
}
