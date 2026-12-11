"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type SheetAnchor = { left: number; top: number; width: number; height: number };

/** A top-layer sheet: opening it cannot reflow or clip the underlying board. */
export function StudioSheet({ title, subtitle, anchor, compact = false, closeLabel = "Close project panel", onClose, children }: {
  title: string; subtitle?: string; anchor: SheetAnchor; compact?: boolean; closeLabel?: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [position, setPosition] = useState({ left: anchor.left, top: anchor.top });
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const trigger = document.activeElement as HTMLElement | null;
    const positionSheet = () => {
      const width = Math.min(520, window.innerWidth - 24);
      const height = Math.min(compact ? 365 : 650, window.innerHeight - 32);
      setPosition({
        left: Math.max(12, Math.min(anchor.left, window.innerWidth - width - 12)),
        top: Math.max(16, Math.min(anchor.top, window.innerHeight - height - 16)),
      });
    };
    positionSheet();
    dialog.showModal();
    window.addEventListener("resize", positionSheet);
    return () => {
      window.removeEventListener("resize", positionSheet);
      dialog.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [anchor.left, anchor.top, compact]);
  return createPortal(
    <dialog ref={ref} className={`studio-sheet project-cluster${compact ? " studio-sheet-compact" : ""}`} style={position}
      aria-labelledby="studio-sheet-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      }}>
      <div className="studio-sheet-heading">
        <div><h2 id="studio-sheet-title">{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
        <button type="button" className="studio-sheet-close" onClick={onClose} aria-label={closeLabel}>×</button>
      </div>
      {children}
    </dialog>, document.body,
  );
}
