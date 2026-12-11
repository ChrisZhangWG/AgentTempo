"use client";

import { codexThreadUrl } from "../lib/codex-thread-url";
import type { PointerEvent } from "react";
import { sessionSignal } from "../lib/session-signal";
import { SessionStatusMark } from "./session-status-mark";

/** A stored session is a directory entry, with its full controls on the workspace. */
export function StudioShelfSession({ thread, unread, dragging, edge, onPointerDown, onReorder, onRead }: {
  thread: { id: string; name: string; state: string; hostId?: string }; unread: boolean; dragging: boolean;
  edge?: "before" | "after";
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onReorder: (direction: "before" | "after") => void;
  onRead: () => void;
}) {
  const signal = sessionSignal(thread.state, unread);
  const notable = ["needs-you", "running", "unread"].includes(signal.kind);
  return <article className={`studio-shelf-session${dragging ? " is-reordering" : ""}`} data-thread-id={thread.id}
    data-session-signal={signal.kind} data-reorder-edge={edge} aria-label={thread.name} tabIndex={0}
    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onPointerDown={onPointerDown}
    onKeyDown={(event) => {
      if (event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault(); event.stopPropagation(); onReorder(event.key === "ArrowUp" ? "before" : "after");
      } else if (event.key === "Enter" && event.target === event.currentTarget) {
        event.preventDefault(); event.currentTarget.querySelector<HTMLAnchorElement>("a")?.click();
      }
    }}>
    <span className="studio-session-grip shelf-session-mark" title={notable ? signal.label : "Drag to move session"}>
      {notable ? <SessionStatusMark state={thread.state} unread={unread} /> : <svg viewBox="0 0 16 18" fill="none" aria-hidden="true"><path d="M3 1.5h6l4 4v11H3zM9 1.5v4h4M5.5 9h5M5.5 12h4" /></svg>}
    </span>
    <a draggable={false} href={codexThreadUrl(thread)} aria-label={`Open ${thread.name} in Codex`}
      title={`${thread.name}${notable ? ` · ${signal.label}` : ""}`} onClick={onRead}>{thread.name}</a>
  </article>;
}
