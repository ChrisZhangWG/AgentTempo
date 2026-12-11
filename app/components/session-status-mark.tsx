import { sessionSignal } from "../lib/session-signal";

/** Shape and text accompany colour, so state remains distinguishable without it. */
export function SessionStatusMark({ state, unread }: { state: string; unread: boolean }) {
  const { kind } = sessionSignal(state, unread);
  return <span className="session-status-mark" data-session-signal={kind} aria-hidden="true">
    <svg viewBox="0 0 20 20" focusable="false">
      {kind === "needs-you" ? <>
        <path className="signal-soft-fill" d="M10 2 19 17H1Z" />
        <path d="m10 2 9 15H1Z M10 7v4 M10 14h.01" />
      </> : kind === "running" ? <>
        <circle className="signal-track" cx="10" cy="10" r="7" />
        <path className="signal-orbit" d="M10 3a7 7 0 0 1 7 7" />
      </> : kind === "unread" ? <>
        <circle className="signal-solid-fill" cx="10" cy="10" r="8" />
        <path className="signal-inverse" d="m6 10 3 3 5-6" />
      </> : kind === "ready" ? <>
        <circle cx="10" cy="10" r="7" />
        <path d="m7 10 2 2 4-4" />
      </> : <>
        <circle cx="10" cy="10" r="7" strokeDasharray="2 3" />
        <path d="M7 10h6" />
      </>}
    </svg>
  </span>;
}
