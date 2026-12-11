"use client";

import { useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from "react";

export function FolderMark() {
  return <svg viewBox="0 0 24 20" fill="none" aria-hidden="true"><path d="M2 6V4a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6Z"/><path d="M2 7h20"/></svg>;
}
export function ProjectsMark() {
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 12h16M10 7.5h4M10 16.5h4"/></svg>;
}
/** One continuous shelf. The attached session region opens over the workspace. */
export function StudioProjectShelf({ projects, pinnedIds, openId, onOpen, onPin, onRestore, onPointerDrag, renderSessions, dragging }: {
  projects: { id: string; title: string }[]; pinnedIds: string[]; openId: string | null; dragging: boolean;
  onOpen: (id: string | null) => void; onPin: (id: string) => void; onRestore: (id: string) => void;
  onPointerDrag: (event: PointerEvent<HTMLElement>, id: string, title: string) => void;
  renderSessions: (id: string) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const previousIds = useRef<string[]>([]);
  useEffect(() => {
    if (previousIds.current.length && projects.some((project) => !previousIds.current.includes(project.id))) row.current?.scrollTo({ left: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    previousIds.current = projects.map((project) => project.id);
  }, [projects]);
  const opened = projects.find((project) => project.id === openId);
  const togglePriority = (id: string) => {
    onPin(id);
    row.current?.scrollTo({ left: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };
  useLayoutEffect(() => {
    if (!opened || !root.current || !row.current) return;
    const shelf = root.current;
    const folders = row.current;
    const folder = shelf.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(opened.id)}"]`);
    if (!folder) return;
    const position = () => {
      const bounds = shelf.getBoundingClientRect();
      const tab = folder.getBoundingClientRect();
      shelf.style.setProperty("--folder-panel-left", `${Math.max(0, Math.min(tab.left - bounds.left, bounds.width - tab.width))}px`);
      shelf.style.setProperty("--folder-panel-width", `${tab.width}px`);
      shelf.style.setProperty("--folder-panel-top", `${tab.bottom - bounds.top - 1}px`);
    };
    position();
    folders.addEventListener("scroll", position, { passive: true });
    const observer = new ResizeObserver(position);
    observer.observe(shelf); observer.observe(folder);
    return () => { folders.removeEventListener("scroll", position); observer.disconnect(); };
  }, [opened, projects]);
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!event.shiftKey) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (element.scrollWidth <= element.clientWidth) return;
      event.preventDefault(); element.scrollLeft += delta;
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    if (!opened) return;
    const outside = (event: globalThis.PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) onOpen(null); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { onOpen(null); root.current?.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(opened.id)}"] .studio-folder-title`)?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [opened, onOpen]);
  return <div ref={root} className="studio-project-shelf" data-dragging={dragging} aria-label="Stored projects">
    <div ref={row} className="studio-folder-row" aria-label="Project folders" aria-description="Scroll horizontally · Shift + wheel">
      {projects.map((project, index) => {
        const pinned = pinnedIds.includes(project.id);
        const startsOrdinary = !pinned && index > 0 && pinnedIds.includes(projects[index - 1].id);
        return <div key={project.id} className="studio-folder" data-folder-id={project.id} data-pinned={pinned} data-open={project.id === openId} data-divider={startsOrdinary}>
          <button type="button" className="studio-folder-priority" aria-label={`${pinned ? "Unpin" : "Pin"} ${project.title}`} aria-pressed={pinned}
            data-at-hint={pinned ? "Pinned first · Double-click to unpin" : "Double-click to pin first"}
            onClick={(event) => { if (event.detail === 0) togglePriority(project.id); }}
            onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); togglePriority(project.id); }}><FolderMark /></button>
          <button type="button" className="studio-folder-title" data-at-hint-title={project.title} data-at-hint="Click to view sessions · Double-click to return · Shift+Enter" aria-keyshortcuts="Shift+Enter" aria-expanded={project.id === openId} aria-controls="studio-shelf-expanded"
            onPointerDown={(event) => onPointerDrag(event, project.id, project.title)}
            onClick={(event) => { if (event.detail < 2) onOpen(openId === project.id ? null : project.id); }}
            onDoubleClick={(event) => { event.preventDefault(); onRestore(project.id); }}
            onKeyDown={(event) => { if (event.key === "Enter" && event.shiftKey) { event.preventDefault(); event.stopPropagation(); onRestore(project.id); } }}>
            <span>{project.title}</span>
          </button>
        </div>;
      })}
      {!projects.length && <span className="studio-folder-empty">Drag a project here to put it aside</span>}
    </div>
    <div className="studio-shelf-drop-hint" aria-hidden="true"><FolderMark /><span>Release to put away</span></div>
    {opened && <section id="studio-shelf-expanded" className="studio-shelf-expanded" aria-label={`${opened.title} sessions`}>
      {renderSessions(opened.id)}
    </section>}
  </div>;
}
