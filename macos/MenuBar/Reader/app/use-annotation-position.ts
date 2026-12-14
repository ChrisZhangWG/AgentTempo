"use client";

import { useLayoutEffect, useRef } from "react";
import { fitAnnotationPopover } from "./annotation-position";

export function useAnnotationPosition(anchor: { left: number; top: number } | null) {
  const ref = useRef<HTMLFormElement>(null);
  const left = anchor?.left;
  const top = anchor?.top;

  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel || left === undefined || top === undefined) return;
    const viewport = window.visualViewport;
    const handle = panel.querySelector<HTMLElement>(".annotation-context-label");
    let preferred = { left, top };
    let drag: { pointerId: number; x: number; y: number; left: number; top: number } | null = null;
    const place = () => {
      const position = fitAnnotationPopover(preferred, {
        width: panel.offsetWidth,
        height: panel.offsetHeight,
      }, {
        left: viewport?.offsetLeft ?? 0,
        top: viewport?.offsetTop ?? 0,
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
      });
      panel.style.maxWidth = `${position.maxWidth}px`;
      panel.style.maxHeight = `${position.maxHeight}px`;
      panel.style.left = `${position.left}px`;
      panel.style.top = `${position.top}px`;
    };
    const startDrag = (event: PointerEvent) => {
      if (event.button !== 0 || !handle) return;
      const bounds = panel.getBoundingClientRect();
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: bounds.left + bounds.width / 2, top: bounds.top };
      handle.setPointerCapture(event.pointerId);
      handle.classList.add("is-dragging");
      event.preventDefault();
    };
    const moveDrag = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      preferred = { left: drag.left + event.clientX - drag.x, top: drag.top + event.clientY - drag.y };
      place();
    };
    const endDrag = (event: PointerEvent) => {
      if (event.pointerId !== drag?.pointerId) return;
      drag = null;
      handle?.classList.remove("is-dragging");
    };
    handle?.addEventListener("pointerdown", startDrag);
    handle?.addEventListener("pointermove", moveDrag);
    handle?.addEventListener("pointerup", endDrag);
    handle?.addEventListener("pointercancel", endDrag);
    handle?.addEventListener("lostpointercapture", endDrag);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      handle?.removeEventListener("pointerdown", startDrag);
      handle?.removeEventListener("pointermove", moveDrag);
      handle?.removeEventListener("pointerup", endDrag);
      handle?.removeEventListener("pointercancel", endDrag);
      handle?.removeEventListener("lostpointercapture", endDrag);
    };
  }, [left, top]);

  return ref;
}
