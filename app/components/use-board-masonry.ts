"use client";

import { useLayoutEffect, type RefObject } from "react";

/**
 * Row-major masonry for the project board.
 *
 * Cards show every session, so heights vary a lot. Each slot spans as many
 * small grid rows as its card needs; normal (non-dense) auto-placement then
 * fills columns in reading order, so the saved card order is preserved.
 *
 * Motion
 * - Columns are sticky. When a card changes height (a chat hidden, a drop
 *   slot opening) only the cards below it in the same column move, with no
 *   extra animation; neighbours to the left and right stay still.
 * - Cards are re-placed in reading order, gliding (FLIP), only when the
 *   order or the number of columns changes, and never while a drag is
 *   in progress (`data-masonry-lock="on"`).
 *
 * Until this runs (or if it cannot), the grid falls back to ordinary rows.
 */
export function useBoardMasonry(root: RefObject<HTMLElement | null>, selector: string, deps: unknown[]) {
  useLayoutEffect(() => {
    const grid = root.current?.querySelector<HTMLElement>(selector);
    if (!grid || typeof ResizeObserver === "undefined") return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    // Columns are sticky: a card keeps its column until the ORDER or the
    // column count changes. A card growing or shrinking (hiding a chat,
    // a drop slot opening) only restacks its own column, with no animation,
    // so cards to the left and right never move.
    let columnsOf: Map<HTMLElement, number> | null = null;
    let columnCount = 0;
    let needsReflow = true;

    const slotsOf = () => Array.from(grid.querySelectorAll<HTMLElement>(":scope > .studio-project-slot"));

    const layout = () => {
      frame = 0;
      const style = getComputedStyle(grid);
      const unit = parseFloat(style.getPropertyValue("--masonry-unit")) || 4;
      const gap = parseFloat(style.getPropertyValue("--masonry-gap")) || 14;
      const minWidth = parseFloat(style.getPropertyValue("--masonry-min-width")) || 300;
      const nextColumnCount = Math.max(1, Math.floor((grid.clientWidth + gap) / (minWidth + gap)));
      const slots = slotsOf();
      const spanOf = (slot: HTMLElement) => {
        const card = slot.firstElementChild as HTMLElement | null;
        // A stacked card fanned out on hover floats; it keeps its resting footprint.
        const height = card?.dataset.restHeight ? parseFloat(card.dataset.restHeight) : card?.getBoundingClientRect().height ?? 0;
        return Math.max(1, Math.ceil((height + gap) / unit));
      };
      if (nextColumnCount !== columnCount || !columnsOf || slots.some((slot) => !columnsOf!.has(slot))) needsReflow = true;
      // While a drag is in progress the arrangement never reflows under the pointer.
      const locked = grid.dataset.masonryLock === "on" && columnsOf && slots.every((slot) => columnsOf!.has(slot));

      if (needsReflow && !locked) {
        needsReflow = false;
        columnCount = nextColumnCount;
        const gridRect = grid.getBoundingClientRect();
        const visualBefore = new Map(slots.map((slot) => [slot, slot.getBoundingClientRect()]));
        // Reading-order placement for the new order, then remember each card's column.
        for (const slot of slots) {
          slot.style.removeProperty("grid-column");
          slot.style.removeProperty("grid-row-start");
        }
        // Read the explicit track width after removing the old column assignments.
        // Otherwise a narrower viewport still reports the obsolete implicit columns.
        const trackWidth = parseFloat(getComputedStyle(grid).gridTemplateColumns) || 1;
        for (const slot of slots) {
          slot.style.gridRowEnd = `span ${spanOf(slot)}`;
        }
        const width = trackWidth + gap;
        columnsOf = new Map(slots.map((slot) => [slot, Math.round(slot.offsetLeft / width)]));
        grid.dataset.masonry = "on";
        // Only a real reorder glides; this branch runs for those (and first paint).
        if (!reduced) for (const slot of slots) {
          if (slot.querySelector('[data-pointer-dragging]')) continue;
          const before = visualBefore.get(slot)!;
          const dx = before.left - (gridRect.left + grid.clientLeft + slot.offsetLeft);
          const dy = before.top - (gridRect.top + grid.clientTop + slot.offsetTop);
          if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
          slot.getAnimations().forEach((animation) => animation.cancel());
          slot.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
            { duration: 260, easing: "cubic-bezier(.65,0,.35,1)" });
        }
      }

      // Restack each column in place: no column changes, no animation.
      const stacks = new Map<number, HTMLElement[]>();
      for (const slot of slots) {
        const column = columnsOf!.get(slot) ?? 0;
        stacks.set(column, [...(stacks.get(column) ?? []), slot]);
      }
      for (const [column, stack] of stacks) {
        stack.sort((a, b) => slots.indexOf(a) - slots.indexOf(b));
        let row = 1;
        for (const slot of stack) {
          const span = spanOf(slot);
          const col = `${column + 1}`, start = `${row}`, end = `span ${span}`;
          if (slot.style.gridColumnStart !== col) slot.style.gridColumn = col;
          if (slot.style.gridRowStart !== start) slot.style.gridRowStart = start;
          if (slot.style.gridRowEnd !== end) slot.style.gridRowEnd = end;
          row += span;
        }
      }
      grid.dataset.masonry = "on";
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(layout); };
    const resize = new ResizeObserver(schedule);
    const observeCards = () => {
      resize.disconnect();
      resize.observe(grid);
      grid.querySelectorAll<HTMLElement>(":scope > .studio-project-slot > .project-cluster").forEach((card) => resize.observe(card));
      schedule();
    };
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList")) { needsReflow = true; observeCards(); } else schedule();
    });
    mutations.observe(grid, { childList: true, attributes: true, attributeFilter: ["data-masonry-lock"] });
    observeCards();
    layout();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      delete grid.dataset.masonry;
      slotsOf().forEach((slot) => { slot.style.removeProperty("grid-row-end"); slot.style.removeProperty("grid-column"); slot.style.removeProperty("grid-row-start"); });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
