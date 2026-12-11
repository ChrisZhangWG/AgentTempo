"use client";

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent, type ReactNode } from "react";
import { highlightParts, readableSearchTitle, searchQuote, mentionedSearchDate, formatSearchPassage } from "../lib/search-result-presentation";

export type SearchResult = {
  id: string; title: string; summary?: string; reason?: string; facts?: string[]; evidence: string;
  passages?: {text: string; role: string}[]; matched?: string[]; updatedAt: number;
};
type Preview = { title: string; totalMessages: number; messages: { id: number; role: string; text: string; truncated: boolean; isMatch: boolean }[] };
function Highlight({ text, query }: { text: string; query: string }) {
  return <>{highlightParts(text, query).map((part,index) => part.match ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</>;
}

export function SessionSearchResults({ results, query, mode, projectsFor, onRead, onDragStart, onDragEnd, draggingId, onPointerDrag, onAdd, addingId }: {
  results: SearchResult[]; query: string; mode: "messages" | "ai" | "deep";
  projectsFor: (id: string) => string[]; onRead: (id: string) => void;
  onDragStart?: (event: DragEvent<HTMLElement>, id: string) => void; onDragEnd?: () => void; draggingId?: string | null;
  /** Pointer-driven drag onto a project card (preferred over native drag). */
  onPointerDrag?: (event: PointerEvent<HTMLElement>, id: string, title: string) => void;
  onAdd?: (result: SearchResult) => void; addingId?: string | null;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [previewError, setPreviewError] = useState("");
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const previousRailScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    const rail = root.current?.closest<HTMLElement>(".overview-session-rail-list");
    if (!rail) return;
    if (selectedId) {
      if (previousRailScroll.current === null) previousRailScroll.current = rail.scrollTop;
      const selected = root.current?.querySelector<HTMLElement>('.studio-search-result[data-open="true"]');
      if (selected) rail.scrollTop += selected.getBoundingClientRect().top - rail.getBoundingClientRect().top;
    } else if (previousRailScroll.current !== null) {
      rail.scrollTop = previousRailScroll.current; previousRailScroll.current = null;
    }
  }, [selectedId]);
  useLayoutEffect(() => {
    const list = root.current?.querySelector<HTMLElement>('.studio-search-result[data-open="true"] .studio-search-messages');
    const match = list?.querySelector<HTMLElement>('[data-match="true"]');
    if (list && match) list.scrollTop += match.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
  }, [selectedId, previews]);
  useEffect(() => () => request.current?.abort(), []);
  async function select(result: SearchResult) {
    request.current?.abort();
    setPreviewError(""); setLoadingId(null);
    if (selectedId === result.id) { setSelectedId(null); return; }
    setSelectedId(result.id);
    if (previews[result.id]) return;
    const controller = new AbortController(); request.current = controller;
    setLoadingId(result.id);
    try {
      const params = new URLSearchParams({ id: result.id, q: query, anchor: result.evidence.slice(0,360) });
      const response = await fetch(`http://127.0.0.1:4319/api/session-preview?${params}`, { signal: controller.signal });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "Could not load the original messages.");
      if (!controller.signal.aborted) setPreviews((current) => ({ ...current, [result.id]: payload }));
    } catch (error) {
      if (!controller.signal.aborted) setPreviewError(error instanceof Error ? error.message : "Preview unavailable");
    } finally { if (!controller.signal.aborted) setLoadingId(null); }
  }
  return <div ref={root} className="studio-search-results" aria-label="Search results">
    <p className="sr-only">{results.length} {results.length === 1 ? "conversation" : "conversations"} · Preview a match before opening</p>
    {results.map((result) => {
      const open = selectedId === result.id;
      const preview = previews[result.id];
      const projects = projectsFor(result.id);
      const title = result.summary ? readableSearchTitle("", result.summary) : readableSearchTitle(result.title);
      const mentionedDate = mentionedSearchDate(result.evidence);
      let details: ReactNode = null;
      if (open) details = <div id={`search-context-${result.id}`} className="studio-search-context">
        {mode !== "messages" && result.summary && <div className="studio-search-explanation"><span>AI interpretation</span><p>{result.reason || result.summary}</p></div>}
        <div className="studio-search-context-label">Original messages <span>{preview ? `${preview.messages.length} of ${preview.totalMessages}` : "Local preview"}</span></div>
        {loadingId === result.id && <p className="studio-search-loading" role="status">Loading nearby messages…</p>}
        {previewError && <p className="studio-search-error" role="alert">{previewError} Close and reopen to retry.</p>}
        {preview ? <div className="studio-search-messages">{preview.messages.map((message) => <div className="studio-search-message" data-role={message.role} data-match={message.isMatch} key={message.id}>
          <span>{message.role === "user" ? "You" : "Codex"}{message.isMatch ? " · Match" : ""}{message.truncated ? " · Excerpt" : ""}</span>
          <p><Highlight text={formatSearchPassage(message.text)} query={query}/></p>
        </div>)}</div> : <blockquote><Highlight text={result.evidence} query={query}/></blockquote>}
        <details className="studio-search-provenance"><summary>Source details</summary><p>Original title: {result.title || "Untitled"}</p>
          {result.facts?.length ? <ul>{result.facts.map((fact,index) => <li key={index}>{fact}</li>)}</ul> : null}
          {result.updatedAt > 0 && <p>Session file modified: {new Date(result.updatedAt * 1000).toLocaleDateString("en-GB", {day:"numeric",month:"short",year:"numeric"})}. This is not the date of the quoted message.</p>}
        </details>
        {onAdd && <button type="button" className="studio-search-add" disabled={Boolean(addingId)} onClick={() => onAdd(result)}>{addingId === result.id ? "Adding…" : "Add to project"}</button>}
        <a className="studio-search-open" draggable={false} href={`codex://threads/${encodeURIComponent(result.id)}`} onClick={() => onRead(result.id)}>Open in Codex <span aria-hidden="true">↗</span></a>
      </div>;
      return <article className={`studio-search-result${draggingId === result.id ? " is-dragging" : ""}`} key={result.id} data-open={open}
        draggable={!onPointerDrag && Boolean(onDragStart)} onDragStart={(event) => onDragStart?.(event,result.id)} onDragEnd={onDragEnd}
        onPointerDown={onPointerDrag ? (event) => onPointerDrag(event, result.id, title) : undefined}>
        <div className="studio-search-result-meta"><span>{projects.length ? projects.join(" · ") : "Unfiled conversation"}</span><span title={mentionedDate ? "Date printed in the matching passage" : undefined}>{mentionedDate || (mode === "messages" ? "Text match" : "AI suggestion")}</span></div>
        <button type="button" className="studio-search-result-title" aria-expanded={open} aria-controls={`search-context-${result.id}`} onClick={() => void select(result)}>
          <span><Highlight text={title} query={query}/></span><span aria-hidden="true">{open ? "−" : "+"}</span>
        </button>
        {!open && <><blockquote className="studio-search-quote"><Highlight text={searchQuote(result.evidence, query)} query={query}/></blockquote>
          <div className="studio-search-result-actions"><button className="studio-search-preview" type="button" aria-label={`Preview ${title}`} onClick={() => void select(result)}>Read context <span aria-hidden="true">↓</span></button>{onAdd
            ? <button type="button" className="studio-search-add" disabled={Boolean(addingId)} onClick={() => onAdd(result)}>{addingId === result.id ? "Adding…" : "Add to project"}</button>
            : <a className="studio-search-direct-open" draggable={false} href={`codex://threads/${encodeURIComponent(result.id)}`} onClick={() => onRead(result.id)}>Open ↗</a>}</div></>}
        {details}
      </article>;
    })}
  </div>;
}
