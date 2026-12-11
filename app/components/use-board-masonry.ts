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
 * - Whenever a relayout moves a card, it glides from where it was (FLIP),
 *   continuing from its current on-screen position if it was already moving.
 * - While a session is being dragged (`data-masonry-lock="on"`), every card
 *   keeps its column and only restacks vertically. A card growing to make
 *   room therefore never reshuffles the whole board under the pointer.
 *
 * Until this runs (or if it cannot), the grid falls back to ordinary rows.
 */
export function useBoardMasonry(root: RefObject<HTMLElement | null>, selector: string, deps: unknown[]) {
  useLayoutEffect(() => {
    const grid = root.current?.querySelector<HTMLElement>(selector);
    if (!grid || typeof ResizeObserver === "undefined") return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let lockedColumns: Map<HTMLElement, number> | null = null;

    const slotsOf = () => Array.from(grid.querySelectorAll<HTMLElement>(":scope > .studio-project-slot"));
    const layoutPosition = (slot: HTMLElement) => ({ left: slot.offsetLeft, top: slot.offsetTop });

    const layout = () => {
      frame = 0;
      const style = getComputedStyle(grid);
      const unit = parseFloat(style.getPropertyValue("--masonry-unit")) || 4;
      const gap = parseFloat(style.getPropertyValue("--masonry-gap")) || 14;
      const locked = grid.dataset.masonryLock === "on";
      const slots = slotsOf();
      const gridRect = grid.getBoundingClientRect();
      const visualBefore = new Map(slots.map((slot) => [slot, slot.getBoundingClientRect()]));
      const spanOf = (slot: HTMLElement) => {
        const card = slot.firstElementChild as HTMLElement | null;
        return Math.max(1, Math.ceil(((card?.getBoundingClientRect().height ?? 0) + gap) / unit));
      };

      if (locked) {
        if (!lockedColumns) {
          const columns = style.gridTemplateColumns.split(" ").map(parseFloat);
          const width = (columns[0] || 1) + gap;
          lockedColumns = new Map(slots.map((slot) => [slot, Math.round(slot.offsetLeft / width)]));
        }
        const stacks = new Map<number, HTMLElement[]>();
        for (const slot of slots) {
          const column = lockedColumns.get(slot) ?? 0;
          stacks.set(column, [...(stacks.get(column) ?? []), slot]);
        }
        for (const [column, stack] of stacks) {
          stack.sort((a, b) => a.offsetTop - b.offsetTop);
          let row = 1;
          for (const slot of stack) {
            const span = spanOf(slot);
            slot.style.gridColumn = `${column + 1}`;
            slot.style.gridRowStart = `${row}`;
            slot.style.gridRowEnd = `span ${span}`;
            row += span;
          }
        }
      } else {
        if (lockedColumns) {
          for (const slot of slots) { slot.style.removeProperty("grid-column"); slot.style.removeProperty("grid-row-start"); }
          lockedColumns = null;
        }
        for (const slot of slots) {
          const span = `span ${spanOf(slot)}`;
          if (slot.style.gridRowEnd !== span) slot.style.gridRowEnd = span;
        }
      }
      grid.dataset.masonry = "on";

      if (reduced) return;
      for (const slot of slots) {
        // Skip the card being carried; the pointer owns its motion.
        if (slot.querySelector('[data-pointer-dragging="true"]')) continue;
        const before = visualBefore.get(slot)!;
        const next = layoutPosition(slot);
        const dx = before.left - (gridRect.left + grid.clientLeft + next.left);
        const dy = before.top - (gridRect.top + grid.clientTop + next.top);
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        slot.getAnimations().forEach((animation) => animation.cancel());
        // While locked, heights change every frame; follow them directly instead of easing.
        if (locked && Math.abs(dx) < 0.5) continue;
        slot.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
          { duration: 260, easing: "cubic-bezier(.65,0,.35,1)" });
      }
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
      if (records.some((record) => record.type === "childList")) observeCards(); else schedule();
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
