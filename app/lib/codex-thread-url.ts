/** Remote deep links must identify the SSH host; local IDs keep their original URL. */
export function codexThreadUrl(thread: { id: string; hostId?: string | null }) {
  const url = `codex://threads/${encodeURIComponent(thread.id)}`;
  return thread.hostId ? `${url}?hostId=${encodeURIComponent(thread.hostId)}` : url;
}
