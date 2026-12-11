export type SessionSignalKind = "needs-you" | "running" | "unread" | "ready" | "unknown";

/** Activity takes precedence over read state; an unread flag must never hide
 * an approval request or make an actively running session look completed. */
export function sessionSignal(state: string, unread: boolean): {
  kind: SessionSignalKind;
  label: string;
  tone: "orange" | "blue" | "green" | "muted";
} {
  if (state === "waiting") return { kind: "needs-you", label: "Needs you", tone: "orange" };
  if (state === "running") return { kind: "running", label: "Running", tone: "blue" };
  if (unread) return { kind: "unread", label: "Unread result", tone: "green" };
  if (state === "completed") return { kind: "ready", label: "Result ready", tone: "muted" };
  return { kind: "unknown", label: "Unknown", tone: "muted" };
}
