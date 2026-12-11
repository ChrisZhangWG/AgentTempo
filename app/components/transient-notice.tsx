"use client";

import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

/** Brief notices fade unless they offer a recovery action. */
export function TransientNotice({ identity, className, children, onDismiss, persistent = false, duration = 3000 }: {
  identity: unknown; className: string; children: ReactNode; onDismiss?: () => void; persistent?: boolean;
  /** Total visible time. Notices that offer Undo should stay longer. */
  duration?: number;
}) {
  const root = useRef<HTMLDivElement>(null);
  const dismiss = useEffectEvent(() => onDismiss?.());
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    element.hidden = false;
    if (persistent) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Fixed-length entrance and exit; the hold in between is linear time.
    // (An effect-level ease-out would warp the whole timeline and start the
    // fade within a few hundred milliseconds.)
    const enterAt = Math.min(.25, 220 / duration), exitAt = Math.max(enterAt, 1 - 260 / duration);
    const easeOut = "cubic-bezier(.23,1,.32,1)";
    const animation = element.animate([
      { opacity: 0, translate: reduced ? "0 0" : "0 8px", scale: reduced ? "1" : ".98", offset: 0, easing: easeOut },
      { opacity: 1, translate: "0 0", scale: "1", offset: enterAt, easing: "linear" },
      { opacity: 1, translate: "0 0", scale: "1", offset: exitAt, easing: easeOut },
      { opacity: 0, translate: reduced ? "0 0" : "0 4px", scale: "1", offset: 1 },
    ], { duration, fill: "forwards" });
    let hovered = element.matches(":hover");
    let focused = element.contains(document.activeElement);
    const sync = () => {
      if (hovered || focused) { animation.pause(); animation.currentTime = 300; }
      else animation.play();
    };
    const enter = () => { hovered = true; sync(); };
    const leave = () => { hovered = false; sync(); };
    const focus = () => { focused = true; sync(); };
    const blur = (event: FocusEvent) => { focused = event.relatedTarget instanceof Node && element.contains(event.relatedTarget); sync(); };
    animation.onfinish = () => { element.hidden = true; dismiss(); };
    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("focusin", focus);
    element.addEventListener("focusout", blur);
    sync();
    return () => {
      animation.onfinish = null;
      animation.cancel();
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("focusin", focus);
      element.removeEventListener("focusout", blur);
    };
  }, [identity, persistent, duration]);
  return <div ref={root} className={`${className} transient-notice`} role="status" aria-live="polite" aria-atomic="true">{children}</div>;
}
