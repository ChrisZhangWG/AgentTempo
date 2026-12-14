/**
 * Session drag — "pick up a card" motion.
 *
 * Lift:     the row itself lifts (clone), scales up a touch, casts a shadow and
 *           tilts. The tilt follows horizontal velocity and eases back to a
 *           small resting angle, like holding a sheet of paper.
 * Slot:     where the session will land is always visible as a hatched slot of
 *           the same height. Rows around it slide to make room.
 * Drop:     the lifted card flies into the slot and straightens; then the real
 *           row takes its place. Cancel (Esc, or release outside any list)
 *           flies it back to where it came from.
 *
 * The engine only touches presentation. Callers commit data in `onDrop`.
 * Positions are computed from layout (offsetTop), not from animated
 * rectangles, and a small dead-zone around each boundary prevents the slot
 * from flickering while neighbours are still sliding.
 */

export type SessionDropTarget = {
  projectId: string;
  /** The session that will follow the dropped one, if any. */
  beforeId: string | null;
  /** The session that will precede it, if any. */
  afterId: string | null;
};

type Options = {
  event: PointerEvent;
  /** Element that represents the session (cloned for the lifted card). */
  row: HTMLElement;
  threadId: string;
  /** "move": the row leaves its list (board/sheet/shelf rows).
   *  "copy": the row stays put, dimmed (Sessions rail, search results). */
  mode: "move" | "copy";
  /** Project the row currently sits in (move mode). */
  sourceProjectId: string | null;
  pinned: boolean;
  /** Called once the pointer has travelled far enough to count as a drag. */
  onStart: () => void;
  /** Commit. May return a promise; the landed card waits for it. */
  onDrop: (target: SessionDropTarget) => void | Promise<void>;
  /** Always called last, after drop, cancel or a plain click. */
  onEnd: () => void;
};

const EASE_OUT = "cubic-bezier(.23,1,.32,1)";
const EASE_IN_OUT = "cubic-bezier(.65,0,.35,1)";
const LIST_SELECTOR = ".studio-card-preview, .studio-sheet-list, .studio-shelf-sessions";
const REST_TILT = -1.6;
const DEAD_ZONE = 6;

function listProjectId(list: HTMLElement) {
  return list.closest<HTMLElement>("[data-overview-workstream-id]")?.dataset.overviewWorkstreamId ?? null;
}

function rowsOf(list: HTMLElement, threadId: string) {
  return Array.from(list.querySelectorAll<HTMLElement>(":scope > article[data-thread-id]"))
    .filter((row) => row.dataset.threadId !== threadId && row.dataset.dragSource !== "true");
}

export function beginSessionDrag(options: Options) {
  const { event, row, threadId, mode, sourceProjectId } = options;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const start = { x: event.clientX, y: event.clientY };
  const scope = row.closest("dialog") as HTMLElement | null;
  const host = scope ?? document.getElementById("studio-app") ?? document.body;
  const sourceList = row.closest<HTMLElement>(LIST_SELECTOR);
  let state: "pending" | "dragging" | "landing" | "done" = "pending";
  let point = { ...start };
  let grab = { x: 0, y: 0 };
  let size = { width: 0, height: 0 };
  let ghost: HTMLDivElement | null = null;
  let slot: HTMLDivElement | null = null;
  let slotList: HTMLElement | null = null;
  let slotIndex = -1;
  let origin: { list: HTMLElement; index: number } | null = null;
  const hiddenRows = new Set<HTMLElement>();
  let tilt = REST_TILT, velocity = 0, lastMove = { x: start.x, t: performance.now() };
  let frame = 0;
  let peeked: HTMLElement | null = null;
  const peek = (card: HTMLElement | null) => {
    if (card === peeked) return;
    peeked?.dispatchEvent(new CustomEvent("studio:peek", { detail: false, bubbles: true }));
    peeked = card;
    card?.dispatchEvent(new CustomEvent("studio:peek", { detail: true, bubbles: true }));
  };

  const lockBoard = (on: boolean) => {
    const grid = document.getElementById("overview-focus-projects");
    if (!grid) return;
    if (on) grid.dataset.masonryLock = "on"; else delete grid.dataset.masonryLock;
  };

  const placeGhost = () => {
    if (!ghost) return;
    ghost.style.transform = `translate3d(${point.x - grab.x}px, ${point.y - grab.y}px, 0) rotate(${tilt.toFixed(2)}deg)`;
  };

  const tick = () => {
    frame = 0;
    if (state !== "dragging") return;
    // Velocity decays when the pointer rests, so the card settles to its resting lean.
    velocity *= 0.86;
    const target = reduced ? 0 : REST_TILT + Math.max(-5, Math.min(5, velocity * 3.2));
    tilt += (target - tilt) * 0.2;
    placeGhost();
    if (Math.abs(target - tilt) > 0.02 || Math.abs(velocity) > 0.01) frame = requestAnimationFrame(tick);
  };
  const wake = () => { if (!frame) frame = requestAnimationFrame(tick); };

  /** Animate rows of `lists` from where they were to where they are now. */
  const withFlip = (lists: HTMLElement[], mutate: () => void) => {
    const rows = lists.flatMap((list) => Array.from(list.querySelectorAll<HTMLElement>(":scope > article[data-thread-id], :scope > .studio-drop-slot")));
    const before = new Map(rows.map((item) => [item, item.getBoundingClientRect().top]));
    mutate();
    if (reduced) return;
    for (const item of rows) {
      if (!item.isConnected) continue;
      const previous = before.get(item)!;
      item.getAnimations().forEach((animation) => { if (animation.id === "slide") animation.cancel(); });
      const delta = previous - item.getBoundingClientRect().top;
      if (Math.abs(delta) < 0.5) continue;
      const animation = item.animate([{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }], { duration: 200, easing: EASE_IN_OUT });
      animation.id = "slide";
    }
  };

  const growSlot = (element: HTMLElement, from: number, to: number) => {
    if (reduced) return;
    element.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 200, easing: EASE_IN_OUT });
  };

  /** Rows that represent the dragged session in another list are folded away while the slot is there. */
  const hideDuplicates = (list: HTMLElement | null) => {
    hiddenRows.forEach((item) => { if (item !== row && item.closest(LIST_SELECTOR) !== list) { delete item.dataset.dragSource; hiddenRows.delete(item); } });
    list?.querySelectorAll<HTMLElement>(`:scope > article[data-thread-id="${CSS.escape(threadId)}"]`).forEach((item) => { item.dataset.dragSource = "true"; hiddenRows.add(item); });
  };

  const moveSlot = (list: HTMLElement | null, index: number) => {
    if (!slot) return;
    if (list === slotList && index === slotIndex) return;
    const previousList = slotList;
    if (list && list === previousList) {
      withFlip([list], () => {
        const rows = rowsOf(list, threadId);
        list.insertBefore(slot!, rows[index] ?? null);
      });
    } else {
      // Leaving a list: a collapsing gap keeps the old list from jumping.
      if (previousList && slot.isConnected && !reduced) {
        const gap = document.createElement("div");
        gap.className = "studio-drop-gap";
        gap.style.height = `${slot.offsetHeight}px`;
        previousList.insertBefore(gap, slot);
        gap.animate([{ height: `${slot.offsetHeight}px` }, { height: "0px" }], { duration: 200, easing: EASE_IN_OUT }).onfinish = () => gap.remove();
      }
      slot.remove();
      if (list) {
        hideDuplicates(list);
        const rows = rowsOf(list, threadId);
        list.insertBefore(slot, rows[index] ?? null);
        growSlot(slot, 0, size.height);
      } else hideDuplicates(null);
    }
    slotList = list;
    slotIndex = index;
  };

  const locate = () => {
    if (state !== "dragging") return;
    const element = document.elementFromPoint(point.x, point.y);
    let list: HTMLElement | null = null;
    if (element && (!scope || scope.contains(element))) {
      const card = element.closest<HTMLElement>(".overview-zone-grid .project-cluster[data-overview-workstream-id]");
      list = card?.querySelector<HTMLElement>(":scope .studio-card-preview") ?? element.closest<HTMLElement>(".studio-sheet-list, .studio-shelf-sessions");
    }
    // A sheet only accepts its own list; the board does not see through a modal.
    if (scope && list && !scope.contains(list)) list = null;
    // A stacked card fans out while a session is carried over it.
    peek(list?.closest<HTMLElement>('.project-cluster[data-stacked="true"]') ?? null);
    if (!list) {
      // Outside every list: a moved row shows its slot back home, a copy shows none.
      if (mode === "move" && origin) moveSlot(origin.list, origin.index);
      else moveSlot(null, -1);
      return;
    }
    const rows = rowsOf(list, threadId);
    const rect = list.getBoundingClientRect();
    const y = point.y - rect.top - list.clientTop + list.scrollTop;
    const slotHere = slot && slot.parentElement === list ? slot : null;
    const slotSpace = slotHere ? slotHere.offsetHeight + 1 : 0;
    const mids = rows.map((item) => {
      const shifted = slotHere && (slotHere.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) ? slotSpace : 0;
      return item.offsetTop - shifted + item.offsetHeight / 2;
    });
    let index = mids.filter((mid) => mid < y).length;
    // Dead-zone: keep the current slot unless the pointer is clearly past a boundary.
    if (list === slotList && index !== slotIndex && Math.abs(index - slotIndex) === 1) {
      const boundary = mids[Math.min(index, slotIndex)];
      if (boundary !== undefined && Math.abs(y - boundary) < DEAD_ZONE) index = slotIndex;
    }
    // Pinned sessions stay in their own group within their own project.
    const projectId = listProjectId(list);
    const pinnedCount = rows.filter((item) => item.dataset.sessionPinned === "true").length;
    const draggedPinned = options.pinned && projectId === sourceProjectId;
    index = draggedPinned ? Math.min(index, pinnedCount) : Math.max(index, pinnedCount);
    moveSlot(list, index);
  };

  const activate = () => {
    state = "dragging";
    const rect = row.getBoundingClientRect();
    grab = { x: start.x - rect.left, y: start.y - rect.top };
    size = { width: rect.width, height: rect.height };

    ghost = document.createElement("div");
    ghost.className = "studio-drag-ghost";
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    const copy = row.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.querySelectorAll("[popover]").forEach((node) => node.remove());
    copy.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
    copy.removeAttribute("tabindex");
    copy.classList.add("studio-drag-copy");
    ghost.appendChild(copy);
    host.appendChild(ghost);
    placeGhost();
    if (!reduced) {
      copy.animate([{ scale: "1" }, { scale: "1.03" }], { duration: 160, easing: EASE_OUT, fill: "forwards" });
    } else copy.style.scale = "1.03";

    slot = document.createElement("div");
    slot.className = "studio-drop-slot";
    slot.style.height = `${rect.height}px`;
    slot.setAttribute("aria-hidden", "true");

    if (mode === "move" && sourceList) {
      origin = { list: sourceList, index: rowsOf(sourceList, threadId).filter((item) => item.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).length };
      sourceList.insertBefore(slot, row);
      row.dataset.dragSource = "true";
      hiddenRows.add(row);
      slotList = sourceList;
      slotIndex = origin.index;
    } else {
      row.dataset.dragCopySource = "true";
    }
    lockBoard(true);
    document.body.classList.add("studio-session-pointer-drag");
    document.getElementById("studio-app")?.classList.add("studio-session-pointer-drag");
    options.onStart();
  };

  const cleanupListeners = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", release);
    document.removeEventListener("pointercancel", cancelFromEvent);
    document.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", cancelFromEvent);
    if (row.hasPointerCapture?.(event.pointerId)) row.releasePointerCapture(event.pointerId);
  };

  const teardown = () => {
    state = "done";
    peek(null);
    cancelAnimationFrame(frame);
    slot?.remove();
    hiddenRows.forEach((item) => delete item.dataset.dragSource);
    hiddenRows.clear();
    delete row.dataset.dragCopySource;
    ghost?.remove();
    lockBoard(false);
    document.body.classList.remove("studio-session-pointer-drag");
    document.getElementById("studio-app")?.classList.remove("studio-session-pointer-drag");
    options.onEnd();
  };

  /** Fly the lifted card onto `target` (a rect), straightening as it lands. */
  const fly = (target: DOMRect | null, fade: boolean) => new Promise<void>((resolve) => {
    if (!ghost || !target || reduced) { resolve(); return; }
    const from = ghost.style.transform;
    const to = `translate3d(${target.left}px, ${target.top}px, 0) rotate(0deg)`;
    const copy = ghost.firstElementChild as HTMLElement | null;
    copy?.getAnimations().forEach((animation) => animation.cancel());
    copy?.animate([{ scale: "1.03" }, { scale: "1" }], { duration: 200, easing: EASE_OUT, fill: "forwards" });
    ghost.classList.add("is-landing");
    const flight = ghost.animate([{ transform: from, opacity: 1 }, { transform: to, opacity: fade ? 0 : 1 }], { duration: 200, easing: EASE_OUT, fill: "forwards" });
    flight.onfinish = () => resolve();
    flight.oncancel = () => resolve();
  });

  const finishCancel = async () => {
    if (state !== "dragging") return;
    state = "landing";
    cleanupListeners();
    if (mode === "move" && origin) moveSlot(origin.list, origin.index);
    else moveSlot(null, -1);
    const home = mode === "move" ? slot?.getBoundingClientRect() ?? null : row.isConnected ? row.getBoundingClientRect() : null;
    await fly(home, mode === "copy");
    teardown();
  };

  const release = async (next: PointerEvent) => {
    if (next.pointerId !== event.pointerId) return;
    if (state === "pending") { cleanupListeners(); state = "done"; options.onEnd(); return; }
    if (state !== "dragging") return;
    point = { x: next.clientX, y: next.clientY };
    locate();
    if (!slotList || !slot) { void finishCancel(); return; }
    const projectId = listProjectId(slotList);
    const unchanged = mode === "move" && origin && slotList === origin.list && slotIndex === origin.index;
    state = "landing";
    cleanupListeners();
    const rows = rowsOf(slotList, threadId);
    const target: SessionDropTarget | null = projectId ? {
      projectId,
      beforeId: rows[slotIndex]?.dataset.threadId ?? null,
      afterId: rows[slotIndex - 1]?.dataset.threadId ?? null,
    } : null;
    await fly(slot.getBoundingClientRect(), false);
    if (target && !unchanged) {
      try { await options.onDrop(target); } catch { /* caller reports */ }
      // Let React paint the committed order before the stand-in disappears.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    teardown();
  };

  const move = (next: PointerEvent) => {
    if (next.pointerId !== event.pointerId || state === "done" || state === "landing") return;
    point = { x: next.clientX, y: next.clientY };
    if (state === "pending") {
      if (Math.hypot(point.x - start.x, point.y - start.y) < 6) return;
      activate();
    }
    next.preventDefault();
    const now = performance.now();
    const dt = Math.max(8, now - lastMove.t);
    velocity = velocity * 0.6 + ((point.x - lastMove.x) / dt) * 0.4;
    lastMove = { x: point.x, t: now };
    placeGhost();
    wake();
    locate();
  };

  const cancelFromEvent = () => { if (state === "pending") { cleanupListeners(); state = "done"; options.onEnd(); } else void finishCancel(); };
  const key = (next: KeyboardEvent) => {
    if (next.key !== "Escape" || state !== "dragging") return;
    next.preventDefault(); next.stopPropagation();
    void finishCancel();
  };

  row.setPointerCapture?.(event.pointerId);
  document.addEventListener("pointermove", move, { passive: false });
  document.addEventListener("pointerup", release);
  document.addEventListener("pointercancel", cancelFromEvent);
  document.addEventListener("keydown", key, true);
  window.addEventListener("blur", cancelFromEvent);

  return {
    /** Re-run hit-testing, e.g. after the board auto-scrolls under a still pointer. */
    relocate: locate,
    /** Abort from outside (another gesture started, a dialog opened…). */
    cancel: () => { if (state === "pending") { cleanupListeners(); state = "done"; options.onEnd(); } else void finishCancel(); },
  };
}
