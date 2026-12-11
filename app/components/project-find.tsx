"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { findProjects } from "../lib/project-find";

export type FindableProject = { id: string; title: string; stored: boolean };
/** Hidden until ⌘F. Confirmation locates a project in place rather than opening or moving it. */
export function ProjectFind({ projects, enabled, onOpen, onLocate }: {
  projects: FindableProject[]; enabled: boolean; onOpen: () => void; onLocate: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  const matches = findProjects(projects, query);
  const active = Math.min(activeIndex,Math.max(0,matches.length-1));
  const openSearch = useEffectEvent(() => {
    if (!enabled) return;
    if (dialog.current?.open) { input.current?.focus(); input.current?.select(); return; }
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onOpen(); setQuery(""); setActiveIndex(0); setOpen(true);
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!enabled || !(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openSearch();
    };
    const onOpenRequest = () => openSearch();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("agenttempo-find-project", onOpenRequest);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("agenttempo-find-project", onOpenRequest);
    };
  }, [enabled]);
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal(); input.current?.focus();
    return () => element.close();
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const list = dialog.current?.querySelector<HTMLElement>(".studio-project-find-results");
    const row = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !row) return;
    const bounds=list.getBoundingClientRect(), rect=row.getBoundingClientRect();
    if (rect.top<bounds.top) list.scrollTop-=bounds.top-rect.top;
    else if (rect.bottom>bounds.bottom) list.scrollTop+=rect.bottom-bounds.bottom;
  }, [open,active,query]);
  const cancel = () => {
    dialog.current?.close(); setOpen(false);
    if (previousFocus.current?.isConnected) previousFocus.current.focus({preventScroll:true});
  };
  const choose = (project: FindableProject | undefined) => {
    if (!project) return;
    dialog.current?.close(); setOpen(false); onLocate(project.id);
  };
  return createPortal(<dialog ref={dialog} className="studio-project-find" aria-labelledby="studio-project-find-title"
    onCancel={(event) => { event.preventDefault(); cancel(); }}
    onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); cancel(); } }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const rect=event.currentTarget.getBoundingClientRect();
      if(event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) cancel();
    }}>
    <header><h2 id="studio-project-find-title">Find project</h2><button type="button" onClick={cancel} aria-label="Close project search">Esc</button></header>
    <input ref={input} type="search" role="combobox" aria-label="Find a project" autoComplete="off" spellCheck={false} placeholder="Project name…"
      value={query} aria-expanded={matches.length>0} aria-controls="studio-project-find-results"
      aria-activedescendant={matches[active] ? `project-find-${matches[active].id}` : undefined}
      onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
      onCompositionStart={() => { composing.current=true; }} onCompositionEnd={() => { composing.current=false; }}
      onKeyDown={(event) => {
        if(event.nativeEvent.isComposing || composing.current) return;
        if(event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault(); setActiveIndex((index) => matches.length ? (Math.min(index,matches.length-1)+(event.key==="ArrowDown"?1:-1)+matches.length)%matches.length : 0);
        } else if(event.key === "Enter") { event.preventDefault(); choose(matches[active]); }
      }} />
    <div id="studio-project-find-results" className="studio-project-find-results" role="listbox" aria-label="Matching projects">
      {matches.map((project,index) => <div key={project.id} id={`project-find-${project.id}`} role="option" aria-selected={index===active}
        className="studio-project-find-option" title={project.title} onPointerMove={() => setActiveIndex(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(project)}>
        <span>{project.title}</span><small>{project.stored ? "On Deck" : "Workspace"}</small>
      </div>)}
    </div>
    {query.trim() && matches.length===0 ? <p className="studio-project-find-empty" role="status">No matching project. Try another name.</p>
      : !query.trim() ? <p className="studio-project-find-empty">Type a project name, then press Enter to locate it.</p> : null}
    <footer><span>↑↓ Select</span><span>↵ Locate</span><span>Esc Cancel</span></footer>
  </dialog>,document.body);
}
