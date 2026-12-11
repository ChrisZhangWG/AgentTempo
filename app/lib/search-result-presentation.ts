export type HighlightPart = { text: string; match: boolean };

export function queryWords(query: string) {
  return [...new Set(query.toLocaleLowerCase().match(/[a-z0-9][a-z0-9._-]{1,}|[\p{Script=Han}]{2,}/gu) ?? [])]
    .filter((word) => !["the", "and", "for", "this", "that", "新", "新的", "的新", "这个", "那个", "关于", "帮我", "找到"].includes(word)).slice(0, 20);
}

/** Literal matching, without turning a query or an archive excerpt into HTML or a regular expression. */
export function highlightParts(text: string, query: string): HighlightPart[] {
  const lower = text.toLocaleLowerCase();
  const ranges: [number, number][] = [];
  for (const word of queryWords(query)) {
    let start = 0, index: number;
    while ((index = lower.indexOf(word, start)) >= 0 && ranges.length < 200) {
      ranges.push([index, index + word.length]); start = index + word.length;
    }
  }
  ranges.sort((a,b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1],range[1]);
    else merged.push([...range]);
  }
  const result: HighlightPart[] = [];
  let cursor = 0;
  for (const [start,end] of merged) {
    if (start > cursor) result.push({ text: text.slice(cursor,start), match: false });
    result.push({ text: text.slice(start,end), match: true }); cursor = end;
  }
  if (cursor < text.length) result.push({ text: text.slice(cursor), match: false });
  return result;
}

export function readableSearchTitle(savedTitle: string, summary = "") {
  const saved = savedTitle.replace(/\s+/g," ").trim();
  const poorTitle = !saved || /^https?:\/\//i.test(saved) || /^#?\s*(?:Files mentioned|AGENTS\.md|My request|Response annotations|codex-clipboard)/i.test(saved)
    || /^(?:rollout-|[0-9a-f]{8}-[0-9a-f-]{20})/i.test(saved);
  if (!poorTitle) return saved;
  return summary.replace(/\s+/g," ").replace(/^(?:此|这(?:个|段|条)?)?(?:对话|会话)(?:中)?(?:主要)?(?:讨论了?|涉及了?|确认了?|记录了?|提到了?|是关于|关于)\s*/, "").trim() || "Matching conversation";
}

/** Keep the visible quote around a matching word, rather than at the start of a long excerpt. */
export function searchQuote(text: string, query: string, limit = 180) {
  const clean = text.replace(/\[([^\]]+)\]\(<?[^)]+>?\)/g,"$1").replace(/\*\*|`/g, "")
    .replace(/^…[^。!?]{0,100}>\)\s*/, "…").replace(/\\\s+/g," ").replace(/\s+/g," ").trim();
  if (clean.length <= limit) return clean;
  const lower = clean.toLocaleLowerCase();
  const positions = queryWords(query).map((word) => lower.indexOf(word)).filter((index) => index >= 0);
  const start = Math.max(0, (positions.length ? Math.min(...positions) : 0) - 45);
  return `${start ? "…" : ""}${clean.slice(start,start + limit)}${start + limit < clean.length ? "…" : ""}`;
}

/** A date printed in the matching passage, never inferred from file modification time. */
export function mentionedSearchDate(text: string) {
  const full = text.match(/\b(20\d{2})\s*(?:年|[-/])\s*(\d{1,2})\s*(?:月|[-/])\s*(\d{1,2})(?:日|\b)/);
  const partial = full ? null : text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (!full && !partial) return null;
  const year = full ? Number(full[1]) : 2000;
  const month = Number(full ? full[2] : partial![1]);
  const day = Number(full ? full[3] : partial![2]);
  const date = new Date(Date.UTC(year,month-1,day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month-1 || date.getUTCDate() !== day) return null;
  return date.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", ...(full ? { year: "numeric" } : {}) });
}

export function formatSearchPassage(text: string) {
  return text.replace(/\\\s*\\\s*/g,"\n\n").replace(/\\\s+/g,"\n");
}
