"use client";

import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { projectDropTarget, shelfMorphProgress } from "../lib/studio-board";
import { projectCarryGeometry } from "../lib/project-carry";

type Destination = { kind: "shelf" } | { kind: "restore" } | { kind: "reorder"; index: number };
type Marker = { targetId: string; edge: "before" | "after" } | null;
type Callbacks = { onStart: (id: string) => void; onTarget: (target: Marker) => void; onDrop: (id: string, destination: Destination) => void; onFinish: () => void };

/** Pointer capture keeps one carried object alive while its original surface changes. */
export function useProjectPointerDrag(callbacks: Callbacks) {
  const gesture = useRef<{ cleanup: () => void } | null>(null);
  const landings = useRef(new Set<() => void>());
  const latest = useRef(callbacks);
  useEffect(() => { latest.current = callbacks; });
  const cancel = () => { gesture.current?.cleanup(); gesture.current = null; };
  useEffect(() => () => { gesture.current?.cleanup(); landings.current.forEach((stop)=>stop()); }, []);

  function begin(event: ReactPointerEvent<HTMLElement>, id: string, title: string, fromShelf: boolean) {
    if (event.button !== 0 || !event.isPrimary) return;
    cancel();
    landings.current.forEach((stop)=>stop());
    const handle = event.currentTarget;
    const source = handle.closest<HTMLElement>(fromShelf ? ".studio-folder" : ".project-cluster") ?? handle;
    const sourceRect = source.getBoundingClientRect();
    const origin = { x: event.clientX, y: event.clientY };
    let active = false, frame = 0, lastX = origin.x, lastY = origin.y;
    let ghost: HTMLDivElement | null = null;
    let destination: Destination | null = null;
    let markerKey = "";
    // Lean follows horizontal velocity and settles to a small resting angle.
    let tilt = 0, velocity = 0, lastMoveX = origin.x, lastMoveT = performance.now();
    let markerPoint = { x: origin.x, y: origin.y };
    const cardWidth = fromShelf ? 276 : sourceRect.width;
    const cardHeight = fromShelf ? 150 : Math.min(sourceRect.height,246);
    const folderWidth = Math.min(220,Math.max(112,title.length*7+48));
    let geometry = projectCarryGeometry(cardWidth,cardHeight,folderWidth,fromShelf?1:0,origin.x,origin.y);
    const shelf = document.querySelector<HTMLElement>(".studio-project-shelf");
    const board = document.querySelector<HTMLElement>(".overview-board");
    const tray = shelf?.closest<HTMLElement>(".studio-project-tray");
    const toggle = document.querySelector<HTMLElement>(".studio-project-toggle");
    const toggleTarget = toggle?.closest<HTMLElement>(".studio-project-drop-target");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const update = () => {
      frame = 0;
      if (!ghost || !shelf || !board) return;
      const shelfRect = shelf.getBoundingClientRect();
      const boardRect = board.getBoundingClientRect();
      // Measure the stationary wrapper so scaling cannot move the drop boundary.
      const toggleRect = toggleTarget?.getBoundingClientRect();
      const overToggle = !fromShelf && Boolean(toggleRect && lastX >= toggleRect.left - 10 && lastX <= toggleRect.right + 10
        && lastY >= toggleRect.top - 8 && lastY <= toggleRect.bottom + 8);
      if (toggleRect && toggle && !fromShelf && !reduced) {
        const distanceX = Math.max(toggleRect.left - 10 - lastX, lastX - toggleRect.right - 10, 0);
        const distanceY = Math.max(toggleRect.top - 8 - lastY, lastY - toggleRect.bottom - 8, 0);
        const proximity = Math.max(0, 1 - Math.hypot(distanceX, distanceY) / 160);
        const growth = proximity * proximity * (3 - 2 * proximity);
        toggle.style.setProperty("--project-toggle-scale", String(1 + 0.18 * growth));
      }
      toggle?.classList.toggle("studio-project-drop-over", overToggle);
      const trayIsOpen = Boolean(tray && !tray.hidden);
      const insideX = lastX >= boardRect.left && lastX <= boardRect.right;
      const insideShelf = trayIsOpen && lastX >= shelfRect.left - 10 && lastX <= shelfRect.right + 10
        && lastY >= shelfRect.top - 12 && lastY <= shelfRect.bottom + 14;
      const overShelf = overToggle || insideShelf;
      const overBoard = insideX && lastY >= boardRect.top && lastY <= boardRect.bottom && !insideShelf;
      destination = null;
      let marker: Marker = null;
      if (!fromShelf && overShelf) destination = { kind: "shelf" };
      else if (fromShelf && overBoard) destination = { kind: "restore" };
      else if (!fromShelf && overBoard) {
        // Layout positions, not animated ones: cards gliding into place must not change the answer.
        const grid = board.querySelector<HTMLElement>(".focus-zone-grid");
        const gridRect = grid?.getBoundingClientRect();
        const cards = Array.from(board.querySelectorAll<HTMLElement>(".focus-zone-grid > .studio-project-slot"))
          .map((card) => ({ id: card.dataset.overviewWorkstreamId!, left: (gridRect?.left ?? 0) + card.offsetLeft, top: (gridRect?.top ?? 0) + card.offsetTop, width: card.offsetWidth, height: (card.firstElementChild as HTMLElement | null)?.offsetHeight ?? card.offsetHeight }));
        const target = projectDropTarget(cards, id, lastX, lastY);
        // Over its own (moved) slot the current arrangement stands: index -1 means "as shown".
        destination = { kind: "reorder", index: target ? target.index : -1 };
        if (target) marker = target;
      }
      shelf.dataset.projectOver = String(!fromShelf && overShelf);
      board.dataset.folderOver = String(fromShelf && overBoard);
      const progress = fromShelf ? 1 - Math.max(0, Math.min(1, (lastY - shelfRect.bottom) / 180))
        : overToggle ? 1 : trayIsOpen && lastX >= shelfRect.left - 10 && lastX <= shelfRect.right + 10 ? shelfMorphProgress(lastY, shelfRect.bottom) : 0;
      const p = reduced ? (overShelf ? 1 : fromShelf ? 1 : 0) : progress;
      geometry = projectCarryGeometry(cardWidth,cardHeight,folderWidth,p,lastX,lastY);
      velocity *= 0.86;
      const lean = reduced ? 0 : (-1.4 + Math.max(-4, Math.min(4, velocity * 2.6))) * (1 - p);
      tilt += (lean - tilt) * 0.2;
      ghost.style.transform = `translate3d(${geometry.left}px,${geometry.top}px,0) rotate(${tilt.toFixed(2)}deg)`;
      ghost.style.setProperty("--carry-scale-x",String(geometry.scaleX));
      ghost.style.setProperty("--carry-scale-y",String(geometry.scaleY));
      ghost.style.setProperty("--folder-progress", String(p));
      ghost.dataset.valid = String(Boolean(destination));
      ghost.dataset.destination = destination?.kind ?? "none";
      shelf.style.setProperty("--shelf-proximity",String(fromShelf?0:progress*.85));
      const key = marker ? `${marker.targetId}:${marker.edge}` : "";
      // A new insertion point only counts once the pointer has really travelled.
      if (key !== markerKey && (!marker || Math.hypot(lastX - markerPoint.x, lastY - markerPoint.y) > 12)) {
        markerKey = key; markerPoint = { x: lastX, y: lastY }; latest.current.onTarget(marker);
      }
      if (Math.abs(lean - tilt) > 0.02 || Math.abs(velocity) > 0.01) frame = requestAnimationFrame(update);
    };
    const activate = () => {
      active = true;
      handle.setPointerCapture(event.pointerId);
      ghost = document.createElement("div"); ghost.className = "studio-project-carry";
      ghost.style.width=`${cardWidth}px`;ghost.style.height=`${cardHeight}px`;
      ghost.style.setProperty("--carry-folder-width",`${folderWidth}px`);
      const skin=document.createElement("div");skin.className="studio-carry-skin";
      const card = document.createElement("div"); card.className = "studio-carry-card";
      if (!fromShelf) { const clone = source.cloneNode(true) as HTMLElement; clone.removeAttribute("id"); clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id")); clone.style.width = `${sourceRect.width}px`; clone.style.height = `${sourceRect.height}px`; card.appendChild(clone); }
      else { const text = document.createElement("span"); text.textContent = title; card.appendChild(text); }
      const folder = document.createElement("div"); folder.className = "studio-carry-folder";
      // Static SVG only; project titles always use textContent.
      folder.innerHTML = '<svg viewBox="0 0 24 20" fill="none" aria-hidden="true"><path d="M2 6V4a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6Z"/><path d="M2 7h20"/></svg>';
      const label = document.createElement("span"); label.textContent = title; folder.appendChild(label);
      ghost.append(skin,card, folder); ghost.setAttribute("aria-hidden", "true"); (document.getElementById("studio-app") ?? document.body).appendChild(ghost);
      if (!reduced) skin.animate([{ scale: "1" }, { scale: "1.02" }], { duration: 160, easing: "cubic-bezier(.23,1,.32,1)", fill: "forwards" });
      source.dataset.pointerDragging = "true"; document.body.classList.add("studio-project-pointer-active");
      latest.current.onStart(id);
    };
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== event.pointerId) return;
      lastX = pointer.clientX; lastY = pointer.clientY;
      if (!active && Math.hypot(lastX - origin.x, lastY - origin.y) < 6) return;
      const now = performance.now();
      velocity = velocity * 0.6 + ((lastX - lastMoveX) / Math.max(8, now - lastMoveT)) * 0.4;
      lastMoveX = lastX; lastMoveT = now;
      pointer.preventDefault(); if (!active) activate();
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onScroll = () => { if (active && !frame) frame = requestAnimationFrame(update); };
    const suppressClick = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
    const cleanup = (removeGhost = true, keepSource = false) => {
      cancelAnimationFrame(frame); if(removeGhost)ghost?.remove(); if(!keepSource) delete source.dataset.pointerDragging;
      toggle?.classList.remove("studio-project-drop-over");
      toggle?.style.removeProperty("--project-toggle-scale");
      if (shelf) { delete shelf.dataset.projectOver; shelf.style.removeProperty("--shelf-proximity"); }
      if (board) delete board.dataset.folderOver;
      document.body.classList.remove("studio-project-pointer-active");
      document.removeEventListener("scroll", onScroll, true); document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", end); document.removeEventListener("pointercancel", abort); document.removeEventListener("keydown", escape); window.removeEventListener("blur", abort);
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      if (active) { document.addEventListener("click", suppressClick, { capture: true, once: true }); window.setTimeout(() => document.removeEventListener("click", suppressClick, true), 0); }
    };
    const abort = () => { cleanup(); gesture.current = null; if (active) latest.current.onFinish(); };
    const end = (pointer: PointerEvent) => {
      if (pointer.pointerId !== event.pointerId) return;
      if (active) { lastX = pointer.clientX; lastY = pointer.clientY; update(); }
      const committed = destination;
      const carried=ghost;
      cleanup(!committed, committed?.kind === "reorder"); gesture.current = null;
      if (active) {
        if (committed) latest.current.onDrop(id, committed);
        latest.current.onFinish();
        if(committed && carried) {
          // Data commits immediately; a short visual handoff explains where it landed.
          let landingFrame=0,animation:Animation|null=null,arrived:HTMLElement|null=null;
          const done=()=>{cancelAnimationFrame(landingFrame);animation?.cancel();carried.remove();delete source.dataset.pointerDragging;if(arrived)delete arrived.dataset.arriving;landings.current.delete(done);};
          landings.current.add(done);
          landingFrame=requestAnimationFrame(()=>{
            const selector=committed.kind==="shelf"?`[data-folder-id="${CSS.escape(id)}"]`:`.studio-project-slot[data-overview-workstream-id="${CSS.escape(id)}"] .project-cluster`;
            const target = committed.kind === "shelf" && tray?.hidden
              ? toggleTarget
              : document.querySelector<HTMLElement>(selector);
            if(!target || reduced){done();return;}
            const rect=target.getBoundingClientRect();
            if(rect.right<0 || rect.left>innerWidth || rect.bottom<0 || rect.top>innerHeight){done();return;}
            arrived=target;target.dataset.arriving="true";
            animation=carried.animate([
              {transform:carried.style.transform,opacity:1},
              {transform:`translate3d(${rect.left}px,${rect.top}px,0) rotate(0deg) scale(${committed.kind==="reorder"?1:rect.width/geometry.width},${committed.kind==="reorder"?1:rect.height/geometry.height})`,opacity:committed.kind==="reorder"?1:0},
            ],{duration:committed.kind==="reorder"?220:180,easing:"cubic-bezier(.23,1,.32,1)",fill:"forwards"});
            animation.onfinish=done;
          });
        }
      }
    };
    const escape = (key: KeyboardEvent) => { if (key.key === "Escape") { key.preventDefault(); abort(); } };
    gesture.current = { cleanup:()=>cleanup() };
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointermove", move, { passive: false }); document.addEventListener("pointerup", end); document.addEventListener("pointercancel", abort); document.addEventListener("keydown", escape); window.addEventListener("blur", abort);
  }
  return { begin, cancel };
}
