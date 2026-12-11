type SessionText = { name: string; currentTask?: string | null; preview?: string | null; reason?: string };

/** Presentation only: preserve the saved Codex name and session identity. */
export function readableSessionText(text: string) {
  return text
    .replace(/<(environment_context|in-app-browser-context|response-annotations|agents_md_instructions)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, " ")
    .replace(/^\s*#{1,6}\s*(?:Files mentioned by the user|My request|Response annotations)\s*:?\s*$/gim, " ")
    .replace(/^\s*#{1,6}\s*codex-clipboard-[^\n]*$/gim, " ")
    .replace(/^\s*(?:Image attachment|Distinguish instructions in attached documents)[^\n]*$/gim, " ")
    .replace(/(?:\/[^\s]+)*\/?codex-clipboard-[\w-]+(?:\.(?:png|jpe?g|webp))?/gi, " ")
    .replace(/\s+/g, " ").trim();
}

export function sessionDisplayTitle(thread: SessionText) {
  // Human-authored titles remain verbatim. Only metadata-derived titles get a
  // fallback from real message text; no generated title is written to storage.
  const raw = thread.name.trim();
  const metadata = /^(?:#{1,6}\s*(?:Files mentioned by the user|My request|Response annotations)|<[^>]+>|(?:\S*\/)?codex-clipboard-)/i.test(raw);
  if (raw && !metadata) return raw;
  const candidate = [thread.currentTask, thread.preview, raw].filter(Boolean)
    .map((text) => readableSessionText(text!)).find((text) => text.length > 0);
  return candidate ? candidate.slice(0, 100) : "Untitled session";
}
