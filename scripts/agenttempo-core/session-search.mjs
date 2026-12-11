import { basename } from "node:path";
import { searchIndexedMessages } from "./session-index.mjs";

const aliases = new Map([
  ["andriomeld", ["andromeld"]],
  ["退款", ["退费", "退票", "退还"]],
  ["退费", ["退款", "退票", "退还"]],
  ["携程", ["ctrip", "trip.com"]],
  ["ctrip", ["携程", "trip.com"]],
  ["支付", ["付款", "payment", "payments"]],
  ["订票", ["购票", "机票", "booking"]],
]);
const commonWords = new Set(["session", "sessions", "about", "using", "check", "find", "please", "with", "the", "and", "for", "that", "this", "问题", "关于", "一笔", "那个", "这个", "我没", "找到", "帮我", "通过", "提供", "检索", "内容"]);

export function searchTerms(query) {
  const terms = new Set();
  const approximateAmounts = [...query.matchAll(/(\d{3,})多/g)].map((match) => `${match[1]}多`);
  for (const word of query.toLocaleLowerCase().match(/[a-z][a-z0-9.-]{2,}|\d+(?:\.\d+)?|[\p{Script=Han}]{2,}/gu) ?? []) {
    if (/[\p{Script=Han}]/u.test(word) && word.length > 4) {
      for (let index = 0; index < word.length - 2; index += 1) terms.add(word.slice(index, index + 3));
    } else if (!commonWords.has(word)) terms.add(word);
  }
  for (const keyword of aliases.keys()) {
    if (query.toLocaleLowerCase().includes(keyword)) terms.add(keyword);
  }
  for (const amount of approximateAmounts) terms.add(amount);
  for (const term of terms) {
    if (/^\d+$/.test(term) && approximateAmounts.some((amount) => amount.startsWith(term))) terms.delete(term);
    if (/[\p{Script=Han}]/u.test(term) && [...aliases.keys()].some((keyword) => term.includes(keyword) && term !== keyword)) terms.delete(term);
  }
  return [...terms].filter((term) => !commonWords.has(term)).slice(0, 24);
}

function variants(term) {
  return [term, ...(aliases.get(term) ?? [])];
}

function matchingTerms(text, terms) {
  const lower = text.toLocaleLowerCase();
  return terms.filter((term) => {
    if (/^\d{3,}多$/.test(term)) {
      const floor = Number(term.slice(0, -1));
      const ceiling = floor + 10 ** Math.max(1, String(floor).length - 1);
      return [...lower.matchAll(/(?:¥|￥|rmb\s*)?\b(\d{3,}(?:\.\d{1,2})?)\b/gi)]
        .some((match) => Number(match[1]) >= floor && Number(match[1]) < ceiling);
    }
    return variants(term).some((variant) => lower.includes(variant));
  });
}

function excerpt(text, terms) {
  const clean = text.replace(/\s+/g, " ").trim();
  const lower = clean.toLocaleLowerCase();
  const positions = terms.flatMap((term) => /^\d{3,}多$/.test(term)
    ? [...lower.matchAll(/(?:¥|￥)?\d{3,}(?:\.\d{1,2})?/g)].map((match) => match.index)
    : variants(term).map((variant) => lower.indexOf(variant))).filter((index) => index >= 0);
  let best = { score: -1, start: 0 };
  for (const position of positions.length ? positions : [0]) {
    const start = Math.max(0, position - 55);
    const score = matchingTerms(clean.slice(start, start + 230), terms).length;
    if (score > best.score) best = { score, start };
  }
  const { start } = best;
  return { text: `${start ? "…" : ""}${clean.slice(start, start + 230)}${start + 230 < clean.length ? "…" : ""}`, score: best.score };
}

export async function searchSessionContent(root, query, options = {}) {
  const terms = searchTerms(query);
  if (!terms.length) return { query, results: [], scanned: 0, revision: 0 };
  const indexed = await searchIndexedMessages(root, [...new Set(terms.flatMap(variants))], options);
  if (options.signal?.aborted) throw new Error("Search cancelled");
  const results = new Map();
  for (const row of indexed.rows) {
    const hits = matchingTerms(row.body, terms);
    if (!hits.length || !row.id) continue;
    const preview = excerpt(row.body, hits);
    const score = preview.score + (row.role === "user" ? 0.25 : 0);
    const item = results.get(row.id) ?? { id: row.id, path: row.path, title: row.title || basename(row.path), snippet: "", passages: [], termPassages: new Map(), matched: new Set(), bestScore: -1, updatedAt: 0 };
    hits.forEach((term) => item.matched.add(term));
    item.updatedAt = Math.max(item.updatedAt, Math.floor(row.mtime / 1000));
    if (score > item.bestScore) { item.bestScore = score; item.snippet = preview.text; item.path = row.path; }
    if (!item.passages.some((passage) => passage.text === preview.text)) {
      item.passages.push({ text: preview.text, role: row.role, score });
      item.passages.sort((a, b) => b.score - a.score);
      item.passages.length = Math.min(item.passages.length, 6);
    }
    // Overlapping Chinese trigrams must not crowd out a distinctive acronym
    // elsewhere in a long conversation. Preserve evidence for every term.
    for (const term of hits) {
      const passage = matchingTerms(preview.text, [term]).length ? preview : excerpt(row.body, [term]);
      const termScore = matchingTerms(passage.text, terms).length + (row.role === "user" ? 0.25 : 0);
      if (!item.termPassages.has(term) || termScore > item.termPassages.get(term).score) item.termPassages.set(term, { text: passage.text, role: row.role, score: termScore });
    }
    results.set(row.id, item);
  }
  return { query, results: [...results.values()].map((item) => ({
    id: item.id, path: item.path, title: item.title, snippet: item.snippet,
    passages: representativePassages(item, terms),
    matched: [...item.matched], score: item.matched.size * 10 + item.bestScore * 3, updatedAt: item.updatedAt,
  })).sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt).slice(0, 30),
    scanned: indexed.indexedFiles, revision: indexed.revision, indexBytesRead: indexed.bytesRead };
}

function representativePassages(item, terms) {
  const pool = [...new Map([...item.passages, ...item.termPassages.values()].map((passage) => [passage.text, passage])).values()];
  const remaining = new Set(terms);
  const selected = [];
  while (pool.length && selected.length < 3) {
    pool.sort((a, b) => matchingTerms(b.text, [...remaining]).length - matchingTerms(a.text, [...remaining]).length || b.score - a.score);
    const passage = pool.shift();
    matchingTerms(passage.text, terms).forEach((term) => remaining.delete(term));
    selected.push({ text: passage.text, role: passage.role });
  }
  return selected;
}
