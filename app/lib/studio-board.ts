export type BoardRect = { id: string; left: number; top: number; width: number; height: number };

/** Hit-test a stationary grid. The source keeps its space until the drop. */
export function projectDropTarget(cards: BoardRect[], sourceId: string, x: number, y: number) {
  if (!cards.length) return { index: 0, targetId: "", edge: "before" as const };
  // The clear space below every column always means append, even below a short column.
  if (cards.every((card) => y > card.top + card.height)) {
    const others = cards.filter((card) => card.id !== sourceId);
    const last = others.at(-1);
    return last ? { index: others.length, targetId: last.id, edge: "after" as const } : null;
  }
  const distance = (card: BoardRect) => {
    const dx = Math.max(card.left - x, 0, x - card.left - card.width);
    const dy = Math.max(card.top - y, 0, y - card.top - card.height);
    return dx * dx + dy * dy;
  };
  const target = cards.reduce((best, card) => distance(card) < distance(best) ? card : best);
  if (target.id === sourceId) return null;
  const isSingleColumn = cards.every((card) => Math.abs(card.left - cards[0].left) < 8);
  const after = y > target.top + target.height ? true : y < target.top ? false
    : isSingleColumn ? y >= target.top + target.height / 2 : x >= target.left + target.width / 2;
  const index = cards.filter((card) => card.id !== sourceId).findIndex((card) => card.id === target.id);
  return { index: index + (after ? 1 : 0), targetId: target.id, edge: after ? "after" as const : "before" as const };
}

/** Status and timestamps never change a user's chosen positions. */
export function previewSessions<T>(threads: T[], limit = 2) {
  return threads.slice(0, limit);
}

/** Render current data in durable order; newcomers append and missing rows disappear. */
export function sessionsInSavedOrder<T extends { id: string }>(threads: T[], order: string[]) {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const known = new Set(order);
  return [...order.flatMap((id) => { const thread = byId.get(id); return thread ? [thread] : []; }),
    ...threads.filter((thread) => !known.has(thread.id))];
}

/** Pins affect display order while preserving the saved manual order. */
export function pinnedSessionsFirst<T>(threads: T[], isPinned: (thread: T) => boolean) {
  return threads.toSorted((a, b) => Number(isPinned(b)) - Number(isPinned(a)));
}

export function sessionsByLatestMessage<T extends { latestMessageAt?: number; nativeActivityAt?: number; recencyAt?: number }>(threads: T[]) {
  const timestamp = (thread: T) => thread.latestMessageAt || thread.nativeActivityAt || (thread.recencyAt ?? 0) * 1000;
  return threads.toSorted((a, b) => timestamp(b) - timestamp(a));
}

/** Commit only the carried row. Hover never moves a destination out from under the pointer. */
export function reorderSessionIds(order: string[], sourceId: string, targetId: string, edge: "before" | "after") {
  if (sourceId === targetId || !order.includes(sourceId) || !order.includes(targetId)) return order;
  const next = order.filter((id) => id !== sourceId);
  next.splice(next.indexOf(targetId) + (edge === "after" ? 1 : 0), 0, sourceId);
  return next;
}

/** Restore just the moved item; keep unrelated insertions made in the meantime. */
export function restoreItemPosition(current: string[], before: string[], id: string) {
  const remaining = current.filter((value) => value !== id);
  const originalIndex = before.indexOf(id);
  if (originalIndex < 0) return current;
  const next = before.slice(originalIndex + 1).find((value) => remaining.includes(value));
  const previous = before.slice(0, originalIndex).reverse().find((value) => remaining.includes(value));
  const index = next ? remaining.indexOf(next) : previous ? remaining.indexOf(previous) + 1 : 0;
  remaining.splice(index, 0, id);
  return remaining;
}

/** Priority pins form a stable leading group; ordinary folders keep arrival order. */
export function shelfProjectsInOrder<T extends { id: string }>(projects: T[], order: string[], pinnedIds: string[]) {
  const ordered = sessionsInSavedOrder(projects, order);
  const pinned = new Set(pinnedIds);
  const byId = new Map(projects.map((project) => [project.id, project]));
  return [...pinnedIds.flatMap((id) => { const project = byId.get(id); return project ? [project] : []; }),
    ...ordered.filter((project) => !pinned.has(project.id))];
}

/** Continuous proximity drives the carried card's conversion into a folder. */
export function shelfMorphProgress(pointerY: number, shelfBottom: number) {
  return Math.max(0, Math.min(1, (shelfBottom + 150 - pointerY) / 150));
}
