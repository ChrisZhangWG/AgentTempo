"use client";

import { codexThreadUrl } from "./lib/codex-thread-url";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { SessionStatusMark } from "./components/session-status-mark";
import { sessionSignal } from "./lib/session-signal";
import { sessionDisplayTitle, readableSessionText } from "./lib/session-display";
import { ProjectsMark, StudioProjectShelf } from "./components/studio-project-shelf";
import { StudioShelfSession } from "./components/studio-shelf-session";
import { SessionSearchResults } from "./components/session-search-results";
import { ProjectFind } from "./components/project-find";
import { InteractionHints } from "./components/interaction-hints";
import { TransientNotice } from "./components/transient-notice";
import { useProjectPointerDrag } from "./components/use-project-pointer-drag";
import { useBoardMasonry } from "./components/use-board-masonry";
import { beginSessionDrag, type SessionDropTarget } from "./components/session-drag";
import { StudioSheet, type SheetAnchor } from "./components/studio-sheet";
import { pinnedSessionsFirst, sessionsByLatestMessage, sessionsInSavedOrder, reorderSessionIds, restoreItemPosition, shelfProjectsInOrder } from "./lib/studio-board";
import { AgentTempoCoreClient, CoreStateWriter, SessionCreationNeedsNewRequest, hasSameCoreContent, sameJSON, type CoreState } from "./lib/agenttempo-core-client";
import { reconcileCodexProjects } from "./lib/codex-project-sync";
import { sessionPromotionProject } from "./lib/session-project-routing";
import { installCodexNavigation, openCodexUrl } from "./lib/codex-navigation";
import { appendActivatedProjects, hasActivityAfterBaseline, hasFreshTurn, isSessionAutoPromotionAllowed } from "./lib/session-auto-promotion";
import { collectLegacyLocalState, coreToPageSlices, hasLegacyLocalState, pageSlicesToCore, reconcileSessionOrderByWorkstream } from "./lib/legacy-local-state";

type Status = "focus" | "attention" | "running";
type LiveState = "running" | "waiting" | "completed" | "stale";
function sessionPreview(thread: { currentTask?: string | null; reason: string }) {
  return readableSessionText(thread.currentTask ?? (thread.reason === "Thread is stored but not loaded in this App Server"
    ? "Open in Codex to view the latest message" : thread.reason));
}

type NotificationMode = "quiet" | "balanced" | "immediate";
type OverviewLane = "focus" | "onDeck";

type Workstream = {
  id: string;
  title: string;
  subtitle: string;
  status: Status;
  badge: string;
};

type TimelineTask = {
  id: string;
  workstreamId: string;
  title: string;
  completed: boolean;
  sessionIds: string[];
};

type LiveCodexThread = {
  hostId?: string;
  remoteOffline?: boolean;
  projectId?: string;
  id: string;
  name: string;
  cwd?: string | null;
  state: LiveState;
  reason: string;
  waitingKind?: "approval" | "userInput";
  recencyAt?: number;
  nativeActivityAt?: number;
  pendingCatalogSession?: boolean;
  currentTask?: string | null;
  latestUserMessageAt?: number;
  latestMessageAt?: number;
  latestTaskStartedAt?: number;
  latestTaskCompletedAt?: number;
  evidence?: string[];
};

// Resolve metadata titles before discarding adapter-only fields such as the
// full first-message preview, rollout path and raw runtime status.
function boardThread(thread: LiveCodexThread): LiveCodexThread {
  const { id, hostId, remoteOffline, projectId, cwd, state, reason, waitingKind, recencyAt,
    nativeActivityAt, currentTask, latestUserMessageAt, latestMessageAt, latestTaskStartedAt,
    latestTaskCompletedAt, pendingCatalogSession, evidence } = thread;
  return { id, name: sessionDisplayTitle(thread), hostId, remoteOffline, projectId, cwd,
    state, reason, waitingKind, recencyAt, nativeActivityAt, currentTask, latestUserMessageAt,
    latestMessageAt, latestTaskStartedAt, latestTaskCompletedAt, pendingCatalogSession, evidence };
}

type ContentSearchResult = {
  id: string;
  title: string;
  snippet: string;
  passages: { text: string; role: "user" | "assistant" }[];
  matched: string[];
  updatedAt: number;
};

type AISearchResult = { id: string; summary: string; sessionTitle: string; updatedAt: number; facts: string[]; reason: string; evidence: string };

type CodexProject = {
  id?: string | null;
  name: string;
  root: string;
  roots?: string[];
};

type AutoPromotionSignal = {
  state: LiveState;
  nativeActivityAt: number;
  latestUserMessageAt: number;
  latestTaskStartedAt: number;
  latestTaskCompletedAt: number;
};

type WorkstreamProjectRoots = Record<string, string>;

const initialWorkstreams: Workstream[] = [];

const stateCopy: Record<LiveState, string> = {
  running: "Running",
  waiting: "Needs you",
  completed: "Result ready",
  stale: "Unknown",
};

const stateTone: Record<LiveState, string> = {
  running: "blue",
  waiting: "orange",
  completed: "green",
  stale: "muted",
};

const notificationModeCopy: Record<NotificationMode, string> = {
  quiet: "Quiet",
  balanced: "Balanced",
  immediate: "Immediate",
};

const AUTO_ROUTE_KNOWN_THREADS_KEY = "hwm.auto-route-known-threads.v1";
const PENDING_SESSION_INTENT_KEY = "hwm.pending-session-intent.v1";
const OVERVIEW_PINNED_WORKSTREAMS_KEY = "hwm.overview-pinned-workstreams.v1";
const OVERVIEW_SELECTED_THREADS_KEY = "hwm.overview-selected-threads.v1";
const OVERVIEW_DISMISSED_THREADS_KEY = "hwm.overview-dismissed-threads.v1";
const OVERVIEW_PROJECT_ORDER_KEY = "hwm.overview-project-order.v1";
const OVERVIEW_HIDDEN_WORKSTREAMS_KEY = "hwm.overview-hidden-workstreams.v1";
const OVERVIEW_PROJECT_LANES_KEY = "hwm.overview-project-lanes.v1";
const OVERVIEW_MANUAL_THREAD_LINKS_KEY = "hwm.overview-manual-thread-links.v1";
const OVERVIEW_SESSION_ORDER_KEY = "hwm.overview-session-order.v1";
const OVERVIEW_PROJECT_RAIL_HIDDEN_KEY = "hwm.overview-project-rail-hidden.v1";
const OVERVIEW_SESSION_RAIL_HIDDEN_KEY = "hwm.overview-session-rail-hidden.v1";
const COMPLETION_CURSORS_KEY = "hwm.completion-cursors.v1";
const COMPLETION_CURSOR_CLEANUP_KEY = "hwm.completion-cursor-cleanup.v1";
const DEFAULT_DOCUMENT_TITLE = "AgentTempo — Workstreams and Agent Status";
const BOARD_HIDDEN_AT_KEY = "agenttempo.board-hidden-at.v1";
const STACKED_PROJECTS_KEY = "agenttempo.stacked-projects.v1";

function belongsToProjectRoot(thread: LiveCodexThread, projectRoot: string | null) {
  if (!projectRoot) return false;
  const cwd = normalizedProjectRoot(thread.cwd);
  const root = normalizedProjectRoot(projectRoot);
  return Boolean(cwd && root && (cwd === root || cwd.startsWith(`${root}/`)));
}

function normalizedProjectRoot(cwd: string | null | undefined) {
  const root = cwd?.trim().replace(/\/+$/, "");
  return root || null;
}

function projectNameFromRoot(root: string) {
  return root.split("/").filter(Boolean).at(-1) ?? root;
}

function overviewThreadSelectionKey(workstreamId: string, threadId: string) {
  return `${workstreamId}:${threadId}`;
}

function unreadFaviconHref() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect x="4" y="4" width="56" height="56" rx="15" fill="#111827"/><path d="M17 45 29.2 18.8c1.1-2.4 4.5-2.4 5.6 0L47 45" stroke="#F8FAFC" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path d="M23.5 36.5h17" stroke="#63D6FF" stroke-width="5" stroke-linecap="round"/><circle cx="52" cy="12" r="7" fill="#FF5A52" stroke="#F8FAFC" stroke-width="3"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function NewSessionIcon() {
  return <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5h8.5a4 4 0 0 1 4 4v2.25a4 4 0 0 1-4 4H9l-4 3v-13Z" /><path d="M18.5 3v6M15.5 6h6" /></svg>;
}

function ChooseSessionsIcon() {
  return <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5h10M7 12h10M7 18.5h10" /><circle cx="4" cy="5.5" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="4" cy="18.5" r="1" /></svg>;
}

function OpenInCodexIcon() {
  return <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5h10v10M19 5 8 16" /><path d="M16 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1h5" /></svg>;
}

function HideFromBoardIcon() {
  return <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12s3-5.5 8.5-5.5c1.3 0 2.5.3 3.5.8M20.5 12s-1 1.9-3 3.4M9.6 17.1c.7.25 1.5.4 2.4.4 5.5 0 8.5-5.5 8.5-5.5" /><path d="M4 20 20 4" /></svg>;
}

/** Two-letter monogram for a project tile: "Orbit Store" → "OS", "atlas-api" → "AA". */
function projectInitials(title: string) {
  const words = title.trim().split(/[\s_\-./]+/).filter(Boolean);
  // CJK titles read better as a single character.
  if (/^\p{Script=Han}|^\p{Script=Hiragana}|^\p{Script=Katakana}|^\p{Script=Hangul}/u.test(words[0] ?? "")) return words[0][0];
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2);
  return letters.toLocaleUpperCase();
}

/** Compact, glanceable age of the latest activity: "now", "4m", "3h", "2d". */
function relativeAge(thread: { latestMessageAt?: number; nativeActivityAt?: number; recencyAt?: number }, now: number) {
  const at = thread.latestMessageAt || thread.nativeActivityAt || (thread.recencyAt ?? 0) * 1000;
  if (!at) return "";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d` : new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function StackIcon({ stacked }: { stacked: boolean }) {
  return stacked
    ? <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="5" rx="1.5" /><rect x="4" y="10.5" width="16" height="5" rx="1.5" /><rect x="4" y="17" width="16" height="3.5" rx="1.5" /></svg>
    : <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="11" width="16" height="7" rx="2" /><path d="M6.5 8h11M9 5h6" /></svg>;
}

function ShowOnBoardIcon() {
  return <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12s3-5.5 8.5-5.5 8.5 5.5 8.5 5.5-3 5.5-8.5 5.5S3.5 12 3.5 12Z" /><circle cx="12" cy="12" r="2.5" /></svg>;
}

function EditIcon() {
  return <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 16.5-.75 3.25 3.25-.75L18 8.5 15.5 6 5 16.5Z" /><path d="m13.75 7.75 2.5 2.5" /></svg>;
}

function DeleteIcon() {
  return <svg className="task-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 8.5v10h10v-10M5.5 6h13M9 6V4h6v2M10 11v4.5M14 11v4.5" /></svg>;
}

function LocateIcon() {
  return <svg className="overview-locate-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /></svg>;
}

function SidebarToggleIcon({ side, collapsed = false }: { side: "left" | "right"; collapsed?: boolean }) {
  const pointsLeft = side === "left" ? !collapsed : collapsed;
  return <svg className="overview-sidebar-toggle-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={pointsLeft ? "m14.5 6-6 6 6 6" : "m9.5 6 6 6-6 6"} /></svg>;
}

function ReadStateButton({ name, unread, onChange }: { name: string; unread: boolean; onChange: (unread: boolean) => void }) {
  return (
    <button
      className={`session-read-toggle ${unread ? "is-unread" : "is-read"}`}
      type="button"
      draggable={false}
      onPointerDown={(event) => event.stopPropagation()}
      onDragStart={(event) => event.preventDefault()}
      onClick={(event) => { event.stopPropagation(); onChange(!unread); }}
      aria-label={`Mark ${name} as ${unread ? "read" : "unread"}`}
      title={unread ? "Mark as read" : "Mark as unread"}
    >
      {unread ? <span aria-hidden="true">1</span> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7.5h15v10h-15zM5 8l7 5 7-5" /></svg>}
    </button>
  );
}

function OverviewReadStateControl({
  name,
  label,
  tone,
  unread,
  statusMark,
  onChange,
}: {
  name: string;
  label: string;
  tone: string;
  unread: boolean;
  statusMark?: React.ReactNode;
  onChange: (unread: boolean) => void;
}) {
  return (
    <button
      className={`session-state ${tone} overview-session-state-control ${unread ? "is-unread" : ""}`}
      type="button"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => { event.stopPropagation(); onChange(!unread); }}
      aria-label={`Mark ${name} as ${unread ? "read" : "unread"}`}
      title={unread ? "Mark as read" : "Mark as unread"}
    >
      <span className="overview-state-label">{statusMark}{label}</span>
      {!unread && (
        <span className="overview-state-hover-label" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M4.5 7.5h15v10h-15zM5 8l7 5 7-5" /></svg>
          <span>Unread</span>
        </span>
      )}
    </button>
  );
}

export default function Home() {
  const [workstreams, setWorkstreams] = useState<Workstream[]>(initialWorkstreams);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [timelineTasks, setTimelineTasks] = useState<TimelineTask[]>([]);
  const [overviewManualThreadLinks, setOverviewManualThreadLinks] = useState<Record<string, string[]>>({});
  const [workstreamProjectRoots, setWorkstreamProjectRoots] = useState<WorkstreamProjectRoots>({});
  // Persisted as `attention.archivedThreads` for schema compatibility. The only
  // meaning is "not shown on the board": the session keeps its Project
  // membership and behaves normally in search, the Sessions rail and the sheet.
  const [archivedThreads, setArchivedThreads] = useState<Record<string, true>>({});
  // When each session was hidden, so the Hidden list can show newest first.
  // Kept in this browser only: the shared Core schema stays unchanged.
  const [boardHiddenAt, setBoardHiddenAt] = useState<Record<string, number>>(() => {
    if (typeof window === "undefined") return {};
    try { return JSON.parse(window.localStorage.getItem(BOARD_HIDDEN_AT_KEY) ?? "{}") as Record<string, number>; } catch { return {}; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(BOARD_HIDDEN_AT_KEY, JSON.stringify(boardHiddenAt)); } catch { /* storage unavailable */ }
  }, [boardHiddenAt]);
  // Cards the user chose to stack to save space. Remembered on this computer only.
  const [stackedProjects, setStackedProjects] = useState<Record<string, true>>(() => {
    if (typeof window === "undefined") return {};
    try { return JSON.parse(window.localStorage.getItem(STACKED_PROJECTS_KEY) ?? "{}") as Record<string, true>; } catch { return {}; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(STACKED_PROJECTS_KEY, JSON.stringify(stackedProjects)); } catch { /* storage unavailable */ }
  }, [stackedProjects]);
  function toggleProjectStacked(workstreamId: string) {
    setStackedProjects((items) => {
      const next = { ...items };
      if (next[workstreamId]) delete next[workstreamId]; else next[workstreamId] = true;
      return next;
    });
  }
  /**
   * A stacked card fans out on hover, floating over the cards below so the
   * board never shifts. Pure DOM state: no re-render, nothing persisted.
   */
  const peekTimers = useRef(new Map<HTMLElement, number>());
  function peekStackedCard(card: HTMLElement, open: boolean, immediate = false) {
    window.clearTimeout(peekTimers.current.get(card));
    const slot = card.closest<HTMLElement>(".studio-project-slot");
    const run = () => {
      if (open) {
        if (card.dataset.peek === "true") return;
        if (!card.dataset.peek) card.dataset.restHeight = String(card.getBoundingClientRect().height);
        card.dataset.peek = "true";
        if (slot) slot.dataset.peeking = "true";
        return;
      }
      if (card.dataset.peek !== "true") return;
      card.dataset.peek = "closing";
      peekTimers.current.set(card, window.setTimeout(() => {
        delete card.dataset.peek; delete card.dataset.restHeight;
        if (slot) delete slot.dataset.peeking;
      }, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 340));
    };
    if (immediate) run(); else peekTimers.current.set(card, window.setTimeout(run, open ? 80 : 180));
  }
  // The drag engine asks a stacked card to fan out while a session is carried over it.
  useEffect(() => {
    const onPeek = (event: Event) => {
      if (event.target instanceof HTMLElement) peekStackedCard(event.target, (event as CustomEvent<boolean>).detail, true);
    };
    document.addEventListener("studio:peek", onPeek);
    return () => document.removeEventListener("studio:peek", onPeek);
  });

  function setSessionBoardHidden(threadId: string, hidden: boolean, options: { notify?: boolean } = {}) {
    setBoardHiddenAt((items) => {
      if (hidden) return { ...items, [threadId]: Date.now() };
      if (!(threadId in items)) return items;
      const next = { ...items }; delete next[threadId]; return next;
    });
    setArchivedThreads((items) => {
      if (Boolean(items[threadId]) === hidden) return items;
      const next = { ...items };
      if (hidden) next[threadId] = true;
      else delete next[threadId];
      return next;
    });
    if (options.notify === false) return;
    setStudioNotice(hidden
      ? { text: "Hidden from the board", undo: () => setSessionBoardHidden(threadId, false, { notify: false }) }
      : { text: "Back on the board" });
  }
  /** Collapse the row first, then commit. Keeps the motion origin at the row itself. */
  function hideSessionFromBoard(threadId: string, row?: HTMLElement | null) {
    const commit = () => setSessionBoardHidden(threadId, true);
    if (!row || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { commit(); return; }
    const next = row.nextElementSibling instanceof HTMLElement ? row.nextElementSibling : row.previousElementSibling instanceof HTMLElement ? row.previousElementSibling : null;
    const { height } = row.getBoundingClientRect();
    row.style.pointerEvents = "none";
    // Two beats: the row slides out (ease-out), then the gap closes (ease-in-out)
    // so the rows below glide up instead of jumping.
    const animation = row.animate([
      { height: `${height}px`, opacity: 1, transform: "translateX(0)", easing: "cubic-bezier(.23,1,.32,1)" },
      { height: `${height}px`, opacity: 0, transform: "translateX(10px)", offset: 0.4, easing: "cubic-bezier(.77,0,.175,1)" },
      { height: "0px", opacity: 0, transform: "translateX(10px)", paddingTop: "0px", paddingBottom: "0px", marginTop: "0px", marginBottom: "0px" },
    ], { duration: 300, fill: "forwards" });
    animation.onfinish = () => { commit(); next?.focus({ preventScroll: true }); };
  }
  const [hiddenThreads, setHiddenThreads] = useState<Record<string, boolean>>({});
  const [hiddenWorkstreamIds, setHiddenWorkstreamIds] = useState<string[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark" | "comfort" | "hkul">("light");
  const [persistenceReady, setPersistenceReady] = useState(false);
  const [adapterRecovery, setAdapterRecovery] = useState(0);
  const [coreHydrated, setCoreHydrated] = useState(false);
  const [coreHydrationPending, setCoreHydrationPending] = useState(false);
  const [durableRefVersion, setDurableRefVersion] = useState(0);
  const [selected, setSelected] = useState(initialWorkstreams[0]?.id ?? "");
  const [overviewOpen, setOverviewOpen] = useState(true);
  const [liveStatus, setLiveStatus] = useState<"loading" | "connected" | "unavailable">("loading");
  const [liveThreads, setLiveThreads] = useState<LiveCodexThread[]>([]);
  const [codexProjects, setCodexProjects] = useState<CodexProject[]>([]);
  const [remoteSources, setRemoteSources] = useState<{ hostId: string; ok: boolean; error?: string }[]>([]);
  const [codexProjectsAuthoritative, setCodexProjectsAuthoritative] = useState(false);
  const [liveGeneratedAt, setLiveGeneratedAt] = useState<string | null>(null);
  const [codexNewProjectRoot, setCodexNewProjectRoot] = useState<string | null>(null);
  const [projectSearch, setProjectSearch] = useState("");
  const [overviewProjectLinkWorkstreamId, setOverviewProjectLinkWorkstreamId] = useState<string | null>(null);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [renameTaskOpen, setRenameTaskOpen] = useState(false);
  const [deleteTaskOpen, setDeleteTaskOpen] = useState(false);
  const [unlinkAllWorkstreamId, setUnlinkAllWorkstreamId] = useState<string | null>(null);
  const [renameTaskId, setRenameTaskId] = useState<string | null>(null);
  const [deleteTaskId, setDeleteTaskId] = useState<string | null>(null);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskSubtitle, setNewTaskSubtitle] = useState("");
  const [newTimelineTaskOpen, setNewTimelineTaskOpen] = useState(false);
  const [newTimelineTaskTitle, setNewTimelineTaskTitle] = useState("");
  const [editingTimelineTaskId, setEditingTimelineTaskId] = useState<string | null>(null);
  const [editingTimelineTaskTitle, setEditingTimelineTaskTitle] = useState("");
  const [renameTaskTitle, setRenameTaskTitle] = useState("");
  const [renameTaskSubtitle, setRenameTaskSubtitle] = useState("");
  const [draggingWorkstream, setDraggingWorkstream] = useState<string | null>(null);
  const [workstreamDropTarget, setWorkstreamDropTarget] = useState<"list" | "folder" | null>(null);
  const [workstreamReorderTarget, setWorkstreamReorderTarget] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  const [folderOpen, setFolderOpen] = useState(false);
  const [draggingThreadId, setDraggingThreadId] = useState<string | null>(null);
  const [draggingThreadSourceTaskId, setDraggingThreadSourceTaskId] = useState<string | null>(null);
  const [threadDropTarget, setThreadDropTarget] = useState<"workstream" | "queue" | null>(null);
  const [timelineTaskDropTarget, setTimelineTaskDropTarget] = useState<string | null>(null);
  const [sessionReorderTarget, setSessionReorderTarget] = useState<{ taskId: string; threadId: string; edge: "before" | "after" } | null>(null);
  const [draggingTimelineTaskId, setDraggingTimelineTaskId] = useState<string | null>(null);
  const [timelineReorderTarget, setTimelineReorderTarget] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  const [sessionScope, setSessionScope] = useState<"all" | "unlinked">("all");
  const [sessionSearch, setSessionSearch] = useState("");
  const [overviewPinnedThreadIds, setOverviewPinnedThreadIds] = useState<Record<string, true>>({});
  const [overviewPinnedWorkstreamIds, setOverviewPinnedWorkstreamIds] = useState<string[]>([]);
  const [overviewSelectedThreadIds, setOverviewSelectedThreadIds] = useState<Record<string, true>>({});
  const [overviewDismissedThreadIds, setOverviewDismissedThreadIds] = useState<Record<string, true>>({});
  const overviewDismissedThreadIdsRef = useRef<Record<string, true>>({});
  const overviewRemovalVersionRef = useRef<Record<string, number>>({});
  const [overviewDismissalSaving, setOverviewDismissalSaving] = useState<Record<string, true>>({});
  const [overviewProjectOrderIds, setOverviewProjectOrderIds] = useState<string[]>([]);
  const [overviewHiddenWorkstreamIds, setOverviewHiddenWorkstreamIds] = useState<string[]>([]);
  const [overviewProjectLanes, setOverviewProjectLanes] = useState<Record<string, OverviewLane>>({});
  const [overviewPinnedSessionKeys, setOverviewPinnedSessionKeys] = useState<Record<string, true>>({});
  function isSessionPinned(workstreamId: string, threadId: string) {
    return Boolean(overviewPinnedSessionKeys[overviewThreadSelectionKey(workstreamId, threadId)]);
  }
  function setSessionPinned(workstreamId: string, threadId: string, pinned: boolean) {
    const key = overviewThreadSelectionKey(workstreamId, threadId);
    setOverviewPinnedSessionKeys((pins) => {
      if (Boolean(pins[key]) === pinned) return pins;
      const next = { ...pins };
      if (pinned) next[key] = true;
      else delete next[key];
      return next;
    });
  }
  const [overviewSessionOrderByWorkstream, setOverviewSessionOrderByWorkstream] = useState<Record<string, string[]>>({});
  const [overviewSessionSortByWorkstream, setOverviewSessionSortByWorkstream] = useState<Record<string, "custom">>({});
  const [expandedProjects, setExpandedProjects] = useState<Record<string, true>>({});
  const [movingSessions, setMovingSessions] = useState<Record<string, true>>({});
  const [overviewDraggingSession, setOverviewDraggingSession] = useState<{ workstreamId: string; threadId: string } | null>(null);
  const [overviewSessionReorderTarget, setOverviewSessionReorderTarget] = useState<{ workstreamId: string; threadId: string; edge: "before" | "after" } | null>(null);
  const [overviewDraggingWorkstreamId, setOverviewDraggingWorkstreamId] = useState<string | null>(null);
  // While a project card is carried, the board previews the new order so other
  // cards slide out of the way. Only the drop writes the saved order.
  const [projectOrderPreview, setProjectOrderPreview] = useState<string[] | null>(null);
  const projectPreviewTimer = useRef(0);
  const focusLaneOrderRef = useRef<string[]>([]);
  const projectOrderRef = useRef<string[]>([]);
  const projectPointerIdRef = useRef<string | null>(null);
  const [overviewSessionRailSearch, setOverviewSessionRailSearch] = useState("");
  const [contentSearchQuery, setContentSearchQuery] = useState("");
  const [contentSearchResults, setContentSearchResults] = useState<ContentSearchResult[] | null>(null);
  const [aiSearchResults, setAiSearchResults] = useState<AISearchResult[] | null>(null);
  const [contentSearchLoading, setContentSearchLoading] = useState(false);
  const [contentSearchMode, setContentSearchMode] = useState<"messages" | "ai" | "deep">("messages");
  const [contentSearchInfo, setContentSearchInfo] = useState("");
  const contentSearchRequestRef = useRef(0);
  const [contentSearchError, setContentSearchError] = useState("");
  const [overviewThreadDropWorkstreamId, setOverviewThreadDropWorkstreamId] = useState<string | null>(null);
  const [overviewProjectRailHidden, setOverviewProjectRailHidden] = useState(false);
  const [overviewSessionRailHidden, setOverviewSessionRailHidden] = useState(false);
  const [shelfOpenId, setShelfOpenId] = useState<string | null>(null);
  const [overviewShelfPinnedWorkstreamIds, setOverviewShelfPinnedWorkstreamIds] = useState<string[]>([]);
  const [projectTrayOpen, setProjectTrayOpen] = useState(false);
  const projectTrayToggle = useRef<HTMLButtonElement>(null);
  const [studioArrivalId, setStudioArrivalId] = useState<string | null>(null);
  const projectLocateCleanup = useRef<(() => void) | null>(null);
  const boardMoveRects = useRef<Map<string, { left: number; top: number }> | null>(null);
  const [studioProject, setStudioProject] = useState<{ id: string; anchor: SheetAnchor; mode: "sessions" | "move" } | null>(null);
  const [studioSessionSort, setStudioSessionSort] = useState<"recent" | "manual">("recent");
  const [studioSessionFilter, setStudioSessionFilter] = useState<"all" | "active" | "unread">("all");
  const [addingToProjectCard, setAddingToProjectCard] = useState<Record<string, true>>({});
  const addingToProjectCardRef = useRef(new Set<string>());
  const [studioCatalog, setStudioCatalog] = useState<{ projectId: string; threads: LiveCodexThread[]; error?: string } | null>(null);
  const [studioMoveLane, setStudioMoveLane] = useState<OverviewLane>("focus");
  const [studioMoveIndex, setStudioMoveIndex] = useState(0);
  const [studioNotice, setStudioNotice] = useState<{ text: string; undo?: () => void; retryCreation?: () => void } | null>(null);
  const [studioDropMarker, setStudioDropMarker] = useState<{ targetId: string; edge: "before" | "after" } | null>(null);
  const sessionPointerLocateRef = useRef<(() => void) | null>(null);
  const sessionPointerCleanupRef = useRef<(() => void) | null>(null);
  const sessionDragRef = useRef<{ workstreamId: string; threadId: string } | null>(null);
  const expandedPointerInside = useRef(new Set<string>());
  const pendingProjectCollapse = useRef(new Set<string>());
  const expandedExitTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const sessionReorderRects = useRef<{ id: string; before: Map<string, { left: number; top: number }> } | null>(null);
  const [queueRefreshing, setQueueRefreshing] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"loading" | "saved" | "saving" | "error" | "unavailable">("loading");
  const [coreLoadAttempt, setCoreLoadAttempt] = useState(0);
  const [mergedRemoteChanges, setMergedRemoteChanges] = useState(false);
  const [recoveredBackup, setRecoveredBackup] = useState(false);
  const [notificationMode, setNotificationMode] = useState<NotificationMode>("balanced");
  const [notificationVolume, setNotificationVolume] = useState(0);
  const [sentMessageSound, setSentMessageSound] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">("default");
  const [unreadThreadIds, setUnreadThreadIds] = useState<Record<string, number>>({});
  const [creatingSession, setCreatingSession] = useState<{ workstreamId: string; taskId: string | null } | null>(null);
  const creatingSessionRef = useRef(false);
  const sessionCreationRequests = useRef(new Map<string, string>());
  const [projectAvailability, setProjectAvailability] = useState<Record<string, { available: boolean; label: string }>>({});
  const [sessionLinkNotice, setSessionLinkNotice] = useState<string | null>(null);
  const [locateSessionRequest, setLocateSessionRequest] = useState<{ workstreamId: string; threadId: string; tone: "unread" | "running"; requestId: number } | null>(null);
  const refreshInFlight = useRef(false);
  const sessionRefreshPending = useRef(false);
  const timelineComposerRef = useRef<HTMLFormElement | null>(null);
  const mainPanelRef = useRef<HTMLElement | null>(null);
  const controlCenterRef = useRef<HTMLElement | null>(null);
  const notifiedCompletions = useRef<Record<string, number> | null>(null);
  const completionCursors = useRef<Record<string, number>>({});

  const disconnectNotified = useRef(false);
  const autoRouteKnownThreadIds = useRef<Set<string>>(new Set());
  const autoRouteBaselineExists = useRef(false);
  const previousAutoPromotionSignals = useRef<Record<string, AutoPromotionSignal>>({});
  const autoPromotionRunInitialized = useRef(false);
  const autoPromotionBaselineAt = useRef(0);
  const promotedUnreadThreadIds = useRef<Set<string>>(new Set());
  const pendingAutoPromotionThreadIds = useRef<Set<string>>(new Set());
  const newlyDiscoveredThreadIds = useRef<Set<string>>(new Set());
  const coreStateRef = useRef<CoreState | null>(null);
  const refreshBoardRef = useRef<(revision?: number) => void>(() => {});
  const coreHydrationTargetRef = useRef<CoreState | null>(null);
  const coreWriterRef = useRef<CoreStateWriter | null>(null);
  const coreClientRef = useRef<AgentTempoCoreClient | null>(null);
  const coreHydratedRef = useRef(false);

  function writeLegacyRollback(key: string, value: string) {
    if (!coreHydratedRef.current) window.localStorage.setItem(key, value);
  }

  function removeLegacyRollback(key: string) {
    if (!coreHydratedRef.current) window.localStorage.removeItem(key);
  }

  const threadById = useMemo(() => new Map(liveThreads.map((thread) => [thread.id, thread])), [liveThreads]);
  const threadWorkstreamIdsById = useMemo(() => {
    const memberships = new Map<string, Set<string>>();
    const addMembership = (threadId: string, workstreamId: string) => {
      const workstreamIds = memberships.get(threadId) ?? new Set<string>();
      workstreamIds.add(workstreamId);
      memberships.set(threadId, workstreamIds);
    };
    Object.entries(assignments).forEach(([threadId, workstreamId]) => addMembership(threadId, workstreamId));
    timelineTasks.forEach((task) => task.sessionIds.forEach((threadId) => addMembership(threadId, task.workstreamId)));
    Object.entries(overviewManualThreadLinks).forEach(([threadId, workstreamIds]) => {
      workstreamIds.forEach((workstreamId) => addMembership(threadId, workstreamId));
    });
    return memberships;
  }, [assignments, overviewManualThreadLinks, timelineTasks]);

  const promotionProjectRef = useRef<(thread: LiveCodexThread) => string | null>(() => null);
  promotionProjectRef.current = (thread) => archivedThreads[thread.id] ? null : sessionPromotionProject(
    thread.cwd, codexProjects, threadWorkstreamIdsById.get(thread.id) ?? new Set<string>(),
    assignments[thread.id], workstreams, workstreamProjectRoots,
  );

  // Hidden-from-board sessions are still ordinary sessions everywhere else.
  const currentLiveThreads = liveThreads;
  const sessionsByProject = useMemo(() => {
    const groups = new Map<string, LiveCodexThread[]>();
    for (const thread of currentLiveThreads) {
      threadWorkstreamIdsById.get(thread.id)?.forEach((id) => {
        const group = groups.get(id);
        if (group) group.push(thread);
        else groups.set(id, [thread]);
      });
    }
    return groups;
  }, [currentLiveThreads, threadWorkstreamIdsById]);
  const displayWorkstreams = useMemo(() => workstreams.map((item) => {
    const assigned = sessionsByProject.get(item.id) ?? [];
    if (assigned.length === 0) return { ...item, status: "focus" as const, badge: "No sessions linked", hasUnreadResult: false, unreadCount: 0, runningCount: 0 };
    const waiting = assigned.filter((thread) => thread.state === "waiting").length;
    const running = assigned.filter((thread) => thread.state === "running").length;
    const unreadCount = assigned.filter((thread) => unreadThreadIds[thread.id]).length;
    const hasUnreadResult = unreadCount > 0;
    return {
      ...item,
      status: waiting > 0 ? "attention" as const : running > 0 ? "running" as const : "focus" as const,
      badge: waiting > 0 ? "Needs you" : hasUnreadResult ? "New result" : running > 0 ? "Running" : "Results ready",
      hasUnreadResult,
      unreadCount,
      runningCount: running,
    };
  }), [sessionsByProject, unreadThreadIds, workstreams]);



  const visibleWorkstreams = displayWorkstreams.filter((item) => !hiddenWorkstreamIds.includes(item.id));
  const folderWorkstreams = displayWorkstreams.filter((item) => hiddenWorkstreamIds.includes(item.id));
  const folderUnreadCount = folderWorkstreams.reduce((total, item) => total + item.unreadCount, 0);
  const current = visibleWorkstreams.find((item) => item.id === selected) ?? visibleWorkstreams[0] ?? displayWorkstreams[0];
  const currentProjectRoot = current ? workstreamProjectRoots[current.id] ?? null : null;
  const overviewProjectLinkTarget = workstreams.find((item) => item.id === overviewProjectLinkWorkstreamId) ?? null;
  const availableCodexProjects = useMemo(() => {
    const candidates: CodexProject[] = [];
    if (overviewProjectLinkWorkstreamId && workstreamProjectRoots[overviewProjectLinkWorkstreamId]) {
      const root = workstreamProjectRoots[overviewProjectLinkWorkstreamId];
      candidates.push({ name: projectNameFromRoot(root), root });
    }
    if (currentProjectRoot) candidates.push({ name: projectNameFromRoot(currentProjectRoot), root: currentProjectRoot });
    candidates.push(...codexProjects);
    if (codexProjects.length === 0) {
      [codexNewProjectRoot, ...liveThreads.map((thread) => thread.cwd)].forEach((candidate) => {
        const root = normalizedProjectRoot(candidate);
        if (root) candidates.push({ name: projectNameFromRoot(root), root });
      });
    }
    const projects: CodexProject[] = [];
    const seenRoots = new Set<string>();
    const seenNames = new Set<string>();
    candidates.forEach((project) => {
      const root = normalizedProjectRoot(project.root);
      const name = project.name.trim() || (root ? projectNameFromRoot(root) : "");
      const nameKey = name.toLocaleLowerCase();
      if (!root || seenRoots.has(root) || seenNames.has(nameKey)) return;
      seenRoots.add(root);
      seenNames.add(nameKey);
      projects.push({ ...project, name, root });
    });
    return projects.sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
  }, [codexNewProjectRoot, codexProjects, currentProjectRoot, liveThreads, overviewProjectLinkWorkstreamId, workstreamProjectRoots]);
  const projectQuery = projectSearch.trim().toLocaleLowerCase();
  const filteredCodexProjects = availableCodexProjects.filter((project) => !projectQuery || [
    project.name,
    project.root,
  ].some((value) => value.toLocaleLowerCase().includes(projectQuery)));
  const canCreateCodexSession = Boolean(currentProjectRoot);
  const renameTarget = workstreams.find((item) => item.id === renameTaskId);
  const deleteTarget = displayWorkstreams.find((item) => item.id === deleteTaskId);
  const deleteTargetThreads = liveThreads.filter((thread) => deleteTaskId && threadWorkstreamIdsById.get(thread.id)?.has(deleteTaskId));
  const deleteTargetReleaseCount = deleteTargetThreads.filter((thread) => (threadWorkstreamIdsById.get(thread.id)?.size ?? 0) === 1).length;
  const unlinkAllTarget = displayWorkstreams.find((item) => item.id === unlinkAllWorkstreamId);
  const unlinkAllTargetPlacedThreadIds = new Set(timelineTasks
    .filter((task) => task.workstreamId === unlinkAllWorkstreamId)
    .flatMap((task) => task.sessionIds));
  const unlinkAllTargetThreads = liveThreads.filter((thread) => unlinkAllWorkstreamId
    && threadWorkstreamIdsById.get(thread.id)?.has(unlinkAllWorkstreamId)
    && !unlinkAllTargetPlacedThreadIds.has(thread.id));
  const unlinkAllReleaseCount = unlinkAllTargetThreads.filter((thread) => (threadWorkstreamIdsById.get(thread.id)?.size ?? 0) === 1).length;
  const currentThreads = (current?.id && sessionsByProject.get(current.id)) || [];
  const currentTimelineTasks = timelineTasks.filter((task) => task.workstreamId === current?.id);
  const placedCurrentThreadIds = new Set(currentTimelineTasks.flatMap((task) => task.sessionIds));
  const unplacedCurrentThreads = currentThreads.filter((thread) => !placedCurrentThreadIds.has(thread.id));
  const linkedThreads = currentLiveThreads.filter((thread) => (threadWorkstreamIdsById.get(thread.id)?.size ?? 0) > 0);
  const totalUnreadCount = linkedThreads.filter((thread) => unreadThreadIds[thread.id]).length;
  const linkedRunning = linkedThreads.filter((thread) => thread.state === "running").length;
  const overviewAttentionThreads = [...linkedThreads]
    .filter((thread) => thread.state === "waiting" || Boolean(unreadThreadIds[thread.id]))
    .sort((a, b) => {
      const priority = (thread: LiveCodexThread) => thread.state === "waiting" ? 0 : 1;
      return priority(a) - priority(b) || (b.recencyAt ?? 0) - (a.recencyAt ?? 0);
    });
  const overviewAttentionIds = new Set(overviewAttentionThreads.map((thread) => thread.id));
  const overviewRunningThreads = [...linkedThreads]
    .filter((thread) => thread.state === "running" && !overviewAttentionIds.has(thread.id))
    .sort((a, b) => (b.recencyAt ?? 0) - (a.recencyAt ?? 0));
  const overviewPinnedIds = new Set(Object.keys(overviewPinnedThreadIds));
  const overviewPinnedThreads = [...linkedThreads]
    .filter((thread) => overviewPinnedIds.has(thread.id) && !overviewAttentionIds.has(thread.id) && thread.state !== "running")
    .sort((a, b) => (b.recencyAt ?? 0) - (a.recencyAt ?? 0));
  const overviewActiveThreads = [...overviewAttentionThreads, ...overviewRunningThreads, ...overviewPinnedThreads];
  const restoringId = overviewDraggingWorkstreamId &&
    (overviewHiddenWorkstreamIds.includes(overviewDraggingWorkstreamId) || overviewProjectLanes[overviewDraggingWorkstreamId] === "onDeck")
    ? overviewDraggingWorkstreamId : null;
  const previewId = projectOrderPreview ? restoringId : null;
  const overviewProjectGroups = displayWorkstreams
    .map((workstream) => {
      const projectThreads = sessionsByProject.get(workstream.id) ?? [];
      const onCard = projectThreads
        .filter((thread) => Boolean(overviewSelectedThreadIds[overviewThreadSelectionKey(workstream.id, thread.id)])
          && !overviewDismissedThreadIds[overviewThreadSelectionKey(workstream.id, thread.id)]);
      const threads = sessionsInSavedOrder(onCard.filter((thread) => !archivedThreads[thread.id]),
        overviewSessionOrderByWorkstream[workstream.id] ?? []);
      const attentionCount = threads.filter((thread) => overviewAttentionIds.has(thread.id)).length;
      const waitingCount = threads.filter((thread) => thread.state === "waiting").length;
      const unreadCount = threads.filter((thread) => thread.state !== "waiting" && unreadThreadIds[thread.id]).length;
      const runningCount = threads.filter((thread) => thread.state === "running" && !overviewAttentionIds.has(thread.id)).length;
      const recentCount = threads.filter((thread) => overviewPinnedIds.has(thread.id) && !overviewAttentionIds.has(thread.id) && thread.state !== "running").length;
      const visualState = threads.some((thread) => thread.state === "waiting")
        ? "attention"
        : threads.some((thread) => thread.state === "running")
          ? "running"
          : threads.length > 0 && threads.every((thread) => thread.state === "completed")
            ? "ready"
            : "neutral";
      const hasSelectedSession = threads.length > 0;
      const manuallyPinned = overviewPinnedWorkstreamIds.includes(workstream.id);
      const lane = workstream.id === previewId ? "focus" : overviewProjectLanes[workstream.id] ?? "focus";
      return { workstream, threads, projectThreads, attentionCount, waitingCount, unreadCount, runningCount, recentCount, visualState, hasSelectedSession, manuallyPinned, lane };
    })
    // Board membership is explicit and stable. Live Session status must never
    // make a Project appear, disappear, or change its saved membership.
    .filter((group) => group.workstream.id === previewId || !overviewHiddenWorkstreamIds.includes(group.workstream.id))
    .sort((a, b) => {
      if (a.lane !== b.lane) return a.lane === "focus" ? -1 : 1;
      const savedOrder = projectOrderPreview ?? overviewProjectOrderIds;
      const orderedIds = [...savedOrder, ...displayWorkstreams.map((item) => item.id).filter((id) => !savedOrder.includes(id))];
      return orderedIds.indexOf(a.workstream.id) - orderedIds.indexOf(b.workstream.id);
    });
  focusLaneOrderRef.current = overviewProjectGroups.filter((group) => group.lane === "focus").map((group) => group.workstream.id);
  projectOrderRef.current = overviewProjectOrderIds;
  useEffect(() => () => {
    sessionPointerCleanupRef.current?.();
    expandedExitTimers.current.forEach(clearTimeout);
  }, []);

  useLayoutEffect(() => {
    const snapshot = sessionReorderRects.current;
    sessionReorderRects.current = null;
    if (!snapshot || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const list = document.getElementById(`studio-project-list-${snapshot.id}`)
      ?? document.getElementById(`project-sessions-${snapshot.id}`);
    const moves = Array.from(list?.querySelectorAll<HTMLElement>("article[data-thread-id]") ?? [])
      .map((row) => ({ row, before: snapshot.before.get(row.dataset.threadId!), after: row.getBoundingClientRect() }));
    for (const { row, before, after } of moves) {
      if (!before || (before.left === after.left && before.top === after.top)) continue;
      row.animate([{ transform: `translate(${before.left - after.left}px,${before.top - after.top}px)` }, { transform: "translate(0,0)" }],
        { duration: 180, easing: "cubic-bezier(.2,.75,.3,1)" });
    }
  }, [overviewSessionOrderByWorkstream]);

  function shelfProjectSessions(workstreamId: string) {
    const root = workstreamProjectRoots[workstreamId];
    return currentLiveThreads.filter((thread) => !archivedThreads[thread.id]).filter((thread) => threadWorkstreamIdsById.get(thread.id)?.has(workstreamId)
      || (thread.hostId && belongsToProjectRoot(thread, root) && !hiddenThreads[thread.id]
        && !overviewDismissedThreadIds[overviewThreadSelectionKey(workstreamId, thread.id)]));
  }

  function orderedProjectSessions(workstreamId: string) {
    const stored = overviewHiddenWorkstreamIds.includes(workstreamId) || overviewProjectLanes[workstreamId] === "onDeck";
    const ordered = stored && workstreamId !== previewId
      ? sessionsInSavedOrder(shelfProjectSessions(workstreamId), overviewSessionOrderByWorkstream[workstreamId] ?? [])
      : overviewProjectGroups.find((group) => group.workstream.id === workstreamId)?.threads ?? [];
    return pinnedSessionsFirst(ordered, (thread) => isSessionPinned(workstreamId, thread.id));
  }

  const studioGroup = studioProject ? overviewProjectGroups.find((group) => group.workstream.id === studioProject.id) : undefined;
  const studioProjectRoot = studioGroup ? workstreamProjectRoots[studioGroup.workstream.id] : null;
  const studioCodexProjectId = studioProject?.mode === "sessions" && studioGroup
    ? (codexProjects.find((project) => project.id && studioGroup.workstream.id === `codex-project-${project.id}`)
      ?? codexProjects.find((project) => project.id && project.name === studioGroup.workstream.title && project.root === studioProjectRoot))?.id
    : null;
  useEffect(() => {
    if (!studioCodexProjectId) return;
    const controller = new AbortController();
    let latestRequest = 0;
    const refresh = async () => {
      const request = ++latestRequest;
      try {
        const response = await fetch(`http://127.0.0.1:4319/api/codex-project-sessions?projectId=${encodeURIComponent(studioCodexProjectId)}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load Codex project sessions.");
        const payload = await response.json();
        if (!controller.signal.aborted && request === latestRequest) setStudioCatalog({ projectId: studioCodexProjectId, threads: payload.threads ?? [] });
      } catch {
        if (!controller.signal.aborted && request === latestRequest) setStudioCatalog((current) => ({
          projectId: studioCodexProjectId,
          threads: current?.projectId === studioCodexProjectId ? current.threads : [],
          error: "Could not load Codex project sessions.",
        }));
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("agenttempo-session-change", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("agenttempo-session-change", refresh);
    };
  }, [studioCodexProjectId]);
  const catalogThreads = studioCatalog && studioCatalog.projectId === studioCodexProjectId ? studioCatalog.threads : [];
  const catalogPending = Boolean(studioCodexProjectId && studioCatalog?.projectId !== studioCodexProjectId);
  const catalogError = studioCatalog && studioCatalog.projectId === studioCodexProjectId ? studioCatalog.error : undefined;
  const studioThreadsById = new Map(catalogThreads.map((thread) => [thread.id, { ...thread, name: sessionDisplayTitle(thread) }]));
  const mergeStudioThread = (thread: LiveCodexThread) => {
    const catalog = studioThreadsById.get(thread.id);
    studioThreadsById.set(thread.id, {
      ...thread,
      latestMessageAt: Math.max(thread.latestMessageAt ?? 0, catalog?.latestMessageAt ?? 0),
      recencyAt: Math.max(thread.recencyAt ?? 0, catalog?.recencyAt ?? 0),
    });
  };
  for (const catalog of catalogThreads) {
    const live = threadById.get(catalog.id);
    if (live) mergeStudioThread(live);
  }
  for (const thread of studioGroup?.projectThreads ?? []) mergeStudioThread(thread);
  const studioManualThreads = sessionsInSavedOrder([...studioThreadsById.values()], studioGroup ? overviewSessionOrderByWorkstream[studioGroup.workstream.id] ?? [] : []);
  const studioOrderedThreads = pinnedSessionsFirst(
    studioSessionSort === "manual" ? studioManualThreads : sessionsByLatestMessage(studioManualThreads),
    (thread) => Boolean(studioGroup && isSessionPinned(studioGroup.workstream.id, thread.id)),
  );
  const studioAttentionCount = studioOrderedThreads.filter((thread) => thread.state === "waiting" || unreadThreadIds[thread.id]).length;
  const studioRunningCount = studioOrderedThreads.filter((thread) => thread.state === "running").length;
  const studioWaitingCount = studioOrderedThreads.filter((thread) => thread.state === "waiting").length;
  // The sheet is the place to get hidden sessions back: hidden ones only, most recently hidden first.
  const hiddenAtOf = (thread: LiveCodexThread) => boardHiddenAt[thread.id] ?? (thread.latestMessageAt || (thread.recencyAt ?? 0) * 1000);
  const studioHiddenThreads = (studioGroup?.projectThreads ?? [])
    .filter((thread) => archivedThreads[thread.id])
    .toSorted((a, b) => hiddenAtOf(b) - hiddenAtOf(a));
  const studioFilteredThreads = studioOrderedThreads.filter((thread) =>
    studioSessionFilter === "all" || (studioSessionFilter === "unread" ? Boolean(unreadThreadIds[thread.id]) : thread.state === "running" || thread.state === "waiting"));
  const overviewBoardWorkstreamIds = new Set(overviewProjectGroups.map((group) => group.workstream.id));
  const currentCounts = {
    running: currentThreads.filter((thread) => thread.state === "running").length,
    waiting: currentThreads.filter((thread) => thread.state === "waiting").length,
    completed: currentThreads.filter((thread) => thread.state === "completed").length,
    stale: currentThreads.filter((thread) => thread.state === "stale").length,
  };
  const currentSummary = currentThreads.length === 0
    ? "No linked sessions"
    : [
      `${currentThreads.length} linked`,
      currentCounts.running > 0 ? `${currentCounts.running} running` : null,
      currentCounts.waiting > 0 ? `${currentCounts.waiting} ${currentCounts.waiting === 1 ? "needs" : "need"} you` : null,
      currentCounts.completed > 0 ? `${currentCounts.completed} ${currentCounts.completed === 1 ? "result" : "results"} ready` : null,
      currentCounts.stale > 0 ? `${currentCounts.stale} unknown` : null,
    ].filter(Boolean).join(" · ");

  const attentionItems = useMemo(() => currentLiveThreads.flatMap((thread) => {
    const workstreamIds = [...(threadWorkstreamIdsById.get(thread.id) ?? [])];
    if (workstreamIds.length === 0 || !["waiting", "completed"].includes(thread.state)) return [];
    const waitingTitle = thread.waitingKind === "approval"
      ? "Approval required"
      : thread.waitingKind === "userInput"
        ? "Your input is required"
        : "Action required";
    return workstreamIds.map((workstreamId) => ({
      thread,
      workstreamId,
      title: thread.state === "waiting" ? waitingTitle : "Result ready for review",
      priority: thread.state === "waiting" ? "decision" : "review",
    }));
  }), [currentLiveThreads, threadWorkstreamIdsById]);
  const currentAttentionByThread = new Map(attentionItems
    .filter((item) => item.workstreamId === current?.id)
    .map((item) => [item.thread.id, item]));

  const sortedLiveThreads = useMemo(() => [...liveThreads].sort((a, b) => {
      const rank: Record<LiveState, number> = { running: 0, waiting: 1, completed: 2, stale: 3 };
      return rank[a.state] - rank[b.state] || (b.recencyAt ?? 0) - (a.recencyAt ?? 0);
    }), [liveThreads]);
  const overviewSessionRailQuery = overviewSessionRailSearch.trim().toLocaleLowerCase();
  const overviewSessionRailThreads = !overviewSessionRailQuery ? sortedLiveThreads : sortedLiveThreads.filter((thread) => {
    return [
      thread.id,
      thread.name,
      thread.currentTask ?? "",
      thread.reason,
      thread.cwd ?? "",
      stateCopy[thread.state],
    ].some((value) => value.toLocaleLowerCase().includes(overviewSessionRailQuery));
  });
  const railAiResults = aiSearchResults;
  const railMessageResults = contentSearchResults;
  const overviewSessionRailVisibleThreads = overviewSessionRailThreads.slice(0, overviewSessionRailQuery ? 100 : 60);

  async function findSessionsByContent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await searchSessionArchive("messages");
  }

  async function searchSessionArchive(mode: "messages" | "ai" | "deep") {
    const query = contentSearchQuery.trim();
    if (query.length < 2 || contentSearchLoading) return;
    const requestId = ++contentSearchRequestRef.current;
    setContentSearchMode(mode);
    setContentSearchLoading(true);
    setContentSearchError("");
    setContentSearchInfo("");
    try {
      const response = mode !== "messages"
        ? await fetch("http://127.0.0.1:4319/api/ai-session-search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query, mode: mode === "deep" ? "deep" : "fast" }),
        })
        : await fetch(`http://127.0.0.1:4319/api/session-content-search?q=${encodeURIComponent(query)}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Search failed");
      if (requestId !== contentSearchRequestRef.current) return;
      setContentSearchResults(mode === "messages" ? payload.results ?? [] : null);
      setAiSearchResults(mode !== "messages" ? payload.results ?? [] : null);
      if (mode !== "messages") setContentSearchInfo(payload.cached ? "Saved result · no new API usage" : `OpenAI API · ${payload.model ?? "AI search"}${payload.expanded ? " · related terms checked" : ""}`);
    } catch (error) {
      if (requestId === contentSearchRequestRef.current) setContentSearchError(error instanceof Error ? error.message : String(error));
    } finally {
      setContentSearchLoading(false);
    }
  }

  const allUnassignedThreads = useMemo(
    () => sortedLiveThreads.filter((thread) => (threadWorkstreamIdsById.get(thread.id)?.size ?? 0) === 0),
    [sortedLiveThreads, threadWorkstreamIdsById],
  );
  const unassignedThreads = useMemo(
    () => allUnassignedThreads.filter((thread) => !hiddenThreads[thread.id]),
    [allUnassignedThreads, hiddenThreads],
  );
  const allVisibleThreads = useMemo(
    () => sortedLiveThreads.filter((thread) => !hiddenThreads[thread.id]),
    [hiddenThreads, sortedLiveThreads],
  );
  const scopedQueueThreads = sessionScope === "all" ? allVisibleThreads : unassignedThreads;
  const filteredUnassignedThreads = useMemo(() => {
    const query = sessionSearch.trim().toLocaleLowerCase();
    if (!query) return scopedQueueThreads;
    return scopedQueueThreads.filter((thread) => [
      thread.name,
      thread.reason,
      thread.cwd ?? "",
      stateCopy[thread.state],
      [...(threadWorkstreamIdsById.get(thread.id) ?? [])]
        .map((workstreamId) => workstreams.find((workstream) => workstream.id === workstreamId)?.title ?? "")
        .join(" "),
    ].some((value) => value.toLocaleLowerCase().includes(query)));
  }, [scopedQueueThreads, sessionSearch, threadWorkstreamIdsById, workstreams]);
  const visibleQueueThreads = filteredUnassignedThreads.slice(0, sessionSearch.trim() ? 20 : 7);
  const queueOverflowCount = Math.max(0, filteredUnassignedThreads.length - visibleQueueThreads.length);
  const hiddenThreadCount = currentLiveThreads.filter((thread) => hiddenThreads[thread.id]).length;

  useEffect(() => {
    function closeOpenPopoverMenus(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      document.querySelectorAll<HTMLDetailsElement>("details[data-popover-menu][open]").forEach((menu) => {
        if (!menu.contains(target)) menu.removeAttribute("open");
      });
    }

    document.addEventListener("pointerdown", closeOpenPopoverMenus);
    return () => document.removeEventListener("pointerdown", closeOpenPopoverMenus);
  }, []);

  useEffect(() => {
    let saved: string | null = null;
    try { saved = window.localStorage.getItem("agenttempo.theme.v1"); } catch {}
    const value = saved === "dark" || saved === "comfort" || saved === "hkul" ? saved : "light";
    document.documentElement.dataset.theme = value;
    const timer = window.setTimeout(() => setTheme(value), 0);
    return () => window.clearTimeout(timer);
  }, []);

  function changeTheme(value: "light" | "dark" | "comfort" | "hkul") {
    setTheme(value);
    document.documentElement.dataset.theme = value;
    try { window.localStorage.setItem("agenttempo.theme.v1", value); } catch {}
  }

  useEffect(() => {
    const loadSavedState = window.setTimeout(() => {
      try {
        const savedWorkstreams = window.localStorage.getItem("hwm.workstreams.v1");
        const savedAssignments = window.localStorage.getItem("hwm.assignments.v1");
        const savedTimelineTasks = window.localStorage.getItem("hwm.timeline-tasks.v1");
        const savedWorkstreamProjectRoots = window.localStorage.getItem("hwm.workstream-project-roots.v2");
        const savedUnreadThreadIds = window.localStorage.getItem("hwm.unread-thread-ids.v1");
        const savedHiddenThreads = window.localStorage.getItem("hwm.hidden-threads.v1");
        const savedHiddenWorkstreams = window.localStorage.getItem("hwm.hidden-workstreams.v1");
        const savedNotificationMode = window.localStorage.getItem("hwm.notification-mode.v1");
        const savedNotificationVolume = window.localStorage.getItem("hwm.notification-volume.v1");
        const savedSentMessageSound = window.localStorage.getItem("hwm.sent-message-sound.v1");
        const savedAutoRouteKnownThreads = window.localStorage.getItem(AUTO_ROUTE_KNOWN_THREADS_KEY);
        const savedPendingSessionIntent = window.localStorage.getItem(PENDING_SESSION_INTENT_KEY);
        const savedOverviewPinnedWorkstreams = window.localStorage.getItem(OVERVIEW_PINNED_WORKSTREAMS_KEY);
        const savedOverviewSelectedThreads = window.localStorage.getItem(OVERVIEW_SELECTED_THREADS_KEY);
        const savedOverviewDismissedThreads = window.localStorage.getItem(OVERVIEW_DISMISSED_THREADS_KEY);
        const savedOverviewProjectOrder = window.localStorage.getItem(OVERVIEW_PROJECT_ORDER_KEY);
        const savedOverviewHiddenWorkstreams = window.localStorage.getItem(OVERVIEW_HIDDEN_WORKSTREAMS_KEY);
        const savedOverviewProjectLanes = window.localStorage.getItem(OVERVIEW_PROJECT_LANES_KEY);
        const savedOverviewManualThreadLinks = window.localStorage.getItem(OVERVIEW_MANUAL_THREAD_LINKS_KEY);
        const savedOverviewSessionOrder = window.localStorage.getItem(OVERVIEW_SESSION_ORDER_KEY);
        const savedOverviewProjectRailHidden = window.localStorage.getItem(OVERVIEW_PROJECT_RAIL_HIDDEN_KEY);
        const savedOverviewSessionRailHidden = window.localStorage.getItem(OVERVIEW_SESSION_RAIL_HIDDEN_KEY);
        const savedCompletionCursors = window.localStorage.getItem(COMPLETION_CURSORS_KEY);
        const savedCompletionCursorCleanup = window.localStorage.getItem(COMPLETION_CURSOR_CLEANUP_KEY);
        const shouldResetUnreadAfterCursorFix = Boolean(savedCompletionCursors)
          && savedCompletionCursorCleanup !== "done";
        const parsedAssignments = savedAssignments ? JSON.parse(savedAssignments) : {};
        if (savedWorkstreams) {
          const parsedWorkstreams = JSON.parse(savedWorkstreams) as Workstream[];
          const legacyDemoIds = new Set(["report", "kpi", "expense"]);
          const isUntouchedLegacyDemo = parsedWorkstreams.length === 3
            && parsedWorkstreams.every((item) => legacyDemoIds.has(item.id))
            && Object.keys(parsedAssignments).length === 0;
          if (!isUntouchedLegacyDemo) {
            const defaultById = new Map(initialWorkstreams.map((item) => [item.id, item]));
            const previousDefaultTitles = new Set(["AgentTempo 产品开发", "GitHub 内容制作", "HA-MIC 工作"]);
            setWorkstreams(parsedWorkstreams.map((item) => {
              const translatedDefault = defaultById.get(item.id);
              return translatedDefault && previousDefaultTitles.has(item.title) ? translatedDefault : item;
            }));
          }
        }
        if (Object.keys(parsedAssignments).length > 0) setAssignments(parsedAssignments);
        if (savedTimelineTasks) {
          const parsedTimelineTasks = JSON.parse(savedTimelineTasks);
          if (Array.isArray(parsedTimelineTasks)) setTimelineTasks(parsedTimelineTasks);
        }
        if (savedWorkstreamProjectRoots) {
          const parsedProjectRoots = JSON.parse(savedWorkstreamProjectRoots);
          if (parsedProjectRoots && typeof parsedProjectRoots === "object" && !Array.isArray(parsedProjectRoots)) {
            setWorkstreamProjectRoots(Object.fromEntries(
              Object.entries(parsedProjectRoots).flatMap(([workstreamId, cwd]) => {
                const root = typeof cwd === "string" ? normalizedProjectRoot(cwd) : null;
                return root ? [[workstreamId, root]] : [];
              }),
            ));
          }
        }
        if (shouldResetUnreadAfterCursorFix) {
          setUnreadThreadIds({});
          removeLegacyRollback("hwm.unread-thread-ids.v1");
          writeLegacyRollback(COMPLETION_CURSOR_CLEANUP_KEY, "done");
        } else if (savedUnreadThreadIds) {
          const parsedUnreadThreadIds = JSON.parse(savedUnreadThreadIds);
          if (parsedUnreadThreadIds && typeof parsedUnreadThreadIds === "object" && !Array.isArray(parsedUnreadThreadIds)) {
            setUnreadThreadIds(Object.fromEntries(
              Object.entries(parsedUnreadThreadIds).flatMap(([threadId, unreadSince]) => {
                if (typeof unreadSince === "number" && unreadSince > 0) return [[threadId, unreadSince]];
                return unreadSince === true ? [[threadId, 1]] : [];
              }),
            ));
          }
        }
        if (savedHiddenThreads) setHiddenThreads(JSON.parse(savedHiddenThreads));
        if (savedHiddenWorkstreams) {
          const parsedHiddenWorkstreams = JSON.parse(savedHiddenWorkstreams);
          if (Array.isArray(parsedHiddenWorkstreams)) setHiddenWorkstreamIds(parsedHiddenWorkstreams);
        }
        if (savedOverviewPinnedWorkstreams) {
          const parsedPinnedWorkstreams = JSON.parse(savedOverviewPinnedWorkstreams);
          if (Array.isArray(parsedPinnedWorkstreams)) setOverviewPinnedWorkstreamIds(parsedPinnedWorkstreams.filter((id) => typeof id === "string"));
        }
        if (savedOverviewSelectedThreads) {
          const parsedSelectedThreads = JSON.parse(savedOverviewSelectedThreads);
          if (parsedSelectedThreads && typeof parsedSelectedThreads === "object" && !Array.isArray(parsedSelectedThreads)) {
            setOverviewSelectedThreadIds(Object.fromEntries(
              Object.entries(parsedSelectedThreads).filter((entry): entry is [string, true] => entry[1] === true),
            ));
          }
        }
        if (savedOverviewDismissedThreads) {
          const parsedDismissedThreads = JSON.parse(savedOverviewDismissedThreads);
          if (parsedDismissedThreads && typeof parsedDismissedThreads === "object" && !Array.isArray(parsedDismissedThreads)) {
            setOverviewDismissedThreadIds(Object.fromEntries(
              Object.entries(parsedDismissedThreads).filter((entry): entry is [string, true] => entry[1] === true),
            ));
          }
        }
        if (savedOverviewProjectOrder) {
          const parsedOverviewProjectOrder = JSON.parse(savedOverviewProjectOrder);
          if (Array.isArray(parsedOverviewProjectOrder)) setOverviewProjectOrderIds(parsedOverviewProjectOrder.filter((id) => typeof id === "string"));
        }
        if (savedOverviewHiddenWorkstreams) {
          const parsedOverviewHiddenWorkstreams = JSON.parse(savedOverviewHiddenWorkstreams);
          if (Array.isArray(parsedOverviewHiddenWorkstreams)) setOverviewHiddenWorkstreamIds(parsedOverviewHiddenWorkstreams.filter((id) => typeof id === "string"));
        }
        if (savedOverviewProjectLanes) {
          const parsedProjectLanes = JSON.parse(savedOverviewProjectLanes);
          if (parsedProjectLanes && typeof parsedProjectLanes === "object" && !Array.isArray(parsedProjectLanes)) {
            setOverviewProjectLanes(Object.fromEntries(
              Object.entries(parsedProjectLanes).filter(([, lane]) => lane === "focus" || lane === "onDeck"),
            ) as Record<string, OverviewLane>);
          }
        }
        if (savedOverviewManualThreadLinks) {
          const parsedManualThreadLinks = JSON.parse(savedOverviewManualThreadLinks);
          if (parsedManualThreadLinks && typeof parsedManualThreadLinks === "object" && !Array.isArray(parsedManualThreadLinks)) {
            setOverviewManualThreadLinks(Object.fromEntries(
              Object.entries(parsedManualThreadLinks).flatMap(([threadId, workstreamIds]) => Array.isArray(workstreamIds)
                ? [[threadId, workstreamIds.filter((id): id is string => typeof id === "string")]]
                : []),
            ));
          }
        }
        if (savedOverviewSessionOrder) {
          const parsedSessionOrder = JSON.parse(savedOverviewSessionOrder);
          if (parsedSessionOrder && typeof parsedSessionOrder === "object" && !Array.isArray(parsedSessionOrder)) {
            setOverviewSessionOrderByWorkstream(Object.fromEntries(
              Object.entries(parsedSessionOrder).flatMap(([workstreamId, threadIds]) => Array.isArray(threadIds)
                ? [[workstreamId, threadIds.filter((id): id is string => typeof id === "string")]]
                : []),
            ));
          }
        }
        if (savedOverviewProjectRailHidden === "true") setOverviewProjectRailHidden(true);
        if (savedOverviewSessionRailHidden === "true") setOverviewSessionRailHidden(true);
        if (savedCompletionCursors) {
          const parsedCompletionCursors = JSON.parse(savedCompletionCursors);
          if (parsedCompletionCursors && typeof parsedCompletionCursors === "object" && !Array.isArray(parsedCompletionCursors)) {
            completionCursors.current = Object.fromEntries(
              Object.entries(parsedCompletionCursors).flatMap(([threadId, completedAt]) => (
                typeof completedAt === "number" && completedAt > 0 ? [[threadId, completedAt]] : []
              )),
            );
          }
        }
        if (["quiet", "balanced", "immediate"].includes(savedNotificationMode ?? "")) {
          setNotificationMode(savedNotificationMode as NotificationMode);
        }
        if (savedNotificationVolume !== null) {
          const parsedVolume = Number.parseFloat(savedNotificationVolume);
          if (Number.isFinite(parsedVolume)) setNotificationVolume(Math.min(1, Math.max(0, parsedVolume)));
        }
        if (savedSentMessageSound === "false") setSentMessageSound(false);
        if (savedAutoRouteKnownThreads) {
          const parsedKnownThreadIds = JSON.parse(savedAutoRouteKnownThreads);
          if (Array.isArray(parsedKnownThreadIds)) {
            autoRouteKnownThreadIds.current = new Set(parsedKnownThreadIds.filter((id): id is string => typeof id === "string"));
            autoRouteBaselineExists.current = true;
          }
        }
        // Retire legacy discovery guesses; creation now returns an exact ID.
        if (savedPendingSessionIntent) removeLegacyRollback(PENDING_SESSION_INTENT_KEY);
      } catch {
        // Keep the default local state when saved browser data cannot be read.
      } finally {
        setStorageReady(true);
      }
    }, 0);
    return () => window.clearTimeout(loadSavedState);
  }, []);

  useEffect(() => {
    if (!storageReady || !persistenceReady) return;
    writeLegacyRollback("hwm.workstreams.v1", JSON.stringify(workstreams));
    writeLegacyRollback("hwm.assignments.v1", JSON.stringify(assignments));
    writeLegacyRollback("hwm.timeline-tasks.v1", JSON.stringify(timelineTasks));
    writeLegacyRollback("hwm.workstream-project-roots.v2", JSON.stringify(workstreamProjectRoots));
    writeLegacyRollback("hwm.hidden-threads.v1", JSON.stringify(hiddenThreads));
    writeLegacyRollback("hwm.hidden-workstreams.v1", JSON.stringify(hiddenWorkstreamIds));
    writeLegacyRollback("hwm.notification-mode.v1", notificationMode);
    writeLegacyRollback("hwm.notification-volume.v1", String(notificationVolume));
    writeLegacyRollback("hwm.sent-message-sound.v1", String(sentMessageSound));
    writeLegacyRollback("hwm.unread-thread-ids.v1", JSON.stringify(unreadThreadIds));
    writeLegacyRollback(OVERVIEW_PINNED_WORKSTREAMS_KEY, JSON.stringify(overviewPinnedWorkstreamIds));
    writeLegacyRollback(OVERVIEW_SELECTED_THREADS_KEY, JSON.stringify(overviewSelectedThreadIds));
    writeLegacyRollback(OVERVIEW_DISMISSED_THREADS_KEY, JSON.stringify(overviewDismissedThreadIds));
    writeLegacyRollback(OVERVIEW_PROJECT_ORDER_KEY, JSON.stringify(overviewProjectOrderIds));
    writeLegacyRollback(OVERVIEW_HIDDEN_WORKSTREAMS_KEY, JSON.stringify(overviewHiddenWorkstreamIds));
    writeLegacyRollback(OVERVIEW_PROJECT_LANES_KEY, JSON.stringify(overviewProjectLanes));
    writeLegacyRollback(OVERVIEW_MANUAL_THREAD_LINKS_KEY, JSON.stringify(overviewManualThreadLinks));
    writeLegacyRollback(OVERVIEW_SESSION_ORDER_KEY, JSON.stringify(overviewSessionOrderByWorkstream));
    writeLegacyRollback(OVERVIEW_PROJECT_RAIL_HIDDEN_KEY, String(overviewProjectRailHidden));
    writeLegacyRollback(OVERVIEW_SESSION_RAIL_HIDDEN_KEY, String(overviewSessionRailHidden));
    removeLegacyRollback(PENDING_SESSION_INTENT_KEY);
  }, [assignments, coreHydrated, hiddenThreads, hiddenWorkstreamIds, notificationMode, notificationVolume, overviewDismissedThreadIds, overviewHiddenWorkstreamIds, overviewManualThreadLinks, overviewPinnedWorkstreamIds, overviewProjectLanes, overviewProjectOrderIds, overviewProjectRailHidden, overviewSelectedThreadIds, overviewSessionOrderByWorkstream, overviewSessionSortByWorkstream, overviewShelfPinnedWorkstreamIds, overviewSessionRailHidden, persistenceReady, sentMessageSound, storageReady, timelineTasks, unreadThreadIds, workstreamProjectRoots, workstreams]);

  useEffect(() => {
    if (!storageReady) return;
    let cancelled = false;
    const client = new AgentTempoCoreClient();

    const applyCoreState = (core: CoreState) => {
      if (cancelled) return;
      const slices = coreToPageSlices(core);
      // Core is the source of truth after migration. Keep the legacy browser
      // mirror aligned before React can persist an older tab-local layout.
      writeLegacyRollback(OVERVIEW_PROJECT_ORDER_KEY, JSON.stringify(slices.overviewProjectOrderIds));
      writeLegacyRollback(OVERVIEW_PROJECT_LANES_KEY, JSON.stringify(slices.overviewProjectLanes));
      coreStateRef.current = core;
      setWorkstreams(slices.workstreams.map((item) => ({ ...item, status: "focus", badge: "No sessions linked" })));
      setAssignments(slices.assignments);
      setTimelineTasks(slices.timelineTasks);
      setWorkstreamProjectRoots(slices.workstreamProjectRoots);
      setUnreadThreadIds(slices.unreadThreadIds);
      promotedUnreadThreadIds.current = new Set(Object.keys(slices.unreadThreadIds));
      setHiddenThreads(slices.hiddenThreads);
      setArchivedThreads(slices.archivedThreads ?? {});
      setHiddenWorkstreamIds(slices.hiddenWorkstreamIds);
      setNotificationMode(slices.notificationMode);
      setNotificationVolume(slices.notificationVolume);
      setSentMessageSound(slices.sentMessageSound);
      autoRouteKnownThreadIds.current = new Set(slices.autoRouteKnownThreadIds);
      autoRouteBaselineExists.current = slices.autoRouteKnownThreadIds.length > 0;
      setOverviewPinnedWorkstreamIds(slices.overviewPinnedWorkstreamIds);
      setOverviewSelectedThreadIds(slices.overviewSelectedThreadIds);
      setOverviewDismissedThreadIds(slices.overviewDismissedThreadIds);
      overviewDismissedThreadIdsRef.current = { ...slices.overviewDismissedThreadIds };
      setOverviewProjectOrderIds(slices.overviewProjectOrderIds);
      setOverviewHiddenWorkstreamIds(slices.overviewHiddenWorkstreamIds);
      setOverviewProjectLanes(slices.overviewProjectLanes as Record<string, OverviewLane>);
      setOverviewManualThreadLinks(slices.overviewManualThreadLinks);
      setOverviewSessionOrderByWorkstream(slices.overviewSessionOrderByWorkstream);
      setOverviewPinnedSessionKeys(slices.overviewPinnedSessionKeys ?? {});
      setOverviewSessionSortByWorkstream(slices.overviewSessionSortByWorkstream);
      setOverviewShelfPinnedWorkstreamIds(slices.overviewShelfPinnedWorkstreamIds);
      setOverviewProjectRailHidden(slices.overviewProjectRailHidden);
      setOverviewSessionRailHidden(slices.overviewSessionRailHidden);
      completionCursors.current = slices.completionCursors;
    };

    // A menu move may arrive while the board is saving. Coalesce revisions
    // and let the existing serialized writer finish its own changes first.
    let refreshTimer: number | undefined;
    const refreshBoard = (revision?: number) => {
      if (cancelled || !coreHydratedRef.current) return;
      if (revision !== undefined && revision <= (coreStateRef.current?.revision ?? -1)) return;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(async () => {
        const writer = coreWriterRef.current;
        if (!writer || cancelled) return;
        await writer.whenIdle();
        if (cancelled || writer.hasUnsavedChanges) return;
        if (revision !== undefined && revision <= (coreStateRef.current?.revision ?? -1)) return;
        try {
          const next = await client.getState();
          if (cancelled || client.recoveredFromBackup) return;
          if (writer.acceptRemote(next)) applyCoreState(next);
          else if (writer.hasUnsavedChanges) refreshBoard(next.revision);
        } catch {
          // A reconnect sends another refresh, including the new write token.
        }
      }, 100);
    };
    refreshBoardRef.current = refreshBoard;
    void (async () => {
      try {
        const legacy = collectLegacyLocalState(window.localStorage);
        let core = await client.getState();
        coreClientRef.current = client;
        if (core.revision === 0 && !core.migration && hasLegacyLocalState(legacy)) {
          core = (await client.importLegacy(legacy)).state;
        }
        if (core.revision === 0 && !core.migration && !hasLegacyLocalState(legacy)) {
          const initial = pageSlicesToCore({
            workstreams: initialWorkstreams,
            assignments: {},
            timelineTasks: [],
            workstreamProjectRoots: {},
            unreadThreadIds: {},
            completionCursors: {},
            hiddenThreads: {},
            hiddenWorkstreamIds: [],
            autoRouteKnownThreadIds: [],
            overviewManualThreadLinks: {},
            overviewPinnedWorkstreamIds: [],
            overviewSelectedThreadIds: {},
            overviewDismissedThreadIds: {},
            overviewProjectOrderIds: [],
            overviewHiddenWorkstreamIds: [],
            overviewProjectLanes: {},
            overviewSessionOrderByWorkstream: {},
            overviewProjectRailHidden: false,
            overviewSessionRailHidden: false,
            notificationMode: "balanced",
            notificationVolume: 0,
            sentMessageSound: false,
            pendingSessionIntent: null,
          });
          core = await client.replace({ ...core, ...initial }, crypto.randomUUID());
        }
        if (cancelled) return;
        applyCoreState(core);
        setRecoveredBackup(Boolean(client.recoveredFromBackup));
        setSaveStatus("saved");
        coreWriterRef.current = new CoreStateWriter(
          client,
          (saved) => {
            if (cancelled) return;
            coreStateRef.current = saved;
            completionCursors.current = saved.attention.completionCursors;
            setUnreadThreadIds(current => JSON.stringify(current) === JSON.stringify(saved.attention.unreadSince)
              ? current : saved.attention.unreadSince);
          },
          // The writer rebases this tab's pending field-level changes onto the
          // newer Core copy. Do not reset React state here or that retry would
          // erase the interaction which caused the conflict.
          () => { if (!cancelled) setMergedRemoteChanges(true); },
          () => undefined,
          core,
          (status) => { if (!cancelled) setSaveStatus(status); },
        );
        // React applies the many Core-backed state setters as one later render.
        // Do not arm writes until that rendered state is byte-for-byte equal to
        // the Core document we just loaded. Otherwise a fresh browser can save
        // its empty defaults over the durable Project layout during startup.
        // Old tabs may still have an uncompleted discovery intent. Retire it
        // consistently in the hydration target as well as in the UI state.
        coreHydrationTargetRef.current = { ...core, pendingSessionIntent: null };
        setCoreHydrationPending(true);
      } catch {
        if (!cancelled) setSaveStatus("unavailable");
      } finally {
        if (!cancelled) setPersistenceReady(true);
      }
    })();
    return () => { cancelled = true; window.clearTimeout(refreshTimer); coreWriterRef.current?.dispose(); };
  }, [storageReady, coreLoadAttempt]);

  useEffect(() => {
    if (!storageReady || saveStatus !== "unavailable") return;
    // A brief local-service restart should recover without another user task.
    const retry = () => { setSaveStatus("loading"); setCoreLoadAttempt((attempt) => attempt + 1); };
    const timer = window.setTimeout(retry, Math.min(1_500 * 2 ** Math.min(coreLoadAttempt, 3), 12_000));
    window.addEventListener("online", retry);
    return () => { window.clearTimeout(timer); window.removeEventListener("online", retry); };
  }, [storageReady, saveStatus, coreLoadAttempt]);

  const openUnreadInDesktop = useEffectEvent((url: string) => {
    const bridge = (window as Window & {
      webkit?: { messageHandlers?: { openUnread?: { postMessage: (data: object) => void } } };
    }).webkit?.messageHandlers?.openUnread;
    if (!bridge || !coreHydrated) return false;
    const match = /^codex:\/\/threads\/([^/?#]+)/i.exec(url);
    if (!match) return false;
    const id = decodeURIComponent(match[1]);
    const since = unreadThreadIds[id];
    if (!since) return false;
    const completed = threadById.get(id)?.latestTaskCompletedAt || completionCursors.current[id] || 0;
    bridge.postMessage({ url, since, completed });
    return true;
  });
  useEffect(() => installCodexNavigation(document, (url) => openUnreadInDesktop(url)), []);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!coreWriterRef.current?.hasUnsavedChanges) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const retry = () => coreWriterRef.current?.retry();
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("online", retry);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("online", retry);
    };
  }, []);

  useEffect(() => {
    const target = coreHydrationTargetRef.current;
    if (!coreHydrationPending || !target || !coreWriterRef.current) return;
    const snapshot = pageSlicesToCore({
      workstreams: workstreams.map(({ id, title, subtitle }) => ({ id, title, subtitle })),
      assignments,
      timelineTasks,
      workstreamProjectRoots,
      unreadThreadIds,
      completionCursors: completionCursors.current,
      hiddenThreads,
      archivedThreads,
      hiddenWorkstreamIds,
      autoRouteKnownThreadIds: [...autoRouteKnownThreadIds.current],
      overviewManualThreadLinks,
      overviewPinnedWorkstreamIds,
      overviewSelectedThreadIds,
      overviewDismissedThreadIds,
      overviewProjectOrderIds,
      overviewHiddenWorkstreamIds,
      overviewProjectLanes,
      overviewSessionOrderByWorkstream,
      overviewPinnedSessionKeys,
      overviewSessionSortByWorkstream,
      overviewShelfPinnedWorkstreamIds,
      overviewCabinetWorkstreamIds: coreStateRef.current?.overview.cabinetWorkstreamIds,
      overviewProjectRailHidden,
      overviewSessionRailHidden,
      notificationMode,
      notificationVolume,
      sentMessageSound,
      pendingSessionIntent: null,
    });
    const renderedState = { ...target, ...snapshot };
    if (!hasSameCoreContent(target, renderedState)) return;
    coreHydrationTargetRef.current = null;
    coreHydratedRef.current = true;
    setCoreHydrated(true);
    setCoreHydrationPending(false);
    refreshBoardRef.current();
  }, [archivedThreads, assignments, coreHydrationPending, hiddenThreads, hiddenWorkstreamIds, notificationMode, notificationVolume, overviewDismissedThreadIds, overviewHiddenWorkstreamIds, overviewManualThreadLinks, overviewPinnedWorkstreamIds, overviewProjectLanes, overviewProjectOrderIds, overviewProjectRailHidden, overviewSelectedThreadIds, overviewSessionOrderByWorkstream, overviewPinnedSessionKeys, overviewSessionSortByWorkstream, overviewShelfPinnedWorkstreamIds, overviewSessionRailHidden, sentMessageSound, timelineTasks, unreadThreadIds, workstreamProjectRoots, workstreams]);

  useEffect(() => {
    if (!coreHydrated || !coreStateRef.current || !coreWriterRef.current) return;
    const snapshot = pageSlicesToCore({
      workstreams: workstreams.map(({ id, title, subtitle }) => ({ id, title, subtitle })),
      assignments,
      timelineTasks,
      workstreamProjectRoots,
      unreadThreadIds,
      completionCursors: completionCursors.current,
      hiddenThreads,
      archivedThreads,
      hiddenWorkstreamIds,
      autoRouteKnownThreadIds: [...autoRouteKnownThreadIds.current],
      overviewManualThreadLinks,
      overviewPinnedWorkstreamIds,
      overviewSelectedThreadIds,
      overviewDismissedThreadIds,
      overviewProjectOrderIds,
      overviewHiddenWorkstreamIds,
      overviewProjectLanes,
      overviewSessionOrderByWorkstream,
      overviewPinnedSessionKeys,
      overviewSessionSortByWorkstream,
      overviewShelfPinnedWorkstreamIds,
      overviewCabinetWorkstreamIds: coreStateRef.current?.overview.cabinetWorkstreamIds,
      overviewProjectRailHidden,
      overviewSessionRailHidden,
      notificationMode,
      notificationVolume,
      sentMessageSound,
      pendingSessionIntent: null,
    });
    coreWriterRef.current.queue({ ...coreStateRef.current, ...snapshot });
  }, [archivedThreads, assignments, coreHydrated, durableRefVersion, hiddenThreads, hiddenWorkstreamIds, notificationMode, notificationVolume, overviewDismissedThreadIds, overviewHiddenWorkstreamIds, overviewManualThreadLinks, overviewPinnedWorkstreamIds, overviewProjectLanes, overviewProjectOrderIds, overviewProjectRailHidden, overviewSelectedThreadIds, overviewSessionOrderByWorkstream, overviewPinnedSessionKeys, overviewSessionSortByWorkstream, overviewShelfPinnedWorkstreamIds, overviewSessionRailHidden, sentMessageSound, timelineTasks, unreadThreadIds, workstreamProjectRoots, workstreams]);

  useEffect(() => {
    if (!persistenceReady) return;
    const reconcileOrder = window.setTimeout(() => {
      setOverviewSessionOrderByWorkstream((currentOrder) => {
        const nextOrder = reconcileSessionOrderByWorkstream(
          currentOrder,
          workstreams.map((workstream) => workstream.id),
          threadWorkstreamIdsById,
        );
        return JSON.stringify(nextOrder) === JSON.stringify(currentOrder) ? currentOrder : nextOrder;
      });
    }, 0);
    return () => window.clearTimeout(reconcileOrder);
  }, [persistenceReady, threadWorkstreamIdsById, workstreams]);

  const availabilityKey = JSON.stringify(workstreamProjectRoots);
  useEffect(() => {
    const client = coreClientRef.current;
    if (!coreHydrated || !client) return;
    let stopped = false;
    const refresh = () => { void client.projectAvailability().then((projects) => {
      if (!stopped) setProjectAvailability(projects);
    }).catch(() => { if (!stopped) setProjectAvailability({}); }); };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => { stopped = true; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [coreHydrated, availabilityKey]);



  useEffect(() => {
    document.title = totalUnreadCount > 0
      ? `(${totalUnreadCount > 99 ? "99+" : totalUnreadCount}) ${DEFAULT_DOCUMENT_TITLE}`
      : DEFAULT_DOCUMENT_TITLE;

    const existingIcon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    const originalHref = existingIcon?.getAttribute("href") ?? null;
    const originalType = existingIcon?.getAttribute("type") ?? null;
    const icon = existingIcon ?? document.createElement("link");
    const createdIcon = !existingIcon;
    if (totalUnreadCount > 0) {
      icon.rel = "icon";
      icon.type = "image/svg+xml";
      icon.href = unreadFaviconHref();
      if (createdIcon) document.head.appendChild(icon);
    }

    return () => {
      document.title = DEFAULT_DOCUMENT_TITLE;
      if (createdIcon) icon.remove();
      else {
        if (originalHref) icon.setAttribute("href", originalHref);
        else icon.removeAttribute("href");
        if (originalType) icon.setAttribute("type", originalType);
        else icon.removeAttribute("type");
      }
    };
  }, [totalUnreadCount]);

  useEffect(() => {
    if (!overviewOpen) return;
    const frame = window.requestAnimationFrame(() => {
      if (!controlCenterRef.current) return;
      controlCenterRef.current.scrollTop = 0;
      controlCenterRef.current.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [overviewOpen]);


  // Keep the carrying gesture continuous. Scroll the pane near its edge,
  // rather than making the user hunt for a narrow scrollbar while carrying a card.
  const studioDragging = Boolean(overviewDraggingWorkstreamId || overviewDraggingSession || draggingThreadId);
  const cancelStudioDrag = useEffectEvent(() => { finishStudioProjectDrag(); finishOverviewSessionDrag(); finishThreadDrag(); });
  useEffect(() => {
    if (!studioDragging) return;
    let frame = 0;
    let point: { x: number; y: number } | null = null;
    const track = (event: MouseEvent) => { point = { x: event.clientX, y: event.clientY }; };
    const scroll = () => {
      if (point) {
        const target = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>(".studio-shelf-sessions, .studio-inline-sessions, .studio-sheet-list, .overview-board, .overview-project-list, .overview-session-rail-list");
        if (target) {
          const rect = target.getBoundingClientRect();
          const top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, window.innerHeight);
          const speed = point.y < top + 56 ? -Math.ceil((top + 56 - point.y) / 5)
            : point.y > bottom - 56 ? Math.ceil((point.y - bottom + 56) / 5) : 0;
          const before = target.scrollTop;
          target.scrollTop += Math.max(-14, Math.min(14, speed));
          if (target.scrollTop !== before) sessionPointerLocateRef.current?.();
        }
      }
      frame = window.requestAnimationFrame(scroll);
    };
    const cancel = (event: KeyboardEvent) => { if (event.key === "Escape") cancelStudioDrag(); };
    document.addEventListener("dragover", track);
    document.addEventListener("pointermove", track);
    document.addEventListener("keydown", cancel);
    frame = window.requestAnimationFrame(scroll);
    return () => { document.removeEventListener("dragover", track); document.removeEventListener("pointermove", track); document.removeEventListener("keydown", cancel); window.cancelAnimationFrame(frame); };
  }, [studioDragging]);

  useLayoutEffect(() => {
    const before = boardMoveRects.current;
    boardMoveRects.current = null;
    if (!before || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const moves = Array.from(controlCenterRef.current?.querySelectorAll<HTMLElement>(".focus-zone-grid > .studio-project-slot") ?? [])
      .map((card) => ({ card, previous: before.get(card.dataset.overviewWorkstreamId!), next: card.getBoundingClientRect() }));
    // Read all geometry before animating. Only presentation moves; stored order is final already.
    for (const { card, previous, next } of moves) {
      if (!previous || (previous.left === next.left && previous.top === next.top)) continue;
      card.animate([
        { transform: `translate(${previous.left - next.left}px, ${previous.top - next.top}px)` },
        { transform: "translate(0, 0)" },
      ], { duration: 180, easing: "cubic-bezier(.2,.75,.3,1)" });
    }
  }, [overviewProjectOrderIds, overviewProjectLanes]);


  useEffect(() => {
    if (!studioArrivalId) return;
    const frame = window.requestAnimationFrame(() => {
      const card = controlCenterRef.current?.querySelector<HTMLElement>(`[data-overview-workstream-id="${CSS.escape(studioArrivalId)}"]`);
      card?.scrollIntoView({ behavior: "instant", block: "nearest" });
      card?.querySelector<HTMLElement>(".studio-project-grip")?.focus({ preventScroll: true });
    });
    const timer = window.setTimeout(() => setStudioArrivalId(null), 1600);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [studioArrivalId]);

  useEffect(() => () => projectLocateCleanup.current?.(), []);

  function closeProjectTray(restoreFocus = true) {
    setProjectTrayOpen(false);
    setShelfOpenId(null);
    if (restoreFocus) projectTrayToggle.current?.focus({ preventScroll: true });
  }

  useBoardMasonry(controlCenterRef, "#overview-focus-projects", [overviewOpen]);

  const dismissProjectTray = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector(".studio-project-find[open]")) closeProjectTray();
  });

  useEffect(() => {
    if (!projectTrayOpen) return;
    const onKeyDown = (event: KeyboardEvent) => dismissProjectTray(event);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [projectTrayOpen]);

  function locateProjectInOverview(id: string) {
    projectLocateCleanup.current?.();
    setProjectTrayOpen(overviewHiddenWorkstreamIds.includes(id) || overviewProjectLanes[id] === "onDeck");
    let frame = 0;
    let animation: Animation | null = null;
    let target: HTMLElement | null = null;
    let previousTabIndex: string | null = null;
    let focusPrepared = false;
    const cleanup = () => {
      cancelAnimationFrame(frame); animation?.cancel(); target?.classList.remove("studio-project-located");
      if (target && focusPrepared) {
        if (previousTabIndex === null) target.removeAttribute("tabindex");
        else target.setAttribute("tabindex",previousTabIndex);
        focusPrepared = false;
      }
    };
    projectLocateCleanup.current = cleanup;
    frame = requestAnimationFrame(() => {
      const folder = controlCenterRef.current?.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(id)}"]`);
      const slot = controlCenterRef.current?.querySelector<HTMLElement>(`.studio-project-slot[data-overview-workstream-id="${CSS.escape(id)}"]`);
      target = folder ?? slot?.querySelector<HTMLElement>(".project-cluster") ?? null;
      if (!target) { setStudioNotice({text:"This project is no longer available."}); return; }
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({behavior:reduced ? "instant" : "smooth",block:folder ? "nearest" : "center",inline:folder ? "center" : "nearest"});
      let previous = target.getBoundingClientRect();
      const start = performance.now();
      let stableSince = start;
      const settle = (now: number) => {
        if (!target?.isConnected) return;
        const next = target.getBoundingClientRect();
        if (Math.abs(next.left-previous.left)>.5 || Math.abs(next.top-previous.top)>.5) stableSince=now;
        previous=next;
        if ((now-stableSince<100 || now-start<120) && now-start<1600) { frame=requestAnimationFrame(settle); return; }
        // Focus the located group so Tab continues inside it, with one highlight for the whole project.
        previousTabIndex = target.getAttribute("tabindex");
        focusPrepared = true;
        target.tabIndex = -1;
        target.focus({preventScroll:true});
        target.classList.add("studio-project-located");
        const color=getComputedStyle(target).getPropertyValue("--blue").trim() || "#356eaf";
        const surface=getComputedStyle(target).backgroundColor;
        const locatedSurface=`color-mix(in srgb,${color} 15%,${surface})`;
        setStudioNotice({ text: `Located ${displayWorkstreams.find((project) => project.id === id)?.title ?? "project"}` });
        const ringOffset = folder ? "-2px" : "4px";
        const fadedOffset = folder ? "-2px" : reduced ? "4px" : "6px";
        animation=target.animate([
          {outlineColor:"transparent",outlineOffset:fadedOffset,backgroundColor:surface,offset:0},
          {outlineColor:color,outlineOffset:ringOffset,backgroundColor:locatedSurface,offset:.12},
          {outlineColor:color,outlineOffset:ringOffset,backgroundColor:locatedSurface,offset:.55},
          {outlineColor:"transparent",outlineOffset:fadedOffset,backgroundColor:surface,offset:1},
        ],{duration:3200,easing:"ease-out"});
        animation.onfinish=cleanup;
      };
      frame=requestAnimationFrame(settle);
    });
  }

  function openStudioProject(id: string, trigger: HTMLElement, mode: "sessions" | "move" = "sessions") {
    const card = trigger.closest<HTMLElement>(".project-cluster") ?? trigger;
    const { left, top, width, height } = card.getBoundingClientRect();
    setStudioProject({ id, anchor: { left, top, width, height }, mode });
    setStudioSessionFilter("all");
    setStudioSessionSort("recent");
    const lane = overviewProjectLanes[id] ?? "focus";
    setStudioMoveLane(lane);
    setStudioMoveIndex(Math.max(0, overviewProjectGroups.filter((group) => group.lane === lane).findIndex((group) => group.workstream.id === id)));
  }

  function closeStudioProject() { setStudioProject(null); finishOverviewSessionDrag(); }

  function finishStudioProjectDrag() {
    window.clearTimeout(projectPreviewTimer.current);
    projectPointerIdRef.current = null;
    setProjectOrderPreview(null);
    projectPointer.cancel();
    settleProjectCollapses();
    setOverviewDraggingWorkstreamId(null);
    setStudioDropMarker(null);
  }

  function rememberBoardGeometry() {
    boardMoveRects.current = new Map(Array.from(controlCenterRef.current?.querySelectorAll<HTMLElement>(".focus-zone-grid > .studio-project-slot") ?? [])
      .map((card) => { const rect = card.getBoundingClientRect(); return [card.dataset.overviewWorkstreamId!, { left: rect.left, top: rect.top }]; }));
  }

  function storeShelfProject(id: string) {
    rememberBoardGeometry();
    if (!overviewBoardWorkstreamIds.has(id)) pinOverviewWorkstream(id);
    moveOverviewWorkstreamToSlot(id, "onDeck", 0, `Stored ${workstreams.find((item) => item.id === id)?.title ?? "project"}`);
    setShelfOpenId(null);
  }

  function restoreShelfProject(id: string) {
    rememberBoardGeometry();
    pinOverviewWorkstream(id);
    moveOverviewWorkstreamToSlot(id, "focus", overviewProjectGroups.filter((group) => group.lane === "focus" && group.workstream.id !== id).length,
      `Returned ${workstreams.find((item) => item.id === id)?.title ?? "project"} to the workspace`);
    setShelfOpenId(null);
    setStudioArrivalId(id);
  }

  const projectPointer = useProjectPointerDrag({
    onStart: (id) => {
      projectLocateCleanup.current?.();
      projectLocateCleanup.current = null;
      projectPointerIdRef.current = id;
      setOverviewDraggingWorkstreamId(id);
      setExpandedProjects({});
      setShelfOpenId(null);
    },
    onLeaveShelf: () => closeProjectTray(false),
    onTarget: (index) => {
      window.clearTimeout(projectPreviewTimer.current);
      if (index === null) { setProjectOrderPreview(null); return; }
      // Dwell affects only presentation. A fast release uses the final hit test.
      projectPreviewTimer.current = window.setTimeout(() => {
        const dragged = projectPointerIdRef.current;
        if (!dragged) return;
        const lane = focusLaneOrderRef.current.filter((id) => id !== dragged);
        lane.splice(index, 0, dragged);
        if (lane.every((id, i) => focusLaneOrderRef.current[i] === id)) return;
        setProjectOrderPreview([...lane, ...projectOrderRef.current.filter((id) => !lane.includes(id))]);
      }, 65);
    },
    onDrop: (id, destination) => {
      window.clearTimeout(projectPreviewTimer.current);
      if (destination.kind === "shelf") { storeShelfProject(id); return; }
      if (destination.index < 0) return;
      if (destination.fromShelf) pinOverviewWorkstream(id);
      else if (!projectOrderPreview && focusLaneOrderRef.current.indexOf(id) === destination.index) return;
      moveOverviewWorkstreamToSlot(id, "focus", destination.index);
    },
    onFinish: finishStudioProjectDrag,
  });

  function openOverview() {
    const defaultPinnedProjectIds = displayWorkstreams
      .filter((workstream) => !overviewHiddenWorkstreamIds.includes(workstream.id)
        && overviewActiveThreads.some((thread) => threadWorkstreamIdsById.get(thread.id)?.has(workstream.id)))
      .map((workstream) => workstream.id);
    setOverviewPinnedWorkstreamIds((ids) => [...new Set([...ids, ...defaultPinnedProjectIds])]);
    setOverviewProjectOrderIds((ids) => [...new Set([...ids, ...defaultPinnedProjectIds])]);
    setOverviewOpen(true);
  }

  function closeOverview() {
    closeProjectTray(false);
    setOverviewOpen(false);
    setOverviewPinnedThreadIds({});
    setOverviewDraggingWorkstreamId(null);
  }

  useEffect(() => {
    if (!locateSessionRequest || selected !== locateSessionRequest.workstreamId) return;
    let highlightTimer: number | undefined;
    let pulseTimer: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      const candidates = Array.from(mainPanelRef.current?.querySelectorAll<HTMLElement>("[data-thread-id]") ?? []);
      const matching = candidates.filter((element) => element.dataset.threadId === locateSessionRequest.threadId);
      const target = matching.find((element) => !element.classList.contains("in-completed-task")) ?? matching[0];
      if (!target) return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      const highlightDelay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 140;
      highlightTimer = window.setTimeout(() => {
        target.classList.remove("locate-unread-pulse", "locate-running-pulse");
        void target.offsetWidth;
        const pulseClass = locateSessionRequest.tone === "unread" ? "locate-unread-pulse" : "locate-running-pulse";
        target.classList.add(pulseClass);
        pulseTimer = window.setTimeout(() => target.classList.remove(pulseClass), 1_250);
      }, highlightDelay);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (highlightTimer) window.clearTimeout(highlightTimer);
      if (pulseTimer) window.clearTimeout(pulseTimer);
    };
  }, [locateSessionRequest, selected]);


  useEffect(() => {
    if (!persistenceReady || (coreClientRef.current && !coreHydrated) || !codexProjectsAuthoritative || liveThreads.length === 0) return;
    const nextSignals = Object.fromEntries(liveThreads.map((thread) => [thread.id, {
      state: thread.state,
      nativeActivityAt: thread.nativeActivityAt ?? 0,
      latestUserMessageAt: thread.latestUserMessageAt ?? 0,
      latestTaskStartedAt: thread.latestTaskStartedAt ?? 0,
      latestTaskCompletedAt: thread.latestTaskCompletedAt ?? 0,
    }])) as Record<string, AutoPromotionSignal>;
    // Manual reminders change attention, not Agent activity or board placement.
    for (const [threadId, since] of Object.entries(unreadThreadIds)) {
      if (since !== completionCursors.current[threadId]) promotedUnreadThreadIds.current.add(threadId);
    }
    const unreadIds = new Set(Object.keys(unreadThreadIds));
    for (const threadId of promotedUnreadThreadIds.current) {
      if (!unreadIds.has(threadId)) promotedUnreadThreadIds.current.delete(threadId);
    }

    let candidateThreads: LiveCodexThread[] = [];
    const freshTurnIds = new Set<string>();
    if (!autoPromotionRunInitialized.current) {
      autoPromotionRunInitialized.current = true;
      autoPromotionBaselineAt.current = Date.now();
      previousAutoPromotionSignals.current = nextSignals;
      promotedUnreadThreadIds.current = unreadIds;
      // A page load, reload, or hot reload is a read-only baseline. It may
      // refresh status, but it must never restore removed Sessions or move an
      // On Deck Project into Focus merely because work was already active.
      const knownCount = autoRouteKnownThreadIds.current.size;
      liveThreads.forEach((thread) => autoRouteKnownThreadIds.current.add(thread.id));
      autoRouteBaselineExists.current = true;
      if (autoRouteKnownThreadIds.current.size !== knownCount) {
        writeLegacyRollback(AUTO_ROUTE_KNOWN_THREADS_KEY, JSON.stringify([...autoRouteKnownThreadIds.current]));
        setDurableRefVersion((version) => version + 1);
      }
    } else {
      const newThreads = liveThreads.filter((thread) => !autoRouteKnownThreadIds.current.has(thread.id));
      newlyDiscoveredThreadIds.current = new Set(newThreads.filter((thread) => hasActivityAfterBaseline(
        thread.latestUserMessageAt ?? 0,
        thread.latestTaskStartedAt ?? 0,
        thread.latestTaskCompletedAt ?? 0,
        autoPromotionBaselineAt.current,
        thread.nativeActivityAt ?? 0,
      )).map((thread) => thread.id));
      if (newThreads.length > 0) {
        newThreads.forEach((thread) => autoRouteKnownThreadIds.current.add(thread.id));
        writeLegacyRollback(AUTO_ROUTE_KNOWN_THREADS_KEY, JSON.stringify([...autoRouteKnownThreadIds.current]));
        setDurableRefVersion((version) => version + 1);
      }
      candidateThreads = currentLiveThreads.filter((thread) => {
        const previous = previousAutoPromotionSignals.current[thread.id];
        const activeNow = thread.state === "running" || thread.state === "waiting";
        const enteredActiveState = activeNow && Boolean(previous)
          && previous?.state !== "running" && previous?.state !== "waiting";
        const newerTurn = Boolean(previous) && (
          (thread.latestUserMessageAt ?? 0) > previous.latestUserMessageAt
          || (thread.latestTaskStartedAt ?? 0) > previous.latestTaskStartedAt
          || (thread.nativeActivityAt ?? 0) > previous.nativeActivityAt
        );
        const newlyObservedRecentActivity = newlyDiscoveredThreadIds.current.has(thread.id);
        if (hasFreshTurn(nextSignals[thread.id], previous, autoPromotionBaselineAt.current)
          || (thread.state === "waiting" && previous?.state === "running" && hasActivityAfterBaseline(
            thread.latestUserMessageAt ?? 0, thread.latestTaskStartedAt ?? 0, 0, autoPromotionBaselineAt.current,
            thread.nativeActivityAt ?? 0,
          ))) freshTurnIds.add(thread.id);
        const newlyUnread = unreadIds.has(thread.id) && !promotedUnreadThreadIds.current.has(thread.id);
        // Scan corrections can change state or fill missing timestamps for an
        // old turn. Every promotion needs dated activity from this page run.
        if (!hasActivityAfterBaseline(
          thread.latestUserMessageAt ?? 0, thread.latestTaskStartedAt ?? 0,
          thread.latestTaskCompletedAt ?? 0, autoPromotionBaselineAt.current,
          thread.nativeActivityAt ?? 0,
        )) return false;
        return pendingAutoPromotionThreadIds.current.has(thread.id)
          || newlyObservedRecentActivity
          || enteredActiveState
          || newerTurn
          || newlyUnread;
      });
      previousAutoPromotionSignals.current = nextSignals;
    }

    if (candidateThreads.length === 0) return;
    const routed = candidateThreads
      .map((thread) => {
        const workstreamId = promotionProjectRef.current(thread);
        if (!workstreamId) {
          pendingAutoPromotionThreadIds.current.add(thread.id);
          return null;
        }
        pendingAutoPromotionThreadIds.current.delete(thread.id);
        if (unreadIds.has(thread.id)) promotedUnreadThreadIds.current.add(thread.id);
        const key = overviewThreadSelectionKey(workstreamId, thread.id);
        // A fresh turn may restore a dismissed project copy. A global hide and
        // a removal currently being saved remain explicit user choices.
        if (hiddenThreads[thread.id] || overviewDismissalSaving[key]) return null;
        if (overviewDismissedThreadIdsRef.current[key] && !freshTurnIds.has(thread.id)) return null;
        return { thread, workstreamId };
      })
      .filter((item): item is { thread: LiveCodexThread; workstreamId: string } => Boolean(item))
      .sort((a, b) => (b.thread.recencyAt ?? 0) - (a.thread.recencyAt ?? 0));
    if (routed.length === 0) return;

    window.setTimeout(() => { void (async () => {
      for (const { thread, workstreamId } of routed) {
        // Placement may have changed while this deferred promotion was queued.
        if (promotionProjectRef.current(thread) !== workstreamId) continue;
        const key = overviewThreadSelectionKey(workstreamId, thread.id);
        if (!overviewDismissedThreadIdsRef.current[key]) continue;
        const removalVersion = overviewRemovalVersionRef.current[key] ?? 0;
        try {
          if (!coreHydrated || !coreClientRef.current) continue;
          await persistOverviewDismissal(workstreamId, thread.id, false);
          if ((overviewRemovalVersionRef.current[key] ?? 0) !== removalVersion) {
            await persistOverviewDismissal(workstreamId, thread.id, true);
            continue;
          }
          const next = { ...overviewDismissedThreadIdsRef.current };
          delete next[key];
          overviewDismissedThreadIdsRef.current = next;
          setOverviewDismissedThreadIds((items) => {
            const updated = { ...items };
            delete updated[key];
            return updated;
          });
        } catch {
          setSessionLinkNotice("Could not restore an active Session. Please try adding it again.");
        }
      }
      // A removal can arrive after routing but before this deferred update.
      const allowedRoutes = routed.filter(({ thread, workstreamId }) =>
        promotionProjectRef.current(thread) === workstreamId
        && isSessionAutoPromotionAllowed(workstreamId, thread.id, overviewDismissedThreadIdsRef.current, hiddenThreads));
      if (allowedRoutes.length === 0) return;
      const promotedWorkstreamIds = [...new Set(allowedRoutes.map((item) => item.workstreamId))];
      setOverviewManualThreadLinks((links) => {
        let changed = false;
        const next = { ...links };
        for (const { thread, workstreamId } of allowedRoutes) {
          const workstreamIds = next[thread.id] ?? [];
          if (workstreamIds.includes(workstreamId)) continue;
          next[thread.id] = [...workstreamIds, workstreamId];
          changed = true;
        }
        return changed ? next : links;
      });
      setOverviewSelectedThreadIds((items) => ({
        ...items,
        ...Object.fromEntries(allowedRoutes.map(({ thread, workstreamId }) => [overviewThreadSelectionKey(workstreamId, thread.id), true])),
      }));
      setHiddenThreads((items) => {
        const next = { ...items };
        let changed = false;
        for (const { thread } of allowedRoutes) {
          if (!next[thread.id]) continue;
          delete next[thread.id];
          changed = true;
        }
        return changed ? next : items;
      });
      setOverviewHiddenWorkstreamIds((ids) => ids.filter((id) => !promotedWorkstreamIds.includes(id)));
      setOverviewPinnedWorkstreamIds((ids) => [...new Set([...ids, ...promotedWorkstreamIds])]);
      setOverviewProjectLanes((lanes) => ({
        ...lanes,
        ...Object.fromEntries(promotedWorkstreamIds.map((id) => [id, "focus"])),
      }));
      setOverviewProjectOrderIds((ids) => appendActivatedProjects(
        ids, workstreams.map((item) => item.id), promotedWorkstreamIds,
        overviewProjectLanes, overviewHiddenWorkstreamIds,
      ));
      setOverviewSessionOrderByWorkstream((orders) => {
        const next = { ...orders };
        for (const workstreamId of promotedWorkstreamIds) {
          const promotedThreadIds = allowedRoutes.filter((item) => item.workstreamId === workstreamId).map((item) => item.thread.id);
          next[workstreamId] = [...new Set([...(next[workstreamId] ?? []), ...promotedThreadIds])];
        }
        return next;
      });
    })(); }, 0);
  }, [assignments, codexProjects, codexProjectsAuthoritative, coreHydrated, currentLiveThreads, hiddenThreads, liveThreads, overviewDismissalSaving, overviewHiddenWorkstreamIds, overviewProjectLanes, persistenceReady, threadWorkstreamIdsById, unreadThreadIds, workstreamProjectRoots, workstreams]);

  useEffect(() => {
    if (!coreHydrated) return;
    const links = [...threadWorkstreamIdsById].filter(([id]) => !archivedThreads[id]).flatMap(([threadId, workstreamIds]) => [...workstreamIds].flatMap((workstreamId) => {
      const workstream = workstreams.find((item) => item.id === workstreamId);
      return workstream ? [{ threadId, workstreamId, workstreamTitle: workstream.title }] : [];
    }));
    void fetch("http://127.0.0.1:4319/api/alert-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: notificationMode,
        currentWorkstreamId: current?.id ?? null,
        links,
      }),
    }).catch(() => {
      // The visible connection state already reports an unavailable local Adapter.
    });
  }, [adapterRecovery, archivedThreads, coreHydrated, current?.id, notificationMode, notificationVolume, sentMessageSound, threadWorkstreamIdsById, workstreams]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setNotificationPermission("Notification" in window ? window.Notification.permission : "unsupported");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const refreshLiveCodex = useCallback(async (showLoading = false, activeFirst = false, extraRetainedThreadId?: string) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    if (showLoading) setLiveStatus("loading");
    try {
      const endpoint = new URL("http://127.0.0.1:4319/api/codex-sessions");
      if (activeFirst) endpoint.searchParams.set("priority", "active");
      if (extraRetainedThreadId) endpoint.searchParams.append("retain", extraRetainedThreadId);
      for (const threadId of threadWorkstreamIdsById.keys()) endpoint.searchParams.append("retain", threadId);
      const response = await fetch(endpoint, { cache: "no-store" });
      if (!response.ok) throw new Error(`Adapter returned ${response.status}`);
      const result = await response.json();
      // Keep the adapter response out of React's queued updates and preserve
      // derived indexes across refreshes with identical session data.
      const refreshed = Array.isArray(result.threads) ? (result.threads as LiveCodexThread[]).map(boardThread) : [];
      const projects: CodexProject[] = Array.isArray(result.projects) ? result.projects : [];
      setLiveThreads((currentThreads) => {
        if (sameJSON(currentThreads, refreshed)) return currentThreads;
        const refreshedIds = new Set(refreshed.map((thread) => thread.id));
        const pendingSearchMatches = currentThreads.filter((thread) => (thread.reason === "Found in conversation search" || thread.pendingCatalogSession) && !refreshedIds.has(thread.id));
        return pendingSearchMatches.length ? [...refreshed, ...pendingSearchMatches] : refreshed;
      });
      setRemoteSources(Array.isArray(result.sources?.remote) ? result.sources.remote : []);
      setCodexProjects((previous) => sameJSON(previous, projects) ? previous : projects);
      setCodexProjectsAuthoritative(result.projectsAuthoritative === true);
      setLiveGeneratedAt(result.generatedAt ?? null);
      setCodexNewProjectRoot(typeof result.config?.newProjectRoot === "string" ? result.config.newProjectRoot : null);
      setLiveStatus("connected");
    } catch {
      setLiveStatus("unavailable");
    } finally {
      refreshInFlight.current = false;
      if (sessionRefreshPending.current) {
        sessionRefreshPending.current = false;
        void refreshLiveCodex();
      }
    }
  }, [threadWorkstreamIdsById]);

  useEffect(() => {
    if (!coreHydrated || !codexProjectsAuthoritative) return;

    // Preserve existing AgentTempo IDs by inferring a missing saved path from
    // the Sessions already attached to that Project. This migrates the user's
    // board choices before Codex becomes the single source of Project truth.
    const effectiveRoots = { ...workstreamProjectRoots };
    for (const workstream of workstreams) {
      if (effectiveRoots[workstream.id]) continue;
      const memberThreads = sessionsByProject.get(workstream.id) ?? [];
      const matches = codexProjects.flatMap((project) => {
        const roots = project.roots?.length ? project.roots : [project.root];
        const score = memberThreads.filter((thread) => roots.some((root) => belongsToProjectRoot(thread, root))).length;
        return score > 0 ? [{ project, score }] : [];
      }).sort((left, right) => right.score - left.score);
      if (matches[0]) effectiveRoots[workstream.id] = matches[0].project.root;
    }

    const synced = reconcileCodexProjects(workstreams, effectiveRoots, codexProjects);
    const activeIds = new Set(synced.activeIds);
    const existingIds = new Set(workstreams.map((item) => item.id));
    const addedIds = synced.activeIds.filter((id) => !existingIds.has(id));
    const sameWorkstreams = JSON.stringify(workstreams.map(({ id, title, subtitle }) => ({ id, title, subtitle })))
      === JSON.stringify(synced.workstreams.map(({ id, title, subtitle }) => ({ id, title, subtitle })));
    const timer = window.setTimeout(() => {
      if (!sameWorkstreams) setWorkstreams(synced.workstreams as Workstream[]);
      if (JSON.stringify(workstreamProjectRoots) !== JSON.stringify(synced.workstreamProjectRoots)) {
        setWorkstreamProjectRoots(synced.workstreamProjectRoots);
      }
      if (synced.retiredIds.length > 0) {
        setAssignments((items) => Object.fromEntries(Object.entries(items).filter(([, workstreamId]) => activeIds.has(workstreamId))));
        setTimelineTasks((tasks) => tasks.filter((task) => activeIds.has(task.workstreamId)));
        setOverviewManualThreadLinks((links) => Object.fromEntries(Object.entries(links).flatMap(([threadId, workstreamIds]) => {
          const retained = workstreamIds.filter((workstreamId) => activeIds.has(workstreamId));
          return retained.length > 0 ? [[threadId, retained]] : [];
        })));
        setOverviewSelectedThreadIds((items) => Object.fromEntries(Object.entries(items).filter(([key]) => activeIds.has(key.slice(0, key.indexOf(":"))))));
        setOverviewDismissedThreadIds((items) => Object.fromEntries(Object.entries(items).filter(([key]) => activeIds.has(key.slice(0, key.indexOf(":"))))));
        setOverviewSessionOrderByWorkstream((items) => Object.fromEntries(Object.entries(items).filter(([workstreamId]) => activeIds.has(workstreamId))));
      }
      setHiddenWorkstreamIds((ids) => ids.filter((id) => activeIds.has(id)));
      setOverviewPinnedWorkstreamIds((ids) => ids.filter((id) => activeIds.has(id)));
      setOverviewProjectOrderIds((ids) => [...ids.filter((id) => activeIds.has(id)), ...synced.activeIds.filter((id) => !ids.includes(id))]);
      setOverviewProjectLanes((lanes) => Object.fromEntries(synced.activeIds.map((id) => [id, lanes[id] ?? "onDeck"])) as Record<string, OverviewLane>);
      setOverviewHiddenWorkstreamIds((ids) => [...new Set([...ids.filter((id) => activeIds.has(id)), ...addedIds])]);
      setSelected((id) => activeIds.has(id) ? id : synced.activeIds[0] ?? id);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [codexProjects, codexProjectsAuthoritative, coreHydrated, sessionsByProject, workstreamProjectRoots, workstreams]);

  const showSystemNotification = useCallback((title: string, body: string, tag: string, threadId?: string) => {
    void fetch("http://127.0.0.1:4319/api/native-alert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, body }),
    }).then((response) => {
      if (!response.ok) throw new Error(`Native alert returned ${response.status}`);
    }).catch(() => {
      if (notificationPermission !== "granted") return;
      const alert = new window.Notification(title, { body, tag, silent: true });
      alert.onclick = () => {
        window.focus();
        if (threadId) openCodexUrl(`codex://threads/${encodeURIComponent(threadId)}`);
        alert.close();
      };
    });
  }, [notificationPermission]);

  // Notifications only. The Rust watcher has already committed both fields.
  useEffect(() => {
    if (!coreHydrated) return;
    const previous = notifiedCompletions.current;
    const cursors = completionCursors.current;
    notifiedCompletions.current = cursors;
    if (!previous || notificationMode !== "immediate") return;
    for (const thread of liveThreads) {
      const at = cursors[thread.id];
      if (!at || at <= (previous[thread.id] ?? 0) || unreadThreadIds[thread.id] !== at || archivedThreads[thread.id]) continue;
      const id = [...(threadWorkstreamIdsById.get(thread.id) ?? [])][0];
      if (!id) continue;
      const title = workstreams.find((item) => item.id === id)?.title ?? "AgentTempo";
      showSystemNotification("Result ready", `${thread.name} · ${title}`, `session-completed-${thread.id}-${at}`, thread.id);
    }
  }, [archivedThreads, coreHydrated, liveThreads, notificationMode, showSystemNotification, threadWorkstreamIdsById, unreadThreadIds, workstreams]);

  useEffect(() => {
    if (liveStatus === "connected") {
      disconnectNotified.current = false;
      return;
    }
    if (liveStatus !== "unavailable" || notificationMode === "quiet") return;
    const timer = window.setTimeout(() => {
      if (disconnectNotified.current) return;
      showSystemNotification("AgentTempo disconnected", "Local Codex status has been unavailable for 30 seconds.", "agenttempo-disconnected");
      disconnectNotified.current = true;
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [liveStatus, notificationMode, showSystemNotification]);

  const onSessionChange = useEffectEvent(() => {
    if (refreshInFlight.current) sessionRefreshPending.current = true;
    else void refreshLiveCodex();
    window.dispatchEvent(new Event("agenttempo-session-change"));
  });

  useEffect(() => {
    const firstRefresh = window.setTimeout(() => void refreshLiveCodex(true), 0);
    return () => window.clearTimeout(firstRefresh);
  }, [refreshLiveCodex]);

  useEffect(() => {
    const tabId = window.crypto.randomUUID();
    const presence = new EventSource(`http://127.0.0.1:4319/api/page-presence?tabId=${tabId}`);
    let reconnecting = false;
    presence.addEventListener("board-revision", (event) => refreshBoardRef.current(Number(event.data)));
    presence.onerror = () => { reconnecting = true; };
    presence.onopen = () => {
      if (reconnecting) {
        refreshBoardRef.current();
        setAdapterRecovery((count) => count + 1);
        onSessionChange();
      }
      reconnecting = false;
    };
    // The adapter owns the shared minute sweep. Only poll independently
    // when the event stream is offline or the adapter missed a sweep.
    let lastSignal = Date.now();
    presence.addEventListener("sessions-changed", () => {
      lastSignal = Date.now();
      onSessionChange();
    });
    const fallback = window.setInterval(() => {
      if (presence.readyState !== EventSource.OPEN || Date.now() - lastSignal > 75_000) onSessionChange();
    }, 60_000);
    return () => {
      presence.close();
      window.clearInterval(fallback);
    };
  }, []);

  // Like a reply un-archiving a mail thread: when you start a new turn in a
  // hidden session (or it asks for you), it returns to the board by itself.
  const hiddenTurnBaseline = useRef<Record<string, { turnAt: number; state: LiveState }>>({});
  useEffect(() => {
    if (!coreHydrated) return;
    const returning: string[] = [];
    for (const thread of liveThreads) {
      if (!archivedThreads[thread.id]) { delete hiddenTurnBaseline.current[thread.id]; continue; }
      const turnAt = Math.max(thread.latestUserMessageAt ?? 0, thread.latestTaskStartedAt ?? 0);
      const baseline = hiddenTurnBaseline.current[thread.id];
      if (!baseline) { hiddenTurnBaseline.current[thread.id] = { turnAt, state: thread.state }; continue; }
      if (turnAt > baseline.turnAt || (thread.state === "waiting" && baseline.state !== "waiting")) returning.push(thread.id);
      else hiddenTurnBaseline.current[thread.id] = { turnAt, state: thread.state };
    }
    if (returning.length === 0) return;
    const timer = window.setTimeout(() => setArchivedThreads((items) => {
      const next = { ...items };
      returning.forEach((id) => { delete next[id]; delete hiddenTurnBaseline.current[id]; });
      return next;
    }), 0);
    return () => window.clearTimeout(timer);
  }, [archivedThreads, coreHydrated, liveThreads]);

  function createWorkstream() {
    const title = newTaskTitle.trim();
    if (!title) return;
    const id = `task-${Date.now()}`;
    setWorkstreams((items) => [...items, {
      id,
      title,
      subtitle: newTaskSubtitle.trim() || "Local workstream",
      status: "focus",
      badge: "No sessions linked",
    }]);
    setOverviewHiddenWorkstreamIds((ids) => ids.filter((workstreamId) => workstreamId !== id));
    setOverviewPinnedWorkstreamIds((ids) => ids.includes(id) ? ids : [...ids, id]);
    setOverviewProjectOrderIds((ids) => ids.includes(id) ? ids : [...ids, id]);
    setOverviewProjectLanes((lanes) => ({ ...lanes, [id]: "focus" }));
    setSelected(id);
    setNewTaskTitle("");
    setNewTaskSubtitle("");
    setNewTaskOpen(false);
  }

  async function requestSystemNotifications() {
    if (!("Notification" in window)) {
      setNotificationPermission("unsupported");
      return;
    }
    const permission = await window.Notification.requestPermission();
    setNotificationPermission(permission);
  }

  function testSystemNotification() {
    showSystemNotification(
      "AgentTempo native alert test",
      "Studio notifications are visual only.",
      `agenttempo-banner-test-${Date.now()}`,
    );
  }

  function setThreadUnread(threadId: string, unread: boolean, unreadSince?: number, completedAt?: number) {
    const client = coreClientRef.current;
    const writer = coreWriterRef.current;
    if (!client || !writer || !coreHydrated) return;
    // Manual toggles use the same completion cursor as native opens.
    const observed = completedAt || completionCursors.current[threadId];
    void writer.mutate(() => client.setThreadUnread(threadId, unread, unreadSince, observed))
      .catch(() => { refreshBoardRef.current(); setSaveStatus("unavailable"); });
  }

  function setOverviewThreadUnread(threadId: string, unread: boolean, unreadSince?: number) {
    if (!unread && overviewOpen) {
      setOverviewPinnedThreadIds((items) => ({ ...items, [threadId]: true }));
    }
    setThreadUnread(threadId, unread, unreadSince, !unread ? liveThreads.find((thread) => thread.id === threadId)?.latestTaskCompletedAt : undefined);
  }

  function pinOverviewWorkstream(workstreamId: string) {
    setOverviewHiddenWorkstreamIds((ids) => ids.filter((id) => id !== workstreamId));
    setOverviewPinnedWorkstreamIds((ids) => ids.includes(workstreamId) ? ids : [...ids, workstreamId]);
    setOverviewProjectOrderIds((ids) => ids.includes(workstreamId) ? ids : [...ids, workstreamId]);
  }

  function removeOverviewWorkstream(workstreamId: string) {
    const wasPinned = overviewPinnedWorkstreamIds.includes(workstreamId);
    setStudioNotice({ text: `Removed ${workstreams.find((item) => item.id === workstreamId)?.title ?? "Project"} from the board`, undo: () => {
      setOverviewHiddenWorkstreamIds((ids) => ids.filter((id) => id !== workstreamId));
      if (wasPinned) setOverviewPinnedWorkstreamIds((ids) => ids.includes(workstreamId) ? ids : [...ids, workstreamId]);
      setStudioNotice({ text: "Project restored" });
    } });
    setOverviewHiddenWorkstreamIds((ids) => ids.includes(workstreamId) ? ids : [...ids, workstreamId]);
    setOverviewPinnedWorkstreamIds((ids) => ids.filter((id) => id !== workstreamId));
  }

  function persistOverviewDismissal(workstreamId: string, threadId: string, dismissed: boolean, showOnBoard = false) {
    const client = coreClientRef.current;
    const writer = coreWriterRef.current;
    if (!client || !writer) return Promise.reject(new Error("Saved session state unavailable"));
    return writer.mutate(() => client.setOverviewDismissal(workstreamId, threadId, dismissed, showOnBoard));
  }

  async function showOverviewSession(workstreamId: string, threadId: string, persistSelection = false) {
    const key = overviewThreadSelectionKey(workstreamId, threadId);
    const removalVersion = overviewRemovalVersionRef.current[key] ?? 0;
    if (persistSelection || overviewDismissedThreadIdsRef.current[key] || overviewDismissedThreadIds[key]) {
      try {
        if (!coreHydrated || !coreClientRef.current) throw new Error("Saved session state unavailable");
        await persistOverviewDismissal(workstreamId, threadId, false, persistSelection);
        if ((overviewRemovalVersionRef.current[key] ?? 0) !== removalVersion) return false;
      } catch {
        setSessionLinkNotice("Could not add this Session. Please try again.");
        return false;
      }
    }
    setOverviewManualThreadLinks((links) => {
      const workstreamIds = links[threadId] ?? [];
      return workstreamIds.includes(workstreamId)
        ? links
        : { ...links, [threadId]: [...workstreamIds, workstreamId] };
    });
    const dismissed = { ...overviewDismissedThreadIdsRef.current };
    delete dismissed[key];
    overviewDismissedThreadIdsRef.current = dismissed;
    setOverviewSelectedThreadIds((items) => ({ ...items, [key]: true }));
    if (persistSelection) {
      setOverviewSessionOrderByWorkstream((orders) => ({
        ...orders, [workstreamId]: [...new Set([...(orders[workstreamId] ?? []), threadId])],
      }));
      setHiddenThreads((items) => {
        if (!items[threadId]) return items;
        const next = { ...items };
        delete next[threadId];
        return next;
      });
    }
    setOverviewDismissedThreadIds((items) => {
      if (!items[key]) return items;
      const next = { ...items };
      delete next[key];
      return next;
    });
    pinOverviewWorkstream(workstreamId);
    return true;
  }

  async function addSessionToProjectCard(workstreamId: string, thread: LiveCodexThread) {
    const key = overviewThreadSelectionKey(workstreamId, thread.id);
    if (addingToProjectCardRef.current.has(key) || overviewDismissalSaving[key]) return;
    addingToProjectCardRef.current.add(key);
    setAddingToProjectCard((items) => ({ ...items, [key]: true }));
    try {
      if (!await showOverviewSession(workstreamId, thread.id, true)) return;
      setLiveThreads((threads) => threads.some((item) => item.id === thread.id)
        ? threads : [...threads, { ...thread, pendingCatalogSession: true }]);
      void refreshLiveCodex(false, false, thread.id);
    } finally {
      addingToProjectCardRef.current.delete(key);
      setAddingToProjectCard((items) => {
        const next = { ...items };
        delete next[key];
        return next;
      });
    }
  }

  function setOverviewProjectLane(workstreamId: string, lane: OverviewLane) {
    setOverviewProjectLanes((lanes) => lanes[workstreamId] === lane ? lanes : { ...lanes, [workstreamId]: lane });
  }

  function cancelProjectCollapse(workstreamId: string) {
    const timer = expandedExitTimers.current.get(workstreamId);
    if (timer) clearTimeout(timer);
    expandedExitTimers.current.delete(workstreamId);
    pendingProjectCollapse.current.delete(workstreamId);
  }

  function scheduleProjectCollapse(workstreamId: string) {
    cancelProjectCollapse(workstreamId);
    const timer = setTimeout(() => {
      expandedExitTimers.current.delete(workstreamId);
      if (expandedPointerInside.current.has(workstreamId)) return;
      if (sessionDragRef.current) {
        pendingProjectCollapse.current.add(workstreamId);
        return;
      }
      setExpandedProjects((items) => { if (!items[workstreamId]) return items; const next = { ...items }; delete next[workstreamId]; return next; });
    }, 220);
    expandedExitTimers.current.set(workstreamId, timer);
  }

  function settleProjectCollapses() {
    for (const id of [...pendingProjectCollapse.current]) scheduleProjectCollapse(id);
  }


  async function moveOverviewSession(threadId: string, sourceId: string, targetId: string, place?: { beforeId: string | null; afterId: string | null }) {
    const client = coreClientRef.current, writer = coreWriterRef.current;
    if (!coreHydrated || !client || !writer || movingSessions[threadId]) return;
    const sourceKey = overviewThreadSelectionKey(sourceId, threadId), targetKey = overviewThreadSelectionKey(targetId, threadId);
    overviewRemovalVersionRef.current[sourceKey] = (overviewRemovalVersionRef.current[sourceKey] ?? 0) + 1;
    setMovingSessions((items) => ({ ...items, [threadId]: true }));
    setOverviewDismissalSaving((items) => ({ ...items, [sourceKey]: true }));
    try {
      const saved = await writer.mutate(() => client.moveSession(threadId, sourceId, targetId));
      setSessionPinned(sourceId, threadId, false);
      setAssignments((items) => ({ ...items, [threadId]: targetId }));
      setOverviewManualThreadLinks((items) => ({ ...items, [threadId]: saved.memberships.manual[threadId] ?? [targetId] }));
      setTimelineTasks((tasks) => tasks.map((task) => task.workstreamId === sourceId ? { ...task, sessionIds: task.sessionIds.filter((id) => id !== threadId) } : task));
      setOverviewSelectedThreadIds((items) => { const next = { ...items, [targetKey]: true as const }; delete next[sourceKey]; return next; });
      const dismissed = { ...overviewDismissedThreadIdsRef.current, [sourceKey]: true as const }; delete dismissed[targetKey];
      overviewDismissedThreadIdsRef.current = dismissed;
      setOverviewDismissedThreadIds(dismissed);
      setOverviewSessionOrderByWorkstream((orders) => ({ ...orders, [sourceId]: (orders[sourceId] ?? []).filter((id) => id !== threadId), [targetId]: orderWithPlacement(orders[targetId] ?? [], targetId, threadId, place) }));
      setStudioNotice({ text: `Moved session to ${workstreams.find((item) => item.id === targetId)?.title ?? "project"}` });
    } catch (error) {
      setStudioNotice({ text: error instanceof Error ? error.message : "Could not move the session. Please try again." });
    } finally {
      setMovingSessions((items) => { const next = { ...items }; delete next[threadId]; return next; });
      setOverviewDismissalSaving((items) => { const next = { ...items }; delete next[sourceKey]; return next; });
    }
  }

  function linkOverviewSessionToProject(threadId: string, workstreamId: string) {
    const aiMatch = aiSearchResults?.find((result) => result.id === threadId);
    const textMatch = contentSearchResults?.find((result) => result.id === threadId);
    if (aiMatch || textMatch) {
      setLiveThreads((threads) => threads.some((thread) => thread.id === threadId) ? threads : [...threads, {
        id: threadId,
        name: aiMatch?.summary || textMatch?.title || "Found Session",
        state: "stale",
        reason: "Found in conversation search",
        currentTask: aiMatch?.facts[0] || textMatch?.passages?.[0]?.text || textMatch?.snippet || null,
        recencyAt: aiMatch?.updatedAt || textMatch?.updatedAt || 0,
      }]);
    }
    setOverviewManualThreadLinks((links) => {
      const workstreamIds = links[threadId] ?? [];
      return workstreamIds.includes(workstreamId)
        ? links
        : { ...links, [threadId]: [...workstreamIds, workstreamId] };
    });
    setHiddenThreads((items) => {
      if (!items[threadId]) return items;
      const next = { ...items };
      delete next[threadId];
      return next;
    });
    showOverviewSession(workstreamId, threadId);
    if (aiMatch || textMatch) window.setTimeout(() => { void refreshLiveCodex(false, false, threadId); }, 0);
  }

  function moveOverviewWorkstreamToSlot(draggedId: string, lane: OverviewLane, slotIndex: number, notice?: string) {
    const previousOrder = [...overviewProjectOrderIds];
    const previousLane = overviewProjectLanes[draggedId] ?? "focus";
    const wasHidden = overviewHiddenWorkstreamIds.includes(draggedId);
    const wasPinned = overviewPinnedWorkstreamIds.includes(draggedId);
    const projectName = workstreams.find((item) => item.id === draggedId)?.title ?? "Project";
    setStudioNotice({ text: notice ?? (lane === "onDeck" ? `Stored ${projectName}` : `Moved ${projectName} · position ${slotIndex + 1}`),
      undo: () => {
        setOverviewProjectOrderIds((current) => restoreItemPosition(current, previousOrder, draggedId));
        setOverviewProjectLanes((current) => ({ ...current, [draggedId]: previousLane }));
        if (wasHidden) setOverviewHiddenWorkstreamIds((ids) => ids.includes(draggedId) ? ids : [...ids, draggedId]);
        if (!wasPinned) setOverviewPinnedWorkstreamIds((ids) => ids.filter((id) => id !== draggedId));
        setStudioNotice({ text: "Project move undone" });
      },
    });
    const laneIds = lane === "onDeck"
      ? shelfProjectsInOrder(displayWorkstreams.filter((item) => item.id !== draggedId && (overviewHiddenWorkstreamIds.includes(item.id) || overviewProjectLanes[item.id] === "onDeck")), overviewProjectOrderIds, []).map((item) => item.id)
      : overviewProjectGroups.filter((group) => group.lane === lane && group.workstream.id !== draggedId).map((group) => group.workstream.id);
    laneIds.splice(Math.min(Math.max(slotIndex, 0), laneIds.length), 0, draggedId);
    const otherLaneIds = overviewProjectGroups
      .filter((group) => group.lane !== lane && group.workstream.id !== draggedId)
      .map((group) => group.workstream.id);
    setOverviewProjectOrderIds((savedIds) => {
      // Keep all other stored folders (including hidden projects) in their relative order.
      const boardIds = lane === "focus" ? laneIds : [...otherLaneIds, ...laneIds];
      const remainingIds = [...savedIds, ...displayWorkstreams.map((item) => item.id)]
        .filter((id, index, ids) => !boardIds.includes(id) && ids.indexOf(id) === index);
      return [...boardIds, ...remainingIds];
    });
    setOverviewProjectLane(draggedId, lane);
  }

  function selectWorkstream(workstreamId: string) {
    closeOverview();
    setSelected(workstreamId);
  }

  function locateProjectSession(workstreamId: string, threads: LiveCodexThread[], unreadOnly = false) {
    const unreadTarget = threads.find((thread) => unreadThreadIds[thread.id]);
    const target = unreadTarget ?? (unreadOnly ? undefined : threads.find((thread) => thread.state === "running"));
    if (!target) return;
    closeOverview();
    setSelected(workstreamId);
    setLocateSessionRequest((request) => ({
      workstreamId,
      threadId: target.id,
      tone: unreadTarget ? "unread" : "running",
      requestId: (request?.requestId ?? 0) + 1,
    }));
  }

  function linkWorkstreamToProject(workstreamId: string, projectRoot: string) {
    setWorkstreamProjectRoots((roots) => ({ ...roots, [workstreamId]: projectRoot }));
  }

  function unlinkWorkstreamProject(workstreamId: string) {
    setWorkstreamProjectRoots((roots) => Object.fromEntries(
      Object.entries(roots).filter(([id]) => id !== workstreamId),
    ));
  }

  async function beginNewCodexSessionForWorkstream(workstreamId: string, taskId: string | null = null) {
    const client = coreClientRef.current;
    const writer = coreWriterRef.current;
    if (!coreHydrated || !client || !writer || creatingSessionRef.current || !projectAvailability[workstreamId]?.available) return;
    creatingSessionRef.current = true;
    setCreatingSession({ workstreamId, taskId });
    const key = JSON.stringify([workstreamId, taskId]);
    const storageKey = `agenttempo.session-creation.${key}`;
    let savedRequest: string | null = null;
    try { savedRequest = window.sessionStorage.getItem(storageKey); } catch { /* Browser storage can be unavailable. */ }
    const requestId = sessionCreationRequests.current.get(key) ?? savedRequest ?? crypto.randomUUID();
    sessionCreationRequests.current.set(key, requestId);
    try { window.sessionStorage.setItem(storageKey, requestId); } catch { /* The in-memory receipt still protects retries. */ }
    const clearRequest = () => {
      sessionCreationRequests.current.delete(key);
      try { window.sessionStorage.removeItem(storageKey); } catch { /* Browser storage can be unavailable. */ }
    };
    try {
      let launch: Awaited<ReturnType<AgentTempoCoreClient["createSession"]>> | undefined;
      await writer.mutate(async () => {
        launch = await client.createSession(workstreamId, taskId, requestId);
        return launch.state;
      });
      if (!launch) throw new Error("Codex did not return a session");
      const { threadId } = launch;
      // Mirror only this compact mutation. Preserve edits made while Codex was opening.
      setAssignments((items) => ({ ...items, [threadId]: workstreamId }));
      setOverviewManualThreadLinks((items) => ({ ...items, [threadId]: [...new Set([...(items[threadId] ?? []), workstreamId])] }));
      setOverviewSelectedThreadIds((items) => ({ ...items, [overviewThreadSelectionKey(workstreamId, threadId)]: true }));
      setOverviewSessionOrderByWorkstream((items) => ({ ...items, [workstreamId]: [...new Set([...(items[workstreamId] ?? []), threadId])] }));
      if (taskId) setTimelineTasks((tasks) => tasks.map((task) => task.id === taskId ? { ...task, sessionIds: [...new Set([...task.sessionIds, threadId])] } : task));
      setLiveThreads((threads) => threads.some((thread) => thread.id === threadId) ? threads : [{
        id: threadId, name: "New session", cwd: workstreamProjectRoots[workstreamId],
        state: "stale", reason: "Ready for your first message", recencyAt: Date.now() / 1000,
      }, ...threads]);
      clearRequest();
      if (!launch.opened) openCodexUrl(launch.url);
    } catch (error) {
      if (error instanceof SessionCreationNeedsNewRequest) {
        clearRequest();
        setStudioNotice({
          text: "Could not confirm the previous attempt.",
          retryCreation: () => { setStudioNotice(null); void beginNewCodexSessionForWorkstream(workstreamId, taskId); },
        });
      } else {
        setStudioNotice({ text: error instanceof Error ? error.message : "Could not create the session" });
      }
      void client.projectAvailability().then(setProjectAvailability).catch(() => {});
    } finally {
      creatingSessionRef.current = false;
      setCreatingSession(null);
    }
  }

  function beginNewCodexSession(taskId: string | null = null) {
    if (!current) return;
    beginNewCodexSessionForWorkstream(current.id, taskId);
  }


  function assignThread(threadId: string, workstreamId: string) {
    setAssignments((currentAssignments) => {
      const next = { ...currentAssignments };
      if (workstreamId) next[threadId] = workstreamId;
      else delete next[threadId];
      return next;
    });
    if (workstreamId) {
      setHiddenThreads((items) => {
        const next = { ...items };
        delete next[threadId];
        return next;
      });
      setSelected(workstreamId);
    }
  }

  function startThreadDrag(event: React.DragEvent<HTMLElement>, threadId: string, sourceTaskId: string | null = null) {
    setDraggingThreadId(threadId);
    setDraggingThreadSourceTaskId(sourceTaskId);
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData("application/x-agenttempo-thread", threadId);
    if (sourceTaskId) event.dataTransfer.setData("application/x-agenttempo-source-task", sourceTaskId);
    event.dataTransfer.setData("text/plain", threadId);
  }

  function finishThreadDrag() {
    setDraggingThreadId(null);
    setDraggingThreadSourceTaskId(null);
    setThreadDropTarget(null);
    setTimelineTaskDropTarget(null);
    setSessionReorderTarget(null);
    setOverviewThreadDropWorkstreamId(null);
  }

  function draggedThreadId(event: React.DragEvent<HTMLElement>) {
    return event.dataTransfer.getData("application/x-agenttempo-thread") || event.dataTransfer.getData("text/plain") || draggingThreadId;
  }

  function draggedThreadSourceTaskId(event: React.DragEvent<HTMLElement>) {
    return event.dataTransfer.getData("application/x-agenttempo-source-task") || draggingThreadSourceTaskId;
  }

  function leaveThreadDropTarget(event: React.DragEvent<HTMLElement>) {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    setThreadDropTarget(null);
  }

  function hideThread(threadId: string) {
    setHiddenThreads((items) => ({ ...items, [threadId]: true }));
  }

  function createTimelineTask() {
    const title = newTimelineTaskTitle.trim();
    if (!title || !current) return;
    setTimelineTasks((tasks) => [...tasks, {
      id: `timeline-${Date.now()}`,
      workstreamId: current.id,
      title,
      completed: false,
      sessionIds: [],
    }]);
    setNewTimelineTaskTitle("");
    setNewTimelineTaskOpen(false);
  }

  function openTimelineTaskComposer() {
    setNewTimelineTaskOpen(true);
    window.requestAnimationFrame(() => timelineComposerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
  }

  function toggleTimelineTask(taskId: string) {
    setTimelineTasks((tasks) => tasks.map((task) => task.id === taskId
      ? { ...task, completed: !task.completed }
      : task));
  }

  function beginEditingTimelineTask(task: TimelineTask) {
    setEditingTimelineTaskId(task.id);
    setEditingTimelineTaskTitle(task.title);
  }

  function cancelEditingTimelineTask() {
    setEditingTimelineTaskId(null);
    setEditingTimelineTaskTitle("");
  }

  function saveTimelineTaskTitle(taskId: string) {
    const title = editingTimelineTaskTitle.trim();
    if (!title) return;
    setTimelineTasks((tasks) => tasks.map((task) => task.id === taskId ? { ...task, title } : task));
    cancelEditingTimelineTask();
  }

  function deleteTimelineTask(taskId: string) {
    setTimelineTasks((tasks) => tasks.filter((task) => task.id !== taskId));
    if (editingTimelineTaskId === taskId) cancelEditingTimelineTask();
  }

  function reorderTimelineTask(draggedId: string, targetId: string, edge: "before" | "after") {
    if (draggedId === targetId) return;
    setTimelineTasks((tasks) => {
      const draggedTask = tasks.find((task) => task.id === draggedId);
      const targetTask = tasks.find((task) => task.id === targetId);
      if (!draggedTask || !targetTask || draggedTask.workstreamId !== targetTask.workstreamId) return tasks;
      const remaining = tasks.filter((task) => task.id !== draggedId);
      const targetIndex = remaining.findIndex((task) => task.id === targetId);
      if (targetIndex < 0) return tasks;
      const insertionIndex = targetIndex + (edge === "after" ? 1 : 0);
      const next = [...remaining];
      next.splice(insertionIndex, 0, draggedTask);
      return next;
    });
  }

  function finishTimelineTaskDrag() {
    setDraggingTimelineTaskId(null);
    setTimelineReorderTarget(null);
  }

  async function refreshSessionQueue() {
    if (queueRefreshing) return;
    setQueueRefreshing(true);
    try {
      await refreshLiveCodex(false, true);
      window.setTimeout(() => void refreshLiveCodex(false), 2000);
    } finally {
      setQueueRefreshing(false);
    }
  }

  function addSessionToTimelineTask(taskId: string, threadId: string) {
    const task = timelineTasks.find((item) => item.id === taskId);
    if (!task) return;
    assignThread(threadId, task.workstreamId);
    setTimelineTasks((tasks) => tasks.map((item) => item.id === taskId && !item.sessionIds.includes(threadId)
      ? { ...item, sessionIds: [...item.sessionIds, threadId] }
      : item));
  }

  function reorderSessionInTimelineTask(taskId: string, threadId: string, targetThreadId: string, edge: "before" | "after") {
    if (threadId === targetThreadId) return;
    setTimelineTasks((tasks) => tasks.map((task) => {
      if (task.id !== taskId || !task.sessionIds.includes(threadId) || !task.sessionIds.includes(targetThreadId)) return task;
      const reordered = task.sessionIds.filter((id) => id !== threadId);
      const targetIndex = reordered.indexOf(targetThreadId);
      reordered.splice(edge === "before" ? targetIndex : targetIndex + 1, 0, threadId);
      return { ...task, sessionIds: reordered };
    }));
  }

  function removeSessionFromTimelineTask(taskId: string, threadId: string) {
    setTimelineTasks((tasks) => tasks.map((task) => task.id === taskId
      ? { ...task, sessionIds: task.sessionIds.filter((id) => id !== threadId) }
      : task));
  }

  function moveTimelineSessionToQueue(taskId: string, threadId: string) {
    const sourceTask = timelineTasks.find((task) => task.id === taskId);
    if (!sourceTask) return;
    const nextTasks = timelineTasks.map((task) => task.id === taskId
      ? { ...task, sessionIds: task.sessionIds.filter((id) => id !== threadId) }
      : task);
    const hasAnotherPlacement = nextTasks.some((task) => task.workstreamId === sourceTask.workstreamId
      && task.sessionIds.includes(threadId));
    setTimelineTasks(nextTasks);
    if (!hasAnotherPlacement && assignments[threadId] === sourceTask.workstreamId) assignThread(threadId, "");
  }

  function openRenameWorkstream(workstreamId: string) {
    const target = workstreams.find((item) => item.id === workstreamId);
    if (!target) return;
    setRenameTaskId(target.id);
    setRenameTaskTitle(target.title);
    setRenameTaskSubtitle(target.subtitle);
    setRenameTaskOpen(true);
  }

  function renameCurrentWorkstream() {
    const title = renameTaskTitle.trim();
    if (!renameTarget || !title) return;
    setWorkstreams((items) => items.map((item) => item.id === renameTarget.id
      ? { ...item, title, subtitle: renameTaskSubtitle.trim() || "Local workstream" }
      : item));
    setRenameTaskOpen(false);
    setRenameTaskId(null);
  }

  function reorderWorkstream(draggedId: string, targetId: string, edge: "before" | "after") {
    if (draggedId === targetId) return;
    setWorkstreams((items) => {
      const moved = items.find((item) => item.id === draggedId);
      if (!moved) return items;
      const remaining = items.filter((item) => item.id !== draggedId);
      const targetIndex = remaining.findIndex((item) => item.id === targetId);
      if (targetIndex < 0) return items;
      const next = [...remaining];
      next.splice(targetIndex + (edge === "after" ? 1 : 0), 0, moved);
      return next;
    });
  }

  function finishWorkstreamDrag() {
    setDraggingWorkstream(null);
    setWorkstreamDropTarget(null);
    setWorkstreamReorderTarget(null);
  }

  function moveWorkstreamToFolder(workstreamId: string) {
    const visibleIds = workstreams
      .filter((item) => !hiddenWorkstreamIds.includes(item.id))
      .map((item) => item.id);
    if (!visibleIds.includes(workstreamId) || visibleIds.length <= 1) return;
    setHiddenWorkstreamIds((ids) => [...ids, workstreamId]);
    if (current?.id === workstreamId) {
      setSelected(visibleIds.find((id) => id !== workstreamId) ?? visibleIds[0]);
    }
    setFolderOpen(false);
  }

  function restoreWorkstream(workstreamId: string, targetId?: string, edge: "before" | "after" = "before") {
    setHiddenWorkstreamIds((ids) => ids.filter((id) => id !== workstreamId));
    if (targetId) reorderWorkstream(workstreamId, targetId, edge);
  }

  function deleteCurrentWorkstream() {
    if (!deleteTarget) return;
    const targetIsVisible = visibleWorkstreams.some((item) => item.id === deleteTarget.id);
    if (targetIsVisible && visibleWorkstreams.length <= 1) return;
    const deletedId = deleteTarget.id;
    const releasedThreadIds = deleteTargetThreads
      .filter((thread) => (threadWorkstreamIdsById.get(thread.id)?.size ?? 0) === 1)
      .map((thread) => thread.id);
    const remaining = workstreams.filter((item) => item.id !== deletedId);
    setWorkstreams(remaining);
    setAssignments((currentAssignments) => Object.fromEntries(
      Object.entries(currentAssignments).filter(([, workstreamId]) => workstreamId !== deletedId),
    ));
    setHiddenWorkstreamIds((ids) => ids.filter((id) => id !== deletedId));
    setTimelineTasks((tasks) => tasks.filter((task) => task.workstreamId !== deletedId));
    setWorkstreamProjectRoots((roots) => Object.fromEntries(
      Object.entries(roots).filter(([workstreamId]) => workstreamId !== deletedId),
    ));
    setOverviewProjectLanes((lanes) => Object.fromEntries(
      Object.entries(lanes).filter(([workstreamId]) => workstreamId !== deletedId),
    ) as Record<string, OverviewLane>);
    setOverviewManualThreadLinks((links) => Object.fromEntries(
      Object.entries(links).flatMap(([threadId, workstreamIds]) => {
        const remainingIds = workstreamIds.filter((workstreamId) => workstreamId !== deletedId);
        return remainingIds.length > 0 ? [[threadId, remainingIds]] : [];
      }),
    ));
    setUnreadThreadIds((items) => Object.fromEntries(
      Object.entries(items).filter(([threadId]) => !releasedThreadIds.includes(threadId)),
    ));
    if (current?.id === deletedId) {
      const nextVisible = remaining.find((item) => !hiddenWorkstreamIds.includes(item.id));
      if (nextVisible) setSelected(nextVisible.id);
    }
    setDeleteTaskOpen(false);
    setDeleteTaskId(null);
  }

  function unlinkAllWorkstreamSessions() {
    if (!unlinkAllWorkstreamId) return;
    const workstreamId = unlinkAllWorkstreamId;
    const releasedThreadIds = unlinkAllTargetThreads
      .filter((thread) => (threadWorkstreamIdsById.get(thread.id)?.size ?? 0) === 1)
      .map((thread) => thread.id);
    const selectionPrefix = `${workstreamId}:`;

    setAssignments((currentAssignments) => Object.fromEntries(
      Object.entries(currentAssignments).filter(([, assignedWorkstreamId]) => assignedWorkstreamId !== workstreamId),
    ));
    setOverviewManualThreadLinks((links) => Object.fromEntries(
      Object.entries(links).flatMap(([threadId, workstreamIds]) => {
        const remainingIds = workstreamIds.filter((linkedWorkstreamId) => linkedWorkstreamId !== workstreamId);
        return remainingIds.length > 0 ? [[threadId, remainingIds]] : [];
      }),
    ));
    setOverviewSelectedThreadIds((items) => Object.fromEntries(
      Object.entries(items).filter(([key]) => !key.startsWith(selectionPrefix)),
    ));
    setOverviewDismissedThreadIds((items) => Object.fromEntries(
      Object.entries(items).filter(([key]) => !key.startsWith(selectionPrefix)),
    ));
    setUnreadThreadIds((items) => Object.fromEntries(
      Object.entries(items).filter(([threadId]) => !releasedThreadIds.includes(threadId)),
    ));
    setUnlinkAllWorkstreamId(null);
  }

  function renderUnplacedProjectSessions(primary = false) {
    if (unplacedCurrentThreads.length === 0) return null;
    return (
      <section className={`unplaced-project-sessions ${primary ? "primary" : ""}`}>
        <div className="unplaced-sessions-heading">
          <div>
            <span className="eyebrow">{primary ? "Project sessions" : "Not on the timeline"}</span>
            <strong>{primary ? "Sessions in this workstream" : "Sessions waiting to be placed"}</strong>
          </div>
          <div className="unplaced-sessions-actions">
            <span>{unplacedCurrentThreads.length} {unplacedCurrentThreads.length === 1 ? "session" : "sessions"}</span>
            <button type="button" onClick={() => current && setUnlinkAllWorkstreamId(current.id)}>Unlink all</button>
          </div>
        </div>
        <p>{primary ? "Tasks are optional. You can monitor and open these sessions directly." : "Drag a session into any task. Existing copies stay where they are."}</p>
        <div className="unplaced-session-list">
          {unplacedCurrentThreads.map((thread) => (
            <div
              className={`unplaced-session-card ${thread.state} ${draggingThreadId === thread.id ? "is-dragging" : ""} ${unreadThreadIds[thread.id] ? "unread-result" : ""}`}
              data-thread-id={thread.id}
              draggable
              onDragStart={(event) => startThreadDrag(event, thread.id)}
              onDragEnd={finishThreadDrag}
              key={thread.id}
            >
              <span className={`session-status-dot ${thread.state}`} aria-hidden="true" />
              <div className="unplaced-session-copy">
                <div><strong>{thread.name}</strong><span className={`session-state ${stateTone[thread.state]}`}>{stateCopy[thread.state]}</span><ReadStateButton name={thread.name} unread={Boolean(unreadThreadIds[thread.id])} onChange={(unread) => setThreadUnread(thread.id, unread, unread ? Date.now() : undefined, !unread ? thread.latestTaskCompletedAt : undefined)} /></div>
                <small><span className="current-task-label">Current task</span>{thread.currentTask ?? currentAttentionByThread.get(thread.id)?.title ?? thread.reason}</small>
              </div>
              <a draggable={false} href={codexThreadUrl(thread)} aria-label={`Open ${thread.name} in Codex`}>Open in Codex ↗</a>
            </div>
          ))}
        </div>
      </section>
    );
  }

  function openOverviewSessionInProject(thread: LiveCodexThread, workstreamId: string) {
    if (overviewHiddenWorkstreamIds.includes(workstreamId) || overviewProjectLanes[workstreamId] === "onDeck") {
      setProjectTrayOpen(true);
      setShelfOpenId(workstreamId);
      window.requestAnimationFrame(() => {
        controlCenterRef.current?.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(workstreamId)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        const row = document.getElementById(`project-sessions-${workstreamId}`)?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(thread.id)}"]`);
        row?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: "nearest", behavior: "instant" });
      });
      return;
    }
    setOverviewHiddenWorkstreamIds((ids) => ids.filter((id) => id !== workstreamId));
    window.requestAnimationFrame(() => {
      const project = controlCenterRef.current?.querySelector<HTMLElement>(`[data-overview-workstream-id="${CSS.escape(workstreamId)}"]`);
      if (!project) return;
      project.scrollIntoView({ behavior: "instant", block: "nearest" });
      cancelProjectCollapse(workstreamId);
      setExpandedProjects((items) => ({ ...items, [workstreamId]: true }));
      window.requestAnimationFrame(() => {
        const row = document.getElementById(`project-sessions-${workstreamId}`)?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(thread.id)}"]`);
        row?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    });
  }

  function projectToneClass(workstreamId: string) {
    const index = Math.max(0, displayWorkstreams.findIndex((item) => item.id === workstreamId));
    return `project-tone-${index % 6}`;
  }

  function reorderOverviewSession(workstreamId: string, threadId: string, targetThreadId: string, edge: "before" | "after") {
    if (threadId === targetThreadId || isSessionPinned(workstreamId, threadId) !== isSessionPinned(workstreamId, targetThreadId)) return;
    const list = document.getElementById(`studio-project-list-${workstreamId}`)
      ?? document.getElementById(`project-sessions-${workstreamId}`);
    sessionReorderRects.current = { id: workstreamId, before: new Map(Array.from(list?.querySelectorAll<HTMLElement>("article[data-thread-id]") ?? [])
      .map((row) => { const rect = row.getBoundingClientRect(); return [row.dataset.threadId!, { left: rect.left, top: rect.top }]; })) };
    setOverviewSessionOrderByWorkstream((orders) => {
      const memberIds = [...(threadWorkstreamIdsById.entries())].filter(([, ids]) => ids.has(workstreamId)).map(([id]) => id);
      const fullOrder = [...new Set([...(orders[workstreamId] ?? []), ...memberIds])];
      const next = reorderSessionIds(fullOrder, threadId, targetThreadId, edge);
      return next === fullOrder ? orders : { ...orders, [workstreamId]: next };
    });
  }

  function finishOverviewSessionDrag() {
    sessionPointerCleanupRef.current?.();
    sessionPointerCleanupRef.current = null;
    sessionDragRef.current = null;
    settleProjectCollapses();
    setOverviewThreadDropWorkstreamId(null);
    setOverviewDraggingSession(null);
    setOverviewSessionReorderTarget(null);
  }

  function beginSessionPointerDrag(event: React.PointerEvent<HTMLElement>, thread: LiveCodexThread, sourceId: string | null, mode: "move" | "copy" = "move") {
    const hit = event.target as HTMLElement;
    if (event.button !== 0 || !event.isPrimary || hit.closest("button,a,summary,details,input,select,[popover]")
      || (event.pointerType === "touch" && mode === "move" && !hit.closest(".studio-session-grip"))) return;
    event.preventDefault(); event.stopPropagation();
    finishOverviewSessionDrag();
    const row = event.currentTarget;
    if (mode === "move") row.focus({ preventScroll: true });
    const drag = beginSessionDrag({
      event: event.nativeEvent, row, threadId: thread.id, mode, sourceProjectId: sourceId,
      pinned: Boolean(sourceId && isSessionPinned(sourceId, thread.id)),
      onStart: () => {
        sessionDragRef.current = { workstreamId: sourceId ?? "", threadId: thread.id };
        setOverviewDraggingSession(sessionDragRef.current);
        sessionPointerLocateRef.current = drag.relocate;
      },
      onDrop: (target) => dropSessionOnProject(thread.id, mode === "move" ? sourceId : null, target),
      onEnd: () => {
        if (sessionPointerCleanupRef.current === drag.cancel) sessionPointerCleanupRef.current = null;
        if (sessionPointerLocateRef.current === drag.relocate) sessionPointerLocateRef.current = null;
        sessionDragRef.current = null;
        setOverviewDraggingSession(null);
        setOverviewSessionReorderTarget(null);
        setOverviewThreadDropWorkstreamId(null);
      },
    });
    sessionPointerCleanupRef.current = drag.cancel;
  }

  /** Full saved order for a project with `threadId` placed next to its new neighbours. */
  function orderWithPlacement(order: string[], workstreamId: string, threadId: string, place?: { beforeId: string | null; afterId: string | null }) {
    const memberIds = [...threadWorkstreamIdsById.entries()].filter(([, ids]) => ids.has(workstreamId)).map(([id]) => id);
    const full = [...new Set([...order, ...memberIds])].filter((id) => id !== threadId);
    let index = full.length;
    if (place?.beforeId && full.includes(place.beforeId)) index = full.indexOf(place.beforeId);
    else if (place?.afterId && full.includes(place.afterId)) index = full.indexOf(place.afterId) + 1;
    full.splice(index, 0, threadId);
    return full;
  }

  function placeSessionInOrder(workstreamId: string, threadId: string, place: { beforeId: string | null; afterId: string | null }) {
    setOverviewSessionOrderByWorkstream((orders) => ({ ...orders, [workstreamId]: orderWithPlacement(orders[workstreamId] ?? [], workstreamId, threadId, place) }));
  }

  /** One commit path for every session drop: reorder, move between projects, or link from the rail. */
  async function dropSessionOnProject(threadId: string, fromProjectId: string | null, target: SessionDropTarget) {
    const place = { beforeId: target.beforeId, afterId: target.afterId };
    // Dropping a session onto a card is an explicit "show it here".
    if (archivedThreads[threadId]) setSessionBoardHidden(threadId, false, { notify: false });
    const memberships = threadWorkstreamIdsById.get(threadId) ?? new Set<string>();
    const sourceId = fromProjectId ?? (memberships.has(target.projectId) ? target.projectId : assignments[threadId] ?? [...memberships][0] ?? null);
    if (sourceId === target.projectId) {
      const key = overviewThreadSelectionKey(target.projectId, threadId);
      if (!overviewSelectedThreadIds[key] || overviewDismissedThreadIds[key]) await showOverviewSession(target.projectId, threadId, true);
      placeSessionInOrder(target.projectId, threadId, place);
      return;
    }
    if (sourceId) { await moveOverviewSession(threadId, sourceId, target.projectId, place); return; }
    linkOverviewSessionToProject(threadId, target.projectId);
    placeSessionInOrder(target.projectId, threadId, place);
  }


  function showHiddenSession(thread: LiveCodexThread, workstreamId: string, row: HTMLElement | null) {
    const commit = () => {
      const key = overviewThreadSelectionKey(workstreamId, thread.id);
      setSessionBoardHidden(thread.id, false, { notify: false });
      if (!overviewSelectedThreadIds[key] || overviewDismissedThreadIds[key]) void showOverviewSession(workstreamId, thread.id, true);
      setStudioNotice({ text: `Back on ${workstreams.find((item) => item.id === workstreamId)?.title ?? "the board"}`, undo: () => setSessionBoardHidden(thread.id, true, { notify: false }) });
    };
    if (!row || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { commit(); return; }
    const { height } = row.getBoundingClientRect();
    row.style.pointerEvents = "none";
    row.animate([
      { height: `${height}px`, opacity: 1, transform: "translateX(0)", easing: "cubic-bezier(.23,1,.32,1)" },
      { height: `${height}px`, opacity: 0, transform: "translateX(-10px)", offset: 0.4, easing: "cubic-bezier(.65,0,.35,1)" },
      { height: "0px", opacity: 0, transform: "translateX(-10px)", paddingTop: "0px", paddingBottom: "0px" },
    ], { duration: 280, fill: "forwards" }).onfinish = commit;
  }

  function renderHiddenSession(thread: LiveCodexThread, workstreamId: string) {
    const unread = Boolean(unreadThreadIds[thread.id]);
    const signal = sessionSignal(thread.state, unread);
    const hiddenAt = boardHiddenAt[thread.id];
    return (
      <article key={thread.id} className="studio-hidden-row" data-thread-id={thread.id} data-session-signal={signal.kind}>
        <SessionStatusMark state={thread.state} unread={unread} />
        <div className="studio-hidden-copy">
          <div className="studio-hidden-title"><strong title={thread.name}>{thread.name}</strong>
            {hiddenAt ? <time dateTime={new Date(hiddenAt).toISOString()} title="When you hid it">Hidden {relativeAge({ latestMessageAt: hiddenAt }, Date.now())}{relativeAge({ latestMessageAt: hiddenAt }, Date.now()) === "now" ? "" : " ago"}</time> : null}</div>
          <div className="studio-hidden-detail"><span>{signal.kind === "ready" ? "Done" : signal.label}</span><small title={sessionPreview(thread)}>{sessionPreview(thread)}</small></div>
        </div>
        <div className="studio-hidden-actions">
          <button type="button" className="studio-show-button" disabled={!coreHydrated}
            onClick={(event) => showHiddenSession(thread, workstreamId, event.currentTarget.closest("article"))}
            aria-label={`Show ${thread.name} on the board`}><ShowOnBoardIcon /><span>Show on board</span></button>
          <a className="overview-open-button" href={codexThreadUrl(thread)} draggable={false}
            aria-label={`Open ${thread.name} in Codex`} title="Open in Codex"><OpenInCodexIcon /></a>
        </div>
      </article>
    );
  }

  function renderOverviewSession(thread: LiveCodexThread, contextWorkstreamId?: string, expanded = false, sessionOrder?: LiveCodexThread[], allowReorder = true) {
    const cardRow = Boolean(contextWorkstreamId && !sessionOrder);
    const catalogOnly = Boolean(sessionOrder && contextWorkstreamId && !threadWorkstreamIdsById.get(thread.id)?.has(contextWorkstreamId));
    const cardKey = contextWorkstreamId ? overviewThreadSelectionKey(contextWorkstreamId, thread.id) : "";
    const onProjectCard = Boolean(cardKey && overviewSelectedThreadIds[cardKey] && !overviewDismissedThreadIds[cardKey] && !catalogOnly);
    const pinned = Boolean(contextWorkstreamId && isSessionPinned(contextWorkstreamId, thread.id));
    const hiddenFromBoard = Boolean(archivedThreads[thread.id]);
    const canReorder = allowReorder && Boolean(contextWorkstreamId) && !catalogOnly;
    const canDrag = canReorder && !movingSessions[thread.id];
    const workstreamIds = [...(threadWorkstreamIdsById.get(thread.id) ?? [])];
    const primaryWorkstreamId = contextWorkstreamId ?? workstreamIds[0];
    const otherWorkstreamIds = contextWorkstreamId
      ? workstreamIds.filter((workstreamId) => workstreamId !== contextWorkstreamId)
      : workstreamIds;
    const needsAttention = thread.state === "waiting" || Boolean(unreadThreadIds[thread.id]);
    const signal = sessionSignal(thread.state, Boolean(unreadThreadIds[thread.id]));
    const unread = Boolean(unreadThreadIds[thread.id]);
    const link = codexThreadUrl(thread);
    const menuId = `studio-row-actions-${cardKey}`;
    const age = relativeAge(thread, Date.now());
    const statusMark = <SessionStatusMark state={thread.state} unread={unread} />;
    const readState = <OverviewReadStateControl name={thread.name} label={signal.kind === "ready" ? "Done" : signal.label} tone={signal.tone} unread={unread}
      onChange={(nextUnread) => setOverviewThreadUnread(thread.id, nextUnread, nextUnread ? Date.now() : undefined)} />;
    const openSession = <a className="overview-open-button" draggable={false} href={link}
      aria-label={`Open ${thread.name} in Codex`} title="Open in Codex · Enter"><OpenInCodexIcon /></a>;
    const pinIcon = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m16 3 5 5-3 1-4 5v3l-2 2-3.5-3.5L4 20l4.5-4.5L5 12l2-2h3l5-4z" /></svg>;
    const canReorderTogether = (item: LiveCodexThread) => !contextWorkstreamId || pinned === isSessionPinned(contextWorkstreamId, item.id);
    const reorderTarget = overviewSessionReorderTarget && overviewSessionReorderTarget.workstreamId === contextWorkstreamId && overviewSessionReorderTarget.threadId === thread.id
      ? overviewSessionReorderTarget.edge : undefined;
    const hideButton = cardRow && <button type="button" className="studio-row-hide" disabled={!coreHydrated}
      onClick={(event) => hideSessionFromBoard(thread.id, event.currentTarget.closest("article"))}
      aria-label={`Hide ${thread.name} from the board`} title="Hide from board · E"><HideFromBoardIcon /></button>;

    return (
      <article
        className={`overview-session-card ${thread.state} ${needsAttention ? "needs-attention" : ""} ${overviewDraggingSession && overviewDraggingSession.workstreamId === contextWorkstreamId && overviewDraggingSession.threadId === thread.id ? "is-reordering" : ""} ${reorderTarget ? `reorder-${reorderTarget}` : ""}`}
        data-thread-id={thread.id}
        data-row={cardRow ? "card" : "list"}
        data-session-pinned={pinned || undefined}
        data-session-signal={signal.kind}
        data-session-unread={unread || undefined}
        data-reorder-edge={reorderTarget}
        aria-label={`${thread.name}, ${signal.label}${pinned ? ", pinned" : ""}`}
        aria-describedby={canReorder ? `session-order-help-${contextWorkstreamId}-${thread.id}` : undefined}
        tabIndex={canReorder || cardRow ? 0 : undefined}
        onDoubleClick={(event) => {
          if (event.button !== 0 || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          const hit = event.target as Element;
          if (hit.closest("button,a,summary,details,input,select,[popover],.studio-session-grip")) return;
          event.currentTarget.querySelector<HTMLAnchorElement>("a.overview-open-button")?.click();
        }}
        aria-keyshortcuts={[canReorder ? "Alt+ArrowUp Alt+ArrowDown" : "", cardRow ? "E Enter" : ""].filter(Boolean).join(" ") || undefined}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (cardRow && !event.altKey && !event.metaKey && !event.ctrlKey && event.key.toLowerCase() === "e") {
            event.preventDefault(); event.stopPropagation();
            hideSessionFromBoard(thread.id, event.currentTarget);
            return;
          }
          if (event.key === "Enter" && !event.altKey) {
            event.preventDefault();
            event.currentTarget.querySelector<HTMLAnchorElement>("a.overview-open-button")?.click();
            return;
          }
          if (!canReorder || !contextWorkstreamId || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          const items = (sessionOrder ?? orderedProjectSessions(contextWorkstreamId)).filter(canReorderTogether);
          const index = items.findIndex((item) => item.id === thread.id);
          const edge = event.key === "ArrowUp" ? "before" : "after";
          const target = items[index + (edge === "before" ? -1 : 1)];
          if (target) reorderOverviewSession(contextWorkstreamId, thread.id, target.id, edge);
        }}
        title={thread.name}
        draggable={false}
        data-can-drag={canDrag}
        onPointerDown={(event) => { if (canDrag && contextWorkstreamId) beginSessionPointerDrag(event, thread, contextWorkstreamId); }}
        key={thread.id}
      >
        {canReorder && <span className="sr-only" id={`session-order-help-${contextWorkstreamId}-${thread.id}`}>Drag to reorder, or use Alt and Up or Down.{cardRow ? " Press E to hide from the board, Enter to open." : ""}</span>}
        {statusMark}
        <div className="overview-session-copy">
          <div className="overview-session-title">
            <strong>{thread.name}</strong>
            {pinned && <span className="studio-session-pin" title="Pinned to top" aria-hidden="true">{pinIcon}</span>}
            {age && <time className="studio-row-age" dateTime={new Date(thread.latestMessageAt || thread.nativeActivityAt || (thread.recencyAt ?? 0) * 1000).toISOString()}>{age}</time>}
            {canReorder && <span className="studio-session-grip" aria-hidden="true">⠿</span>}
          </div>
          <div className="studio-row-detail">
            {readState}
            <small title={sessionPreview(thread)}>{sessionPreview(thread)}</small>
          </div>
          {sessionOrder && contextWorkstreamId && (hiddenFromBoard || !onProjectCard) && <div className="studio-card-membership">
            <button type="button"
              aria-label={`Add ${thread.name} to ${studioGroup?.workstream.title ?? "project"} card`}
              disabled={!coreHydrated || Boolean(addingToProjectCard[cardKey]) || Boolean(overviewDismissalSaving[cardKey])}
              onClick={() => { if (hiddenFromBoard) setSessionBoardHidden(thread.id, false, { notify: false }); if (!onProjectCard) void addSessionToProjectCard(contextWorkstreamId, thread); }}>
              {addingToProjectCard[cardKey] ? "Adding…" : "+ Add to board"}
            </button>
          </div>}
          {otherWorkstreamIds.length > 0 && <div className="overview-project-links">
            <span>Also in</span>
            {otherWorkstreamIds.map((workstreamId) => {
              const workstream = displayWorkstreams.find((item) => item.id === workstreamId);
              if (!workstream) return null;
              return <button key={workstreamId} onClick={() => openOverviewSessionInProject(thread, workstreamId)}>{workstream.title}</button>;
            })}
          </div>}
        </div>
        {cardRow && contextWorkstreamId ? <div className="studio-row-actions">
            {hideButton}
            <button type="button" className="studio-row-more" popoverTarget={menuId} aria-label={`More actions for ${thread.name}`} title="More actions">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="18" cy="12" r="1.4" /></svg>
            </button>
            <div id={menuId} className="overview-session-more-menu studio-row-menu" popover="auto" onToggle={(event) => {
              const menu = event.currentTarget;
              if (!menu.matches(":popover-open")) return;
              const trigger = menu.previousElementSibling?.getBoundingClientRect();
              if (!trigger) return;
              const margin = 8, gap = 6;
              const below = trigger.bottom + gap;
              const opensUp = below + menu.offsetHeight > window.innerHeight - margin;
              const top = opensUp ? trigger.top - gap - menu.offsetHeight : below;
              menu.style.top = `${Math.max(margin, top)}px`;
              menu.style.left = `${Math.max(margin, Math.min(trigger.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - margin))}px`;
              menu.style.transformOrigin = opensUp ? "right bottom" : "right top";
            }}>
              <button type="button" disabled={!coreHydrated} onClick={(event) => {
                event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                setSessionPinned(contextWorkstreamId, thread.id, !pinned);
              }}>
                {pinIcon}
                <span>{pinned ? "Unpin" : "Pin to top"}</span>
              </button>
              {thread.state === "completed" && <button type="button" onClick={(event) => {
                event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                setOverviewThreadUnread(thread.id, !unread, unread ? undefined : Date.now());
              }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="m8.5 12 2.3 2.3 4.7-4.7" /></svg>
                <span>{unread ? "Mark as read" : "Mark as unread"}</span>
              </button>}
              <button type="button" onClick={(event) => {
                event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                void navigator.clipboard.writeText(link).then(() => setStudioNotice({ text: "Session link copied" }),
                  () => setStudioNotice({ text: "Could not copy the session link" }));
              }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m10 13 4-4m-6.5 2.5-3 3a3.5 3.5 0 0 0 5 5l3-3m4-5 3-3a3.5 3.5 0 0 0-5-5l-3 3" /></svg>
                <span>Copy session link</span>
              </button>
              <button type="button" className="studio-row-menu-hide" onClick={(event) => {
                event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                hideSessionFromBoard(thread.id, document.querySelector<HTMLElement>(`#project-sessions-${CSS.escape(contextWorkstreamId)} [data-thread-id="${CSS.escape(thread.id)}"]`));
              }}>
                <HideFromBoardIcon />
                <span>Hide from board</span><kbd>E</kbd>
              </button>
            </div>
            {openSession}
          </div> : <div className="overview-session-actions">
            {!catalogOnly && (contextWorkstreamId || primaryWorkstreamId) && <div className="overview-session-overflow-actions">
              {primaryWorkstreamId && <details className="overview-session-more" data-popover-menu onToggle={(event) => {
                if (!expanded || !event.currentTarget.open) return;
                const menu = event.currentTarget.querySelector<HTMLElement>(".overview-session-more-menu");
                if (!menu) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const dialog = event.currentTarget.closest("dialog");
                if (!dialog) return;
                const sheet = dialog.getBoundingClientRect();
                menu.style.left = `${Math.max(sheet.left + 8, Math.min(rect.right - 184, sheet.right - 192))}px`;
                menu.style.top = `${Math.max(sheet.top + 8, Math.min(rect.bottom + 6, sheet.bottom - menu.offsetHeight - 8))}px`;
              }}>
                <summary aria-label={`More actions for ${thread.name}`} title="More actions">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="18" cy="12" r="1.4" /></svg>
                </summary>
                <div className="overview-session-more-menu">
                  {canReorder && (["before", "after"] as const).map((edge) => {
                    const items = (sessionOrder ?? orderedProjectSessions(primaryWorkstreamId)).filter(canReorderTogether);
                    const index = items.findIndex((item) => item.id === thread.id);
                    const target = items[index + (edge === "before" ? -1 : 1)];
                    return <button key={edge} disabled={!target} onClick={(event) => {
                      if (target) reorderOverviewSession(primaryWorkstreamId, thread.id, target.id, edge);
                      event.currentTarget.closest("details")?.removeAttribute("open");
                    }}><span aria-hidden="true">{edge === "before" ? "↑" : "↓"}</span><span>{edge === "before" ? "Move earlier" : "Move later"}</span></button>;
                  })}
                  {!hiddenFromBoard && workstreamIds.length > 0 && <button onClick={(event) => { hideSessionFromBoard(thread.id); event.currentTarget.closest("details")?.removeAttribute("open"); }}>
                    <HideFromBoardIcon /><span>Hide from board</span>
                  </button>}
                  <button onClick={(event) => { openOverviewSessionInProject(thread, primaryWorkstreamId); event.currentTarget.closest("details")?.removeAttribute("open"); }}>
                    <LocateIcon /><span>Locate in Project</span>
                  </button>
                </div>
              </details>}
            </div>}
            {openSession}
          </div>}
      </article>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">at</span>
          <div><strong>AgentTempo</strong><span role="status" className="save-status" data-state={saveStatus}>{saveStatus === "saved" ? "Saved on this Mac" : saveStatus === "saving" ? "Saving changes…" : saveStatus === "error" ? "Changes not saved yet" : saveStatus === "unavailable" ? "Saved workspace unavailable" : "Opening workspace…"}</span></div>
        </div>
        <div className="studio-project-controls">
          <button type="button" onClick={() => window.dispatchEvent(new Event("agenttempo-find-project"))} disabled={!coreHydrated}>
            Find project <kbd>⌘F</kbd>
          </button>
          <div className="studio-project-drop-target">
            <button type="button" ref={projectTrayToggle} className="studio-project-toggle" disabled={!coreHydrated}
              aria-expanded={projectTrayOpen} aria-controls="studio-project-tray"
              onClick={() => {
                if (projectTrayOpen) closeProjectTray();
                else { setOverviewOpen(true); setProjectTrayOpen(true); }
              }}>
              <ProjectsMark /> Projects <span aria-hidden="true">{projectTrayOpen ? "⌃" : "⌄"}</span>
            </button>
          </div>
        </div>
        <div className="focus-summary">
          <span className={`pulse ${liveStatus === "connected" ? "active" : ""}`} />
          <div>
            <strong>{liveStatus === "connected" ? (remoteSources.length ? remoteSources.every((source) => source.ok) ? "Local + SSH Codex connected" : "Local connected · SSH unavailable" : "Local Codex connected") : liveStatus === "loading" ? "Reading Codex status" : "Codex disconnected"}</strong>
            <span>{liveStatus === "connected"
              ? `${linkedThreads.length} linked · ${unassignedThreads.length} unlinked${liveGeneratedAt ? ` · Updated ${new Date(liveGeneratedAt).toLocaleTimeString("en-HK")}` : ""}`
              : "Live data stays local"}</span>
          </div>
        </div>
        <div className="toolbar-actions">
          <div className="theme-switch" role="group" aria-label="Theme">
            {(["light", "dark", "comfort", "hkul"] as const).map((value) => (
              <button key={value} type="button" className={theme === value ? "selected" : ""}
                aria-label={`${value === "hkul" ? "HKUL-inspired" : value === "comfort" ? "Eye comfort" : value === "dark" ? "Dark" : "Light"} theme`}
                title={value === "hkul" ? "HKUL-inspired" : value === "comfort" ? "Eye comfort" : value === "dark" ? "Dark" : "Light"}
                aria-pressed={theme === value} onClick={() => changeTheme(value)}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  {value === "light" ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4L19 5" /></>
                    : value === "dark" ? <path d="M20.5 14.1A8.5 8.5 0 0 1 9.9 3.5a8.5 8.5 0 1 0 10.6 10.6Z" />
                      : value === "hkul" ? <><path d="M3 5h6a4 4 0 0 1 3 1.5A4 4 0 0 1 15 5h6v14h-6a4 4 0 0 0-3 1.5A4 4 0 0 0 9 19H3Z" /><path d="M12 6.5v14M6 9h3m6 0h3M6 13h3m6 0h3" /></>
                      : <><path d="M20 4c0 7-2 13-8 13a6 6 0 0 1-6-6c0-6 7-7 14-7Z" /><path d="M4 20 15 9" /></>}
                </svg>
              </button>
            ))}
          </div>
          <div className="self-tools-controls">
            <a
              className="self-tools-link"
              href="http://127.0.0.1:4319/self-tools/"
              target="agenttempo-self-tools"
              rel="noreferrer"
              aria-label="Open Self Tools"
              title="Open Self Tools"
            >
              <span aria-hidden="true">⌘</span>
              <span>Self Tools</span>
              <span aria-hidden="true">↗</span>
            </a>
          </div>
          <details className="notification-menu" data-popover-menu="true">
            <summary title="Notification settings">
              <span className="alert-symbol" aria-hidden="true">◉</span>
              <span className="alert-summary-copy">
                <strong>Alerts · {notificationModeCopy[notificationMode]}</strong>
                <small>{liveStatus === "connected" ? "Silent macOS banners" : notificationPermission === "granted" ? "Chrome fallback enabled" : "Local Adapter required"}</small>
              </span>
            </summary>
            <div className="notification-menu-panel">
              <div><strong>Notification level</strong><span>In-app status always stays on.</span></div>
              <div className="notification-mode-options">
                {(["quiet", "balanced", "immediate"] as NotificationMode[]).map((mode) => (
                  <button className={notificationMode === mode ? "active" : ""} onClick={() => setNotificationMode(mode)} aria-pressed={notificationMode === mode} key={mode}>
                    <strong>{notificationModeCopy[mode]}</strong>
                    <span>{mode === "quiet" ? "No system alerts" : mode === "balanced" ? "Only needs-you and disconnects" : "Also result-ready alerts"}</span>
                  </button>
                ))}
              </div>
              {liveStatus === "connected" && <button className="test-alert-button" onClick={testSystemNotification}>Test banner</button>}
              <p className="alert-permission">Visual notifications only. Sound stays with Codex.</p>
              {notificationPermission === "default" && <button className="enable-alerts-button" onClick={() => void requestSystemNotifications()}>Enable Chrome fallback</button>}
              {notificationPermission === "granted" && <p className="alert-permission granted">✓ Chrome fallback is enabled</p>}
              {notificationPermission === "denied" && <p className="alert-permission denied">Chrome fallback is blocked. Native alerts still work while the Adapter is connected.</p>}
              {notificationPermission === "unsupported" && <p className="alert-permission denied">Chrome fallback is unavailable. Native alerts still work while the Adapter is connected.</p>}
            </div>
          </details>
          <button
            className={`live-button ${liveStatus}`}
            onClick={() => void refreshLiveCodex(true)}
            title="Refresh now · live updates with a 60-second fallback"
          >
            <span className="refresh-symbol" aria-hidden="true">↻</span>
            <span className="refresh-copy">
              <strong>{liveStatus === "loading" ? "Refreshing…" : liveStatus === "unavailable" ? "Reconnect" : "Refresh now"}</strong>
              <small>{liveStatus === "unavailable" ? "Click to retry" : "Live · 60s backup"}</small>
            </span>
          </button>
        </div>
      </header>

      {(saveStatus === "error" || saveStatus === "unavailable" || (mergedRemoteChanges && saveStatus === "saved") || recoveredBackup) &&
        <TransientNotice className="save-notice" identity={saveStatus === "error" || saveStatus === "unavailable" ? saveStatus : recoveredBackup ? "recovered" : "merged"}
          onDismiss={() => { if (saveStatus !== "error" && saveStatus !== "unavailable") { setRecoveredBackup(false); setMergedRemoteChanges(false); } }}>
          <div><strong>{saveStatus === "error" ? "Your latest changes are not saved yet" : saveStatus === "unavailable" ? "Your saved workspace could not be opened" : recoveredBackup ? "Workspace restored from a backup" : "Changes from another window were merged"}</strong>
          <span>{saveStatus === "error" ? "Keep this window open. Studio is retrying automatically." : saveStatus === "unavailable" ? "Check the local connection, then try again before editing." : recoveredBackup ? "The latest file could not be read. Recent changes may be missing." : "Your changes are saved. Reload to see the complete updated workspace."}</span></div>
          {saveStatus === "error" ? <button onClick={() => coreWriterRef.current?.retry()}>Retry now</button>
            : saveStatus === "unavailable" ? <button onClick={() => { setSaveStatus("loading"); setCoreLoadAttempt((value) => value + 1); }}>Try again</button>
              : recoveredBackup ? <button onClick={() => setRecoveredBackup(false)}>Understood</button>
                : <button onClick={() => { if (!coreWriterRef.current?.hasUnsavedChanges) window.location.reload(); }}>Reload</button>}
        </TransientNotice>}

      {!overviewOpen && <section className="workspace" inert={!coreHydrated}>
        <aside className="sidebar">
          <div className="section-heading">
            <div><span className="eyebrow">Human workstreams</span><h1>My Work</h1></div>
            <button className="add-button" aria-label="Create workstream" onClick={() => setNewTaskOpen(true)}>＋</button>
          </div>
          <p className="sidebar-intro">Choose a real workstream, then see only the Codex sessions that belong to it.</p>
          <button className={`control-center-button ${overviewOpen ? "active" : ""}`} onClick={openOverview} aria-pressed={overviewOpen}>
            <span className="control-center-icon" aria-hidden="true">⌘</span>
            <span><strong>Control center</strong><small>Active and linked sessions in one place</small></span>
            <span className="control-center-counts">
              {overviewAttentionThreads.length > 0 && <b className="attention-count">{overviewAttentionThreads.length}</b>}
              {overviewRunningThreads.length > 0 && <b className="running-count">{overviewRunningThreads.length}</b>}
            </span>
          </button>

          <div
            className={`workstream-list ${workstreamDropTarget === "list" ? "drop-active" : ""}`}
            onDragOver={(event) => {
              if (!draggingWorkstream || !hiddenWorkstreamIds.includes(draggingWorkstream)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setWorkstreamDropTarget("list");
            }}
            onDragLeave={(event) => {
              const nextTarget = event.relatedTarget;
              if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
              setWorkstreamDropTarget(null);
            }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const draggedId = event.dataTransfer.getData("text/plain") || draggingWorkstream;
              if (draggedId && hiddenWorkstreamIds.includes(draggedId)) restoreWorkstream(draggedId);
              finishWorkstreamDrag();
            }}
          >
            {visibleWorkstreams.map((item) => {
              const projectThreads = currentLiveThreads.filter((thread) => threadWorkstreamIdsById.get(thread.id)?.has(item.id));
              const count = projectThreads.length;
              return (
                <div
                  key={item.id}
                  className={`workstream-card ${current?.id === item.id ? "selected" : ""} ${draggingWorkstream === item.id ? "dragging" : ""} ${item.hasUnreadResult ? "has-unread-result" : ""} ${workstreamReorderTarget?.id === item.id ? `drop-${workstreamReorderTarget.edge}` : ""}`}
                  onDragOver={(event) => {
                    if (!draggingWorkstream || draggingWorkstream === item.id) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    const bounds = event.currentTarget.getBoundingClientRect();
                    setWorkstreamReorderTarget({ id: item.id, edge: event.clientY < bounds.top + bounds.height / 2 ? "before" : "after" });
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const draggedId = event.dataTransfer.getData("text/plain") || draggingWorkstream;
                    if (draggedId && workstreamReorderTarget) {
                      if (hiddenWorkstreamIds.includes(draggedId)) restoreWorkstream(draggedId, item.id, workstreamReorderTarget.edge);
                      else reorderWorkstream(draggedId, item.id, workstreamReorderTarget.edge);
                    }
                    finishWorkstreamDrag();
                  }}
                >
                  <button
                    className="workstream-drag-handle"
                    type="button"
                    draggable
                    onDragStart={(event) => {
                      setDraggingWorkstream(item.id);
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", item.id);
                    }}
                    onDragEnd={finishWorkstreamDrag}
                    aria-label={`Drag ${item.title} to reorder`}
                    title="Drag to reorder or move to Project Folder"
                  >⠿</button>
                  <button
                    className="workstream-select"
                    onClick={() => selectWorkstream(item.id)}
                    onDoubleClick={() => locateProjectSession(item.id, projectThreads)}
                    title={item.unreadCount > 0
                      ? "Open workstream · double-click to locate unread session"
                      : item.runningCount > 0
                        ? "Open workstream · double-click to locate running session"
                        : "Open workstream"}
                  >
                    <div className="workstream-title-row">
                      <strong>{item.title}</strong>
                      <span className="workstream-title-meta">
                        {count > 0 && <span className={`badge ${item.status}`}>{item.badge}</span>}
                      </span>
                    </div>
                    {count > 0 && (
                      <div className="project-session-dots" aria-label={`${count} linked session ${count === 1 ? "status" : "statuses"}`}>
                        {projectThreads.map((thread) => (
                          <span
                            className={`project-session-dot ${thread.state}`}
                            title={`${thread.name}: ${stateCopy[thread.state]}`}
                            key={thread.id}
                          />
                        ))}
                      </div>
                    )}
                    <small>{count} linked {count === 1 ? "session" : "sessions"}</small>
                  </button>
                  {item.unreadCount > 0 && (
                    <button
                      className="project-unread-count project-unread-locate"
                      onClick={() => locateProjectSession(item.id, projectThreads, true)}
                      aria-label={`Locate ${item.unreadCount} unread completed ${item.unreadCount === 1 ? "session" : "sessions"} in ${item.title}`}
                      title="Locate unread session"
                    >{item.unreadCount > 99 ? "99+" : item.unreadCount}</button>
                  )}
                  <details className="workstream-card-menu" data-popover-menu="true">
                    <summary aria-label={`Manage ${item.title}`} onDragStart={(event) => event.preventDefault()}>•••</summary>
                    <div className="workstream-card-menu-panel">
                      <button onClick={(event) => {
                        (event.currentTarget.closest("details") as HTMLDetailsElement)?.removeAttribute("open");
                        openRenameWorkstream(item.id);
                      }}>Rename</button>
                      <button
                        className="menu-danger"
                        disabled={visibleWorkstreams.length <= 1}
                        title={visibleWorkstreams.length <= 1 ? "At least one visible workstream is required" : `Delete ${item.title}`}
                        onClick={(event) => {
                          (event.currentTarget.closest("details") as HTMLDetailsElement)?.removeAttribute("open");
                          setDeleteTaskId(item.id);
                          setDeleteTaskOpen(true);
                        }}
                      >Delete</button>
                    </div>
                  </details>
                </div>
              );
            })}
          </div>

          <section
            className={`workstream-folder ${folderOpen ? "open" : ""} ${workstreamDropTarget === "folder" ? "drop-active" : ""}`}
            onDragEnter={(event) => {
              if (!draggingWorkstream || hiddenWorkstreamIds.includes(draggingWorkstream) || visibleWorkstreams.length <= 1) return;
              event.preventDefault();
              setWorkstreamDropTarget("folder");
            }}
            onDragOver={(event) => {
              if (!draggingWorkstream || hiddenWorkstreamIds.includes(draggingWorkstream) || visibleWorkstreams.length <= 1) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setWorkstreamDropTarget("folder");
            }}
            onDragLeave={(event) => {
              const nextTarget = event.relatedTarget;
              if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
              setWorkstreamDropTarget(null);
            }}
            onDrop={(event) => {
              event.preventDefault();
              const draggedId = event.dataTransfer.getData("text/plain") || draggingWorkstream;
              if (draggedId) moveWorkstreamToFolder(draggedId);
              finishWorkstreamDrag();
            }}
          >
            <button className="folder-header" onClick={() => setFolderOpen((open) => !open)} aria-expanded={folderOpen}>
              <span className="folder-icon" aria-hidden="true">▰</span>
              <span className="folder-copy"><strong>Project Folder</strong><small>Drag projects here to hide</small></span>
              <span className="folder-counts">
                {folderUnreadCount > 0 && <span className="project-unread-count" aria-label={`${folderUnreadCount} new completed sessions in Project Folder`}>{folderUnreadCount > 99 ? "99+" : folderUnreadCount}</span>}
                <span className="folder-count">{folderWorkstreams.length}</span>
              </span>
              <span className="folder-chevron" aria-hidden="true">⌄</span>
            </button>
            {folderOpen && folderWorkstreams.length > 0 && (
              <div className="folder-items">
                {folderWorkstreams.map((item) => (
                  <div
                    className={`folder-item ${draggingWorkstream === item.id ? "dragging" : ""}`}
                    draggable
                    onDragStart={(event) => {
                      setDraggingWorkstream(item.id);
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", item.id);
                    }}
                    onDragEnd={finishWorkstreamDrag}
                    title="Drag back to My Work to restore"
                    key={item.id}
                  >
                    <strong>{item.title}</strong>
                    <span className="workstream-title-meta">
                      <span className={`badge ${item.status}`}>{item.badge}</span>
                      {item.unreadCount > 0 && <span className="project-unread-count" aria-label={`${item.unreadCount} new completed sessions`}>{item.unreadCount > 99 ? "99+" : item.unreadCount}</span>}
                      <button
                        className="folder-delete-button"
                        draggable={false}
                        onPointerDown={(event) => event.stopPropagation()}
                        onDragStart={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          setDeleteTaskId(item.id);
                          setDeleteTaskOpen(true);
                        }}
                        aria-label={`Delete ${item.title}`}
                        title={`Delete ${item.title}`}
                      >×</button>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

        </aside>

        <section
          ref={mainPanelRef}
          className={`main-panel ${draggingThreadId ? "thread-drop-enabled" : ""} ${threadDropTarget === "workstream" ? "thread-drop-active" : ""}`}
          data-drop-label={current ? `Release to add to ${current.title}` : "Release to add to this project"}
          onDragEnter={(event) => {
            if (!draggingThreadId || !current) return;
            event.preventDefault();
            setThreadDropTarget("workstream");
          }}
          onDragOver={(event) => {
            if (!draggingThreadId || !current) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setThreadDropTarget("workstream");
          }}
          onDragLeave={leaveThreadDropTarget}
          onDrop={(event) => {
            event.preventDefault();
            const threadId = draggedThreadId(event);
            if (threadId && current) {
              assignThread(threadId, current.id);
            }
            finishThreadDrag();
          }}
        >
          <div className="context-bar">
            <div className="context-title"><span className="eyebrow">Current workstream</span><h2>{current?.title}</h2><p>{current?.subtitle}</p><span className="context-summary">{currentSummary}</span></div>
            <div className="context-actions">
              {current && (
                <details className="project-link-menu" data-popover-menu="true">
                  <summary title={currentProjectRoot ?? "Choose an existing Codex project"}>{currentProjectRoot ? "Linked project" : "Link Codex project"}</summary>
                  <div className="project-link-menu-panel">
                    <div><strong>{currentProjectRoot ? "Change Codex project" : "Link a Codex project"}</strong><span>Choose a project detected from your local Codex sessions.</span></div>
                    <label className="project-link-search">
                      <span aria-hidden="true">⌕</span>
                      <input
                        type="search"
                        value={projectSearch}
                        onChange={(event) => setProjectSearch(event.target.value)}
                        placeholder="Search Codex projects"
                        aria-label="Search Codex projects"
                      />
                    </label>
                    <div className="project-link-options">
                      {filteredCodexProjects.map((project) => (
                        <button
                          className={project.root === currentProjectRoot ? "active" : ""}
                          key={project.root}
                          onClick={(event) => {
                            linkWorkstreamToProject(current.id, project.root);
                            setProjectSearch("");
                            event.currentTarget.closest("details")?.removeAttribute("open");
                          }}
                        >
                          <strong>{project.root === currentProjectRoot ? "✓ " : ""}{project.name}</strong>
                          <span>{project.root}</span>
                        </button>
                      ))}
                      {availableCodexProjects.length === 0 && <p>No local Codex projects detected yet.</p>}
                      {availableCodexProjects.length > 0 && filteredCodexProjects.length === 0 && <p>No projects match “{projectSearch.trim()}”.</p>}
                    </div>
                    {currentProjectRoot && <button className="unlink-project-button" onClick={(event) => {
                      unlinkWorkstreamProject(current.id);
                      event.currentTarget.closest("details")?.removeAttribute("open");
                    }}>Unlink project</button>}
                  </div>
                </details>
              )}
              {canCreateCodexSession && <button
                type="button" className="new-codex-session-button"
                disabled={!coreHydrated || !projectAvailability[current?.id ?? ""]?.available || Boolean(creatingSession)}
                aria-busy={creatingSession?.workstreamId === current?.id}
                onClick={() => void beginNewCodexSession()}
                aria-label={`Create a new Codex session for ${current?.title ?? "this workstream"}`}
                title={projectAvailability[current?.id ?? ""]?.label ?? "Checking project…"}
              >{creatingSession?.workstreamId === current?.id ? "Creating session…" : "＋ New Codex session"}</button>}
            </div>
          </div>


          {sessionLinkNotice && <TransientNotice className="session-link-notice" identity={sessionLinkNotice} onDismiss={() => setSessionLinkNotice(null)}>✓ {sessionLinkNotice}</TransientNotice>}

          <div className="panel-heading timeline-heading">
            <div><span className="eyebrow">Task timeline</span><h3>What this workstream needs next</h3></div>
            <button className="add-timeline-task" onClick={openTimelineTaskComposer}>＋ Add task</button>
          </div>

          {currentTimelineTasks.length === 0 && renderUnplacedProjectSessions(true)}

          {currentTimelineTasks.length > 0 ? (
            <div className="task-timeline">
              {currentTimelineTasks.map((task) => {
                const taskThreads = task.sessionIds
                  .filter((threadId) => !archivedThreads[threadId])
                  .map((threadId) => threadById.get(threadId))
                  .filter((thread): thread is LiveCodexThread => Boolean(thread));
                return (
                  <article
                    className={`timeline-item ${task.completed ? "completed" : ""} ${draggingTimelineTaskId === task.id ? "task-dragging" : ""} ${timelineReorderTarget?.id === task.id ? `drop-${timelineReorderTarget.edge}` : ""}`}
                    onDragOver={(event) => {
                      if (!draggingTimelineTaskId || draggingTimelineTaskId === task.id) return;
                      event.preventDefault();
                      event.stopPropagation();
                      event.dataTransfer.dropEffect = "move";
                      const bounds = event.currentTarget.getBoundingClientRect();
                      setTimelineReorderTarget({ id: task.id, edge: event.clientY < bounds.top + bounds.height / 2 ? "before" : "after" });
                    }}
                    onDrop={(event) => {
                      if (!draggingTimelineTaskId || !timelineReorderTarget) return;
                      event.preventDefault();
                      event.stopPropagation();
                      reorderTimelineTask(draggingTimelineTaskId, timelineReorderTarget.id, timelineReorderTarget.edge);
                      finishTimelineTaskDrag();
                    }}
                    key={task.id}
                  >
                    <button
                      className="timeline-marker"
                      onClick={() => toggleTimelineTask(task.id)}
                      aria-label={task.completed ? `Mark ${task.title} incomplete` : `Mark ${task.title} complete`}
                      title={task.completed ? "Mark incomplete" : "Mark complete"}
                    >{task.completed ? "✓" : ""}</button>
                    <div className="timeline-task-body">
                      <div className="timeline-task-title">
                        <button
                          className="timeline-task-drag-handle"
                          draggable
                          onDragStart={(event) => {
                            setDraggingTimelineTaskId(task.id);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("application/x-agenttempo-timeline-task", task.id);
                          }}
                          onDragEnd={finishTimelineTaskDrag}
                          aria-label={`Drag ${task.title} to reorder`}
                          title="Drag to reorder"
                        >⠿</button>
                        {editingTimelineTaskId === task.id ? (
                          <form className="timeline-title-edit" onSubmit={(event) => { event.preventDefault(); saveTimelineTaskTitle(task.id); }}>
                            <input
                              autoFocus
                              value={editingTimelineTaskTitle}
                              onChange={(event) => setEditingTimelineTaskTitle(event.target.value)}
                              onKeyDown={(event) => { if (event.key === "Escape") cancelEditingTimelineTask(); }}
                              aria-label={`Edit ${task.title}`}
                            />
                            <button type="button" onClick={cancelEditingTimelineTask}>Cancel</button>
                            <button type="submit" disabled={!editingTimelineTaskTitle.trim()}>Save</button>
                          </form>
                        ) : (
                          <>
                            <h4>{task.title}</h4>
                            <span>{task.completed ? "Completed" : "Not completed"}</span>
                            <div className="timeline-task-actions">
                              {canCreateCodexSession && <button
                                type="button" className="task-new-session-button task-icon-button"
                                disabled={!coreHydrated || !projectAvailability[current?.id ?? ""]?.available || Boolean(creatingSession)}
                                aria-busy={creatingSession?.taskId === task.id}
                                onClick={() => void beginNewCodexSession(task.id)}
                                aria-label={`Create a new Codex session for ${task.title}`}
                                title={projectAvailability[current?.id ?? ""]?.label ?? "Checking project…"}
                              ><NewSessionIcon /></button>}
                              <button className="task-icon-button" onClick={() => beginEditingTimelineTask(task)} aria-label={`Edit ${task.title}`} title="Edit task"><EditIcon /></button>
                              <button className="delete task-icon-button" onClick={() => deleteTimelineTask(task.id)} aria-label={`Delete ${task.title}`} title="Delete task"><DeleteIcon /></button>
                            </div>
                          </>
                        )}
                      </div>
                      <div
                        className={`timeline-session-dropzone ${timelineTaskDropTarget === task.id ? "drop-active" : ""}`}
                        onDragEnter={(event) => {
                          if (!draggingThreadId) return;
                          event.preventDefault();
                          event.stopPropagation();
                          setTimelineTaskDropTarget(task.id);
                        }}
                        onDragOver={(event) => {
                          if (!draggingThreadId) return;
                          event.preventDefault();
                          event.stopPropagation();
                          event.dataTransfer.dropEffect = task.sessionIds.includes(draggingThreadId) ? "none" : "copy";
                          setTimelineTaskDropTarget(task.id);
                        }}
                        onDragLeave={(event) => {
                          const nextTarget = event.relatedTarget;
                          if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
                          setTimelineTaskDropTarget(null);
                        }}
                        onDrop={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          const threadId = draggedThreadId(event);
                          if (threadId) addSessionToTimelineTask(task.id, threadId);
                          finishThreadDrag();
                        }}
                      >
                        {taskThreads.length > 0 ? taskThreads.map((thread) => {
                          const attention = currentAttentionByThread.get(thread.id);
                          return (
                            <div
                              className={`timeline-session-card ${thread.state} ${task.completed ? "in-completed-task" : ""} ${draggingThreadId === thread.id ? "is-dragging" : ""} ${unreadThreadIds[thread.id] ? "unread-result" : ""} ${sessionReorderTarget?.taskId === task.id && sessionReorderTarget.threadId === thread.id ? `session-drop-${sessionReorderTarget.edge}` : ""}`}
                              data-thread-id={thread.id}
                              onDragOver={(event) => {
                                if (draggingThreadSourceTaskId !== task.id || !draggingThreadId || draggingThreadId === thread.id) return;
                                event.preventDefault();
                                event.stopPropagation();
                                const bounds = event.currentTarget.getBoundingClientRect();
                                setSessionReorderTarget({ taskId: task.id, threadId: thread.id, edge: event.clientY < bounds.top + bounds.height / 2 ? "before" : "after" });
                                setTimelineTaskDropTarget(null);
                                event.dataTransfer.dropEffect = "move";
                              }}
                              onDragLeave={(event) => {
                                const nextTarget = event.relatedTarget;
                                if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
                                if (sessionReorderTarget?.taskId === task.id && sessionReorderTarget.threadId === thread.id) setSessionReorderTarget(null);
                              }}
                              onDrop={(event) => {
                                if (draggingThreadSourceTaskId !== task.id || !draggingThreadId || draggingThreadId === thread.id) return;
                                event.preventDefault();
                                event.stopPropagation();
                                const bounds = event.currentTarget.getBoundingClientRect();
                                const edge = event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
                                reorderSessionInTimelineTask(task.id, draggingThreadId, thread.id, edge);
                                finishThreadDrag();
                              }}
                              key={thread.id}
                            >
                              <button
                                className="timeline-session-drag-handle"
                                type="button"
                                draggable
                                onDragStart={(event) => startThreadDrag(event, thread.id, task.id)}
                                onDragEnd={finishThreadDrag}
                                aria-label={`Drag ${thread.name} to reorder or place in another task`}
                                title="Drag to reorder or place in another task"
                              >⠿</button>
                              <span className={`session-status-dot ${thread.state}`} aria-hidden="true" />
                              <div className="timeline-session-copy">
                                <div><strong>{thread.name}</strong><span className={`session-state ${stateTone[thread.state]}`}>{stateCopy[thread.state]}</span>{!task.completed && <ReadStateButton name={thread.name} unread={Boolean(unreadThreadIds[thread.id])} onChange={(unread) => setThreadUnread(thread.id, unread, unread ? Date.now() : undefined, !unread ? thread.latestTaskCompletedAt : undefined)} />}</div>
                                <small><span className="current-task-label">Current task</span>{thread.currentTask ?? attention?.title ?? thread.reason}</small>
                              </div>
                              <a draggable={false} href={codexThreadUrl(thread)} aria-label={`Open ${thread.name} in Codex`}>Open ↗</a>
                              <button onClick={() => removeSessionFromTimelineTask(task.id, thread.id)} aria-label={`Remove ${thread.name} from ${task.title}`} title="Remove from this task">×</button>
                            </div>
                          );
                        }) : (
                          <div className="timeline-drop-placeholder"><span>＋</span><strong>Drop session here</strong><small>The same session can appear under more than one task.</small></div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <button className="empty-timeline" onClick={openTimelineTaskComposer}>
              <span className="empty-timeline-icon">＋</span>
              <span className="empty-timeline-copy"><strong>Add the first task</strong><small>Optional · organize sessions into a timeline when you need it.</small></span>
              <span className="empty-timeline-action">Add task</span>
            </button>
          )}

          {newTimelineTaskOpen ? (
            <form ref={timelineComposerRef} className="timeline-task-form timeline-task-form-end" onSubmit={(event) => { event.preventDefault(); createTimelineTask(); }}>
              <span className="timeline-form-marker" aria-hidden="true" />
              <input
                autoFocus
                value={newTimelineTaskTitle}
                onChange={(event) => setNewTimelineTaskTitle(event.target.value)}
                placeholder="Name the next task…"
                aria-label="New timeline task name"
              />
              <button type="button" onClick={() => { setNewTimelineTaskOpen(false); setNewTimelineTaskTitle(""); }}>Cancel</button>
              <button type="submit" disabled={!newTimelineTaskTitle.trim()}>Add</button>
            </form>
          ) : currentTimelineTasks.length > 0 ? (
            <button className="timeline-add-at-end" onClick={openTimelineTaskComposer}>＋ Add next task</button>
          ) : null}

          {currentTimelineTasks.length > 0 && renderUnplacedProjectSessions()}

        </section>

        <aside
          className={`attention-panel ${draggingThreadId ? "thread-drop-enabled" : ""} ${threadDropTarget === "queue" ? "thread-drop-active" : ""}`}
          data-drop-label={draggingThreadSourceTaskId ? "Release to remove from this task" : "Release to remove from project"}
          onDragEnter={(event) => {
            if (!draggingThreadId) return;
            event.preventDefault();
            setThreadDropTarget("queue");
          }}
          onDragOver={(event) => {
            if (!draggingThreadId) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setThreadDropTarget("queue");
          }}
          onDragLeave={leaveThreadDropTarget}
          onDrop={(event) => {
            event.preventDefault();
            const threadId = draggedThreadId(event);
            const sourceTaskId = draggedThreadSourceTaskId(event);
            if (threadId) {
              if (sourceTaskId) moveTimelineSessionToQueue(sourceTaskId, threadId);
              else assignThread(threadId, "");
            }
            finishThreadDrag();
          }}
        >
          <div className="unassigned-section first-section">
            <div className="unassigned-heading"><div><span className="eyebrow">Codex sessions</span><h3>Session Queue</h3></div><span>{sessionSearch.trim() ? `${filteredUnassignedThreads.length}/${scopedQueueThreads.length}` : scopedQueueThreads.length}</span></div>
            <div className="session-scope" role="group" aria-label="Choose which sessions to show">
              <button className={sessionScope === "all" ? "active" : ""} onClick={() => setSessionScope("all")} aria-pressed={sessionScope === "all"}>All</button>
              <button className={sessionScope === "unlinked" ? "active" : ""} onClick={() => setSessionScope("unlinked")} aria-pressed={sessionScope === "unlinked"}>Unlinked</button>
            </div>
            <p>{sessionScope === "all" ? "All local sessions, including sessions already linked to a workstream." : "Only sessions that have not been linked to a workstream."}</p>
            <div className="session-queue-tools">
              <label className="session-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="search"
                  value={sessionSearch}
                  onChange={(event) => setSessionSearch(event.target.value)}
                  placeholder="Search sessions"
                  aria-label="Search all unlinked sessions"
                />
              </label>
              <button className={queueRefreshing ? "refreshing" : ""} onClick={() => void refreshSessionQueue()} disabled={queueRefreshing} title="Refresh running and needs-you sessions first; older sessions follow in the background">
                <span aria-hidden="true">↻</span>{queueRefreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
            <div className="unassigned-list">
              {visibleQueueThreads.map((thread) => (
                <div
                  className={`unassigned-row ${draggingThreadId === thread.id ? "is-dragging" : ""}`}
                  draggable
                  onDragStart={(event) => startThreadDrag(event, thread.id)}
                  onDragEnd={finishThreadDrag}
                  key={thread.id}
                >
                  <span className={`live-state-dot ${thread.state}`} />
                  <div>
                    <div className="queue-session-title">
                      <a href={codexThreadUrl(thread)} title="Open in Codex">{thread.name}<span aria-hidden="true"> ↗</span></a>
                      {(threadWorkstreamIdsById.get(thread.id)?.size ?? 0) > 0 && <ReadStateButton name={thread.name} unread={Boolean(unreadThreadIds[thread.id])} onChange={(unread) => setThreadUnread(thread.id, unread, unread ? Date.now() : undefined, !unread ? thread.latestTaskCompletedAt : undefined)} />}
                    </div>
                    <small className="queue-current-task"><span>Current</span>{thread.currentTask ?? "No current prompt detected"}</small>
                    <small>{stateCopy[thread.state]}{(threadWorkstreamIdsById.get(thread.id)?.size ?? 0) > 0
                      ? ` · ${[...(threadWorkstreamIdsById.get(thread.id) ?? [])].map((workstreamId) => workstreams.find((workstream) => workstream.id === workstreamId)?.title ?? "Linked").join(", ")}`
                      : ""}</small>
                  </div>
                  <button className="hide-session-button" onClick={() => hideThread(thread.id)} aria-label={`Hide ${thread.name}`} title="Hide from queue">×</button>
                </div>
              ))}
              {sessionSearch.trim() && filteredUnassignedThreads.length === 0 && (
                <div className="empty-session-search"><strong>No matching sessions</strong><button onClick={() => setSessionSearch("")}>Clear search</button></div>
              )}
            </div>
            {queueOverflowCount > 0 && <small className="more-unassigned">{queueOverflowCount} more {sessionSearch.trim() ? "matching" : "older"} sessions are hidden.</small>}
            {hiddenThreadCount > 0 && <button className="restore-hidden-button" onClick={() => setHiddenThreads({})}>Restore {hiddenThreadCount} hidden {hiddenThreadCount === 1 ? "session" : "sessions"}</button>}
          </div>

          <div className="running-summary"><div><span className="live-dot" /><strong>{linkedRunning} linked {linkedRunning === 1 ? "agent is" : "agents are"} running</strong></div><p>Auto-refresh reads local state only. It does not call AI or consume usage.</p></div>
        </aside>
      </section>}

      {overviewOpen && (
        <section ref={controlCenterRef} className="control-center-page" inert={!coreHydrated} tabIndex={-1} aria-label="AgentTempo control center">
          <div className="control-center-inner">
            <div className={`overview-workspace shelf-layout ${overviewSessionRailHidden ? "session-rail-hidden" : ""} ${!overviewSessionRailHidden && (aiSearchResults || contentSearchResults) ? "search-results-open" : ""}`}>
              <section className="overview-board" data-loading={liveStatus === "loading" && liveThreads.length === 0}>
                <div className="studio-loading" role="status" hidden={liveStatus !== "loading" || liveThreads.length > 0}>
                  <p>Loading your workspace…</p>
                  <div className="studio-loading-bars" aria-hidden="true"><span /><span /><span /></div>
                </div>
                <div className="project-cluster-grid">
                  {(["focus"] as OverviewLane[]).map((lane) => {
                    const laneGroups = overviewProjectGroups.filter((group) => group.lane === lane);
                    return (
                      <div className="overview-zone" key={lane}>
                        {projectTrayOpen && <button type="button" className="studio-project-scrim" tabIndex={-1} aria-label="Close Projects" onClick={() => closeProjectTray()} />}
                        <section id="studio-project-tray" className="studio-project-tray" aria-labelledby="studio-project-tray-heading" hidden={!projectTrayOpen}>
                          <h2 id="studio-project-tray-heading">On Deck</h2>
                          <StudioProjectShelf
                            projects={shelfProjectsInOrder(displayWorkstreams.filter((item) => overviewHiddenWorkstreamIds.includes(item.id) || overviewProjectLanes[item.id] === "onDeck"), overviewProjectOrderIds, overviewShelfPinnedWorkstreamIds)}
                            pinnedIds={overviewShelfPinnedWorkstreamIds} openId={shelfOpenId} onOpen={setShelfOpenId}
                            dragging={Boolean(overviewDraggingWorkstreamId)}
                            onPin={(id) => setOverviewShelfPinnedWorkstreamIds((ids) => ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id])}
                            onRestore={restoreShelfProject}
                            onPointerDrag={(event, id, title) => projectPointer.begin(event, id, title, true)}
                            renderSessions={(id) => {
                              const threads = orderedProjectSessions(id);
                              return <div id={`project-sessions-${id}`} data-overview-workstream-id={id} className="studio-shelf-sessions">{threads.length ? threads.map((thread, index) => <StudioShelfSession key={thread.id} thread={thread} unread={Boolean(unreadThreadIds[thread.id])}
                                dragging={overviewDraggingSession?.workstreamId === id && overviewDraggingSession.threadId === thread.id}
                                edge={overviewSessionReorderTarget?.workstreamId === id && overviewSessionReorderTarget.threadId === thread.id ? overviewSessionReorderTarget.edge : undefined}
                                onPointerDown={(event) => beginSessionPointerDrag(event, thread, id)}
                                onReorder={(direction) => { const target = threads[index + (direction === "before" ? -1 : 1)]; if (target) reorderOverviewSession(id, thread.id, target.id, direction); }}
                                />) : <p className="studio-shelf-empty">No sessions yet</p>}</div>;
                            }}
                          />
                        </section>
                          <div
                            id="overview-focus-projects"
                            className="overview-zone-grid focus-zone-grid"
                            data-overview-lane={lane}
                          >
                  {laneGroups.map((group) => {
                    const overviewProjectRoot = workstreamProjectRoots[group.workstream.id] ?? null;
                    const availability = projectAvailability[group.workstream.id];
                    const overviewSessionCreationPending = creatingSession?.workstreamId === group.workstream.id;
                    const overviewCodexProjectThread = [...(overviewProjectRoot
                      ? liveThreads.filter((thread) => belongsToProjectRoot(thread, overviewProjectRoot))
                      : group.projectThreads)]
                      .sort((a, b) => (b.recencyAt ?? 0) - (a.recencyAt ?? 0))[0] ?? null;
                    const overviewCodexProjectUrl = overviewCodexProjectThread
                      ? codexThreadUrl(overviewCodexProjectThread)
                      : null;
                    // Every session chosen for the board is visible. Nothing hides behind "N more".
                    const stacked = Boolean(stackedProjects[group.workstream.id]);
                    const ordered = orderedProjectSessions(group.workstream.id);
                    // Stacked: pinned sessions always lead (pins outrank everything, as on an open card);
                    // among the rest, needs you, then unread, then running.
                    const rank = (thread: LiveCodexThread) => isSessionPinned(group.workstream.id, thread.id) ? -1
                      : thread.state === "waiting" ? 0 : unreadThreadIds[thread.id] ? 1 : thread.state === "running" ? 2 : 3;
                    const visibleThreads = stacked ? ordered.map((thread, index) => ({ thread, index })).sort((a, b) => rank(a.thread) - rank(b.thread) || a.index - b.index).map(({ thread }) => thread) : ordered;
                    return (
                      <div className="studio-project-slot" data-overview-workstream-id={group.workstream.id} key={group.workstream.id}>
                      <section
                        className={`project-cluster project-status-${group.visualState} ${projectToneClass(group.workstream.id)} ${overviewThreadDropWorkstreamId === group.workstream.id ? "session-drop-active" : ""} ${overviewDraggingWorkstreamId === group.workstream.id ? "is-project-dragging" : ""}`}
                        data-overview-workstream-id={group.workstream.id}
                        data-overview-lane={group.lane}
                        data-stacked={stacked && visibleThreads.length > 1 ? "true" : undefined}
                        onPointerEnter={stacked ? (event) => { if (event.pointerType !== "touch") peekStackedCard(event.currentTarget, true); } : undefined}
                        onPointerLeave={stacked ? (event) => peekStackedCard(event.currentTarget, false) : undefined}
                        onFocus={stacked ? (event) => peekStackedCard(event.currentTarget, true, true) : undefined}
                        onBlur={stacked ? (event) => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) peekStackedCard(event.currentTarget, false); } : undefined}
                        inert={previewId === group.workstream.id}
                        data-pointer-dragging={previewId === group.workstream.id ? "restore" : undefined}
                        data-arriving={studioArrivalId === group.workstream.id}
                        data-drop-edge={studioDropMarker?.targetId === group.workstream.id ? studioDropMarker.edge : undefined}
                        data-drop-label={studioDropMarker?.targetId === group.workstream.id ? `${studioDropMarker.edge === "before" ? "Before" : "After"} ${group.workstream.title}` : undefined}
                        key={group.workstream.id}
                        onDragOver={(event) => {
                          const sessionId = draggingThreadId ?? overviewDraggingSession?.threadId;
                          if (!sessionId || overviewDraggingSession?.workstreamId === group.workstream.id) return;
                          event.preventDefault(); event.stopPropagation();
                          event.dataTransfer.dropEffect = "move";
                          setOverviewThreadDropWorkstreamId(group.workstream.id);
                        }}
                        onDragLeave={(event) => {
                          if ((event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) return;
                          setOverviewThreadDropWorkstreamId((id) => id === group.workstream.id ? null : id);
                        }}
                        onDrop={(event) => {
                          const sessionId = draggingThreadId ?? overviewDraggingSession?.threadId;
                          if (!sessionId || overviewDraggingSession?.workstreamId === group.workstream.id) return;
                          event.preventDefault(); event.stopPropagation();
                          const sourceId = overviewDraggingSession?.workstreamId ?? assignments[sessionId] ?? [...(threadWorkstreamIdsById.get(sessionId) ?? [])][0];
                          // Dropping a session onto a card is an explicit "show it here".
                          if (archivedThreads[sessionId]) setSessionBoardHidden(sessionId, false, { notify: sourceId === group.workstream.id });
                          if (sourceId && sourceId !== group.workstream.id) void moveOverviewSession(sessionId, sourceId, group.workstream.id);
                          else if (!sourceId) linkOverviewSessionToProject(sessionId, group.workstream.id);
                          finishThreadDrag(); finishOverviewSessionDrag(); setOverviewThreadDropWorkstreamId(null);
                        }}
                      >
                        <header>
                          <div
                            className="overview-project-drag-zone"
                            onPointerDown={(event) => projectPointer.begin(event, group.workstream.id, group.workstream.title, false)}
                            onKeyDown={(event) => {
                              if (!event.altKey || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
                              event.preventDefault(); event.stopPropagation();
                              const grid = event.currentTarget.closest(".overview-zone-grid");
                              const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 1;
                              const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" ? -columns : columns;
                              const index = laneGroups.findIndex((item) => item.workstream.id === group.workstream.id);
                              const destination = Math.max(0, Math.min(laneGroups.length - 1, index + delta));
                              if (destination !== index) { rememberBoardGeometry(); moveOverviewWorkstreamToSlot(group.workstream.id, lane, destination); }
                            }}
                            aria-label={`Drag ${group.workstream.title} to reposition`}
                            title="Drag Project to any grid position"
                          >
                            <button className="studio-project-grip" type="button"
                              aria-label={`Move ${group.workstream.title}`}
                              aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
                              title="Drag to move · Alt + arrow keys to reorder">⠿</button>
                            <div className="overview-project-drag-copy">
                              <span className="studio-project-mark" data-state={group.visualState} aria-hidden="true">{projectInitials(group.workstream.title)}</span>
                              <div className="studio-project-heading">
                                <h3 title={group.workstream.title}>{group.workstream.title}</h3>
                                <small>
                                  {group.waitingCount > 0 && <span data-kind="wait">{group.waitingCount} {group.waitingCount === 1 ? "needs" : "need"} you</span>}
                                  {group.unreadCount > 0 && <span data-kind="unread">{group.unreadCount} unread</span>}
                                  {group.runningCount > 0 && <span data-kind="run">{group.runningCount} running</span>}
                                  {group.attentionCount === 0 && group.runningCount === 0 && group.threads.length > 0 && <span>{group.threads.length} {group.threads.length === 1 ? "session" : "sessions"}</span>}
                                  {group.threads.length === 0 && <span>Nothing on the board</span>}
                                  {availability && !availability.available && <span>{availability.label}</span>}
                                </small>
                              </div>
                            </div>
                          </div>
                          <div className="overview-project-actions">
                            <button
                              type="button" className="overview-new-session-button overview-project-icon-action"
                              disabled={!coreHydrated || !availability?.available || Boolean(creatingSession)}
                              aria-busy={overviewSessionCreationPending}
                              onClick={() => void beginNewCodexSessionForWorkstream(group.workstream.id)}
                              aria-label={`Create a new Codex session for ${group.workstream.title}`}
                              title={overviewSessionCreationPending ? "Creating session…" : availability?.available
                                ? `Create a new Codex session in ${overviewProjectRoot}`
                                : availability?.label ?? "Checking project…"}
                            ><NewSessionIcon /></button>
                            <button
                              className="overview-project-icon-action"
                              onClick={(event) => openStudioProject(group.workstream.id, event.currentTarget)}
                              aria-expanded={studioProject?.id === group.workstream.id && studioProject.mode === "sessions"}
                              aria-label={`Hidden sessions for ${group.workstream.title}`}
                              title="Hidden sessions"
                            ><HideFromBoardIcon /></button>
                            <button
                              type="button" className="overview-project-icon-action studio-stack-toggle"
                              onClick={(event) => { const card = event.currentTarget.closest<HTMLElement>(".project-cluster"); if (card) { delete card.dataset.peek; delete card.dataset.restHeight; delete card.closest<HTMLElement>(".studio-project-slot")?.dataset.peeking; } toggleProjectStacked(group.workstream.id); }}
                              aria-pressed={stacked}
                              aria-label={stacked ? `Unstack ${group.workstream.title}` : `Stack ${group.workstream.title} to save space`}
                              title={stacked ? "Unstack: show every session" : "Stack: show only the most important session"}
                            ><StackIcon stacked={stacked} /></button>
                            {overviewCodexProjectUrl
                              ? (
                                  <a
                                    className="overview-project-icon-action"
                                    href={overviewCodexProjectUrl}
                                    draggable={false}
                                    aria-label={`Open ${group.workstream.title} in Codex`}
                                    title={overviewCodexProjectThread
                                      ? "Open the latest Session in this Codex project"
                                      : `Open ${overviewProjectRoot} in Codex`}
                                  ><OpenInCodexIcon /></a>
                                )
                              : (
                                  <button
                                    className="overview-project-icon-action"
                                    disabled={!coreHydrated || !availability?.available || Boolean(creatingSession)}
                                    onClick={() => void beginNewCodexSessionForWorkstream(group.workstream.id)}
                                    aria-label={`Open ${group.workstream.title} in Codex`}
                                    title={availability?.label ?? "Checking project…"}
                                  ><OpenInCodexIcon /></button>
                                )}
                          </div>
                        </header>
                        <div className="studio-inline-body">
                          <div id={`project-sessions-${group.workstream.id}`} className="overview-session-list studio-card-preview" style={{ "--count": visibleThreads.length } as React.CSSProperties}>
                            {visibleThreads.map((thread) => renderOverviewSession(thread, group.workstream.id))}
                            {group.threads.length === 0 && <div className="studio-empty-project">No sessions on the board yet.</div>}
                          </div>

                        </div>
                        {overviewThreadDropWorkstreamId === group.workstream.id && <div className="studio-link-target">Release to move here</div>}
                      </section>
                      </div>
                    );
                  })}
                  {laneGroups.length === 0 && <div className="studio-empty-lane">Drag a folder into the workspace to get started.</div>}
                          </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {overviewSessionRailHidden ? (
                <div className="overview-collapsed-rail overview-collapsed-rail-right" aria-label="Sessions sidebar hidden">
                  <button onClick={() => setOverviewSessionRailHidden(false)} aria-label="Show Sessions sidebar" title="Show Sessions sidebar"><SidebarToggleIcon side="right" collapsed /></button>
                </div>
              ) : <aside className="overview-session-rail">
                <div className="overview-rail-heading"><h2>Sessions</h2><div className="overview-rail-heading-actions"><span>{railAiResults ? railAiResults.length : railMessageResults ? railMessageResults.length : overviewSessionRailThreads.length}</span><button onClick={() => setOverviewSessionRailHidden(true)} aria-label="Hide Sessions sidebar" title="Hide Sessions sidebar"><SidebarToggleIcon side="right" /></button></div></div>
                <form className={`overview-content-search overview-unified-search ${aiSearchResults || contentSearchResults ? "has-results" : ""}`} onSubmit={findSessionsByContent}>
                  <label htmlFor="overview-content-search-input">Search Sessions</label>
                  <div>
                    <input
                      id="overview-content-search-input"
                      type="search"
                      name="session-search"
                      autoComplete="off"
                      value={overviewSessionRailSearch}
                      onChange={(event) => {
                        contentSearchRequestRef.current += 1;
                        setOverviewSessionRailSearch(event.target.value);
                        setContentSearchQuery(event.target.value);
                        setContentSearchResults(null);
                        setAiSearchResults(null);
                        setContentSearchError("");
                        setContentSearchInfo("");
                      }}
                      placeholder="Name, task, path, or message…"
                      maxLength={300}
                    />
                  </div>
                  <div className="overview-search-actions" aria-label="Search methods">
                    <button className={contentSearchMode === "messages" && (contentSearchLoading || contentSearchResults !== null) ? "is-active" : ""} type="submit" disabled={contentSearchLoading || overviewSessionRailSearch.trim().length < 2}><span>Messages</span><small>Keywords · local</small></button>
                    <button className={contentSearchMode === "ai" && (contentSearchLoading || aiSearchResults !== null) ? "is-active" : ""} type="button" onClick={() => void searchSessionArchive("ai")} disabled={contentSearchLoading || overviewSessionRailSearch.trim().length < 2}><span>AI search</span><small>Related · OpenAI</small></button>
                    <button className={contentSearchMode === "deep" && (contentSearchLoading || aiSearchResults !== null) ? "is-active" : ""} type="button" onClick={() => void searchSessionArchive("deep")} disabled={contentSearchLoading || overviewSessionRailSearch.trim().length < 2}><span>Deeper search</span><small>Broader · OpenAI</small></button>
                  </div>
                  <details className="studio-search-privacy"><summary>AI billing &amp; privacy</summary><p>AI modes use OpenAI API billing. Only the query and matching excerpts are sent. Conversation previews stay local.</p>{contentSearchInfo && !contentSearchLoading && <small className="usage-note overview-search-meta" role="status">{contentSearchInfo}</small>}</details>
                  {contentSearchLoading && <div className="overview-search-status is-loading" role="status"><span className="overview-search-spinner" aria-hidden="true" /><span>{contentSearchMode === "messages" ? "Searching messages…" : contentSearchMode === "deep" ? "Searching more deeply…" : "Finding related Sessions…"}<small>The first search may take longer while the local index is built.</small></span></div>}
                  {(contentSearchResults || aiSearchResults) && !contentSearchLoading && <div className="overview-search-results-bar"><span>{contentSearchMode === "messages" ? "Message matches" : contentSearchMode === "deep" ? "Deeper search results" : "AI search results"}</span><button className="overview-content-search-clear" type="button" onClick={() => { contentSearchRequestRef.current += 1; setContentSearchResults(null); setAiSearchResults(null); setContentSearchError(""); setContentSearchInfo(""); }}>Back to index</button></div>}
                  {contentSearchError && <small role="alert">{contentSearchError}</small>}
                </form>
                <div className="overview-session-rail-list" aria-busy={contentSearchLoading}>
                  {aiSearchResults || contentSearchResults ? <SessionSearchResults
                    key={`${contentSearchMode}:${contentSearchQuery}`} query={contentSearchQuery} mode={contentSearchMode}
                    results={railAiResults ? railAiResults.map((result) => ({ ...result, title: result.sessionTitle })) : (railMessageResults ?? []).map((result) => ({ ...result, evidence: result.snippet }))}
                    projectsFor={(id) => [...(threadWorkstreamIdsById.get(id) ?? [])].flatMap((projectId) => { const name = displayWorkstreams.find((item) => item.id === projectId)?.title; return name ? [name] : []; })}
                    onPointerDrag={(event, id, title) => beginSessionPointerDrag(event, threadById.get(id) ?? { id, name: title, state: "stale", reason: "Found in conversation search" }, null, "copy")}
                  /> : overviewSessionRailVisibleThreads.map((thread) => {
                    const signal = sessionSignal(thread.state, Boolean(unreadThreadIds[thread.id]));
                    const linkedProjectNames = [...(threadWorkstreamIdsById.get(thread.id) ?? [])]
                      .map((workstreamId) => displayWorkstreams.find((workstream) => workstream.id === workstreamId)?.title)
                      .filter((title): title is string => Boolean(title));
                    return (
                      <div
                        className={`overview-session-rail-item ${draggingThreadId === thread.id ? "is-dragging" : ""}`}
                        data-thread-id={thread.id}
                        data-session-signal={signal.kind}
                        onPointerDown={(event) => beginSessionPointerDrag(event, thread, null, "copy")}
                        key={thread.id}
                        title="Drag onto a project"
                      >
                        <SessionStatusMark state={thread.state} unread={Boolean(unreadThreadIds[thread.id])} />
                        <span>
                          <span className="studio-rail-title"><strong>{thread.name}</strong><time>{relativeAge(thread, Date.now())}</time></span>
                          <small>{sessionPreview(thread)}</small>
                          <em className="studio-session-meta">
                            <span className="studio-session-project">{linkedProjectNames.length > 0 ? linkedProjectNames.join(", ") : "Unlinked"}</span>
                            <span className="studio-session-status">{signal.kind === "ready" ? "Done" : signal.label}</span>
                          </em>
                        </span>
                        <a className="studio-rail-open" href={codexThreadUrl(thread)} draggable={false} aria-label={`Open ${thread.name} in Codex`} title="Open in Codex"><OpenInCodexIcon /></a>
                      </div>
                    );
                  })}
                  {railAiResults && railAiResults.length === 0 && <div className="overview-rail-empty">No matching Session could be verified. Try another detail or Deeper search.</div>}
                  {!railAiResults && railMessageResults && railMessageResults.length === 0 && <div className="overview-rail-empty">No conversations matched. Try a name, amount, or another detail.</div>}
                  {!aiSearchResults && !contentSearchResults && overviewSessionRailThreads.length === 0 && <div className="overview-rail-empty">No matching sessions</div>}
                  {!aiSearchResults && !contentSearchResults && overviewSessionRailThreads.length > overviewSessionRailVisibleThreads.length && (
                    <div className="overview-rail-empty">{overviewSessionRailThreads.length - overviewSessionRailVisibleThreads.length} more Sessions are indexed. Search to narrow the list.</div>
                  )}
                </div>
              </aside>}
            </div>

          </div>
        </section>
      )}

      {studioProject && studioGroup && <StudioSheet title={studioProject.mode === "move" ? `Move ${studioGroup.workstream.title}` : `Hidden from ${studioGroup.workstream.title}`}
        subtitle={studioProject.mode === "move" ? "Choose a workspace position, or put this project on the folder shelf."
          : studioHiddenThreads.length ? `${studioHiddenThreads.length} hidden · most recently hidden first` : "Nothing hidden"}
        anchor={studioProject.anchor} compact={studioProject.mode === "move"} onClose={closeStudioProject}>
        {studioProject.mode === "move" ? <form className="studio-move-form" onSubmit={(event) => {
          event.preventDefault(); moveOverviewWorkstreamToSlot(studioProject.id, studioMoveLane, studioMoveLane === "onDeck" ? 0 : studioMoveIndex); closeStudioProject();
        }}>
          <label>Section<select aria-label="Section" value={studioMoveLane} onChange={(event) => { setStudioMoveLane(event.target.value as OverviewLane); setStudioMoveIndex(0); }}>
            <option value="focus">Workspace</option><option value="onDeck">Folder shelf</option>
          </select></label>
          {studioMoveLane === "focus" && <label>Position<select aria-label="Position" value={studioMoveIndex} onChange={(event) => setStudioMoveIndex(Number(event.target.value))}>
            {overviewProjectGroups.filter((group) => group.lane === studioMoveLane && group.workstream.id !== studioProject.id)
              .map((group, index) => <option key={group.workstream.id} value={index}>Before {group.workstream.title}</option>)}
            <option value={overviewProjectGroups.filter((group) => group.lane === studioMoveLane && group.workstream.id !== studioProject.id).length}>At the end</option>
          </select></label>}
          <div className="studio-move-footer"><button type="button" className="studio-remove-project" onClick={() => { removeOverviewWorkstream(studioProject.id); closeStudioProject(); }}>Remove from board</button><button type="submit" className="studio-primary">Move project</button></div>
        </form> : <>
          <div id={`studio-project-list-${studioGroup.workstream.id}`} className="studio-sheet-list studio-hidden-list">
            {studioHiddenThreads.map((thread) => renderHiddenSession(thread, studioGroup.workstream.id))}
            {studioHiddenThreads.length === 0 && <p className="studio-sheet-empty">Nothing is hidden here.<br />Hover a session on the board and press its hide button, or press E.</p>}
          </div>
        </>}
      </StudioSheet>}
      {coreHydrated && <InteractionHints />}
      {coreHydrated && <ProjectFind enabled={coreHydrated} projects={sessionsInSavedOrder(displayWorkstreams,overviewProjectOrderIds).map((project) => ({id:project.id,title:project.title,stored:overviewHiddenWorkstreamIds.includes(project.id) || overviewProjectLanes[project.id]==="onDeck"}))}
        onOpen={() => { finishStudioProjectDrag(); finishOverviewSessionDrag(); finishThreadDrag(); setStudioProject(null); setShelfOpenId(null); setExpandedProjects({}); setOverviewOpen(true); }}
        onLocate={locateProjectInOverview} />}
      {studioDragging && !restoringId && !overviewDraggingSession && <TransientNotice className="studio-drag-guidance" identity={overviewDraggingWorkstreamId || draggingThreadId}>
        {overviewDraggingWorkstreamId ? studioDropMarker?.targetId
          ? `${studioDropMarker.edge === "before" ? "Before" : "After"} ${workstreams.find((item) => item.id === studioDropMarker.targetId)?.title ?? "project"} · Workspace`
          : "Drop on Projects to move to On Deck · Esc to cancel"
          : "Drop onto a project to place this session"}
      </TransientNotice>}
      {studioNotice && !studioDragging && <TransientNotice className="studio-board-notice" identity={studioNotice} persistent={Boolean(studioNotice.retryCreation)} duration={studioNotice.undo ? 6000 : 3000} onDismiss={() => setStudioNotice(null)}>
        <span>{studioNotice.text}</span>
        {studioNotice.undo && <button onClick={studioNotice.undo}>Undo</button>}
        {studioNotice.retryCreation && <button onClick={studioNotice.retryCreation}>Start new session</button>}
        <button aria-label="Dismiss board message" onClick={() => setStudioNotice(null)}>×</button>
      </TransientNotice>}

      {overviewProjectLinkTarget && (
        <div className="modal-backdrop" onMouseDown={() => setOverviewProjectLinkWorkstreamId(null)}>
          <section className="review-modal project-link-modal" onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="link-codex-project-title">
            <div className="modal-header">
              <div><span className="eyebrow">Project connection</span><h2 id="link-codex-project-title">Link “{overviewProjectLinkTarget.title}”</h2></div>
              <button onClick={() => setOverviewProjectLinkWorkstreamId(null)} aria-label="Close">×</button>
            </div>
            <p className="create-task-intro">Choose one saved Codex project. This link is used for creating new Sessions and finding the latest Session to open.</p>
            <label className="project-link-search modal-project-search">
              <span aria-hidden="true">⌕</span>
              <input
                autoFocus
                type="search"
                value={projectSearch}
                onChange={(event) => setProjectSearch(event.target.value)}
                placeholder="Search by project name or path"
                aria-label="Search Codex projects"
              />
            </label>
            <div className="modal-project-options">
              {filteredCodexProjects.map((project) => (
                <button
                  key={project.root}
                  className={workstreamProjectRoots[overviewProjectLinkTarget.id] === project.root ? "selected" : ""}
                  onClick={() => {
                    linkWorkstreamToProject(overviewProjectLinkTarget.id, project.root);
                    setOverviewProjectLinkWorkstreamId(null);
                    setProjectSearch("");
                  }}
                >
                  <strong>{project.name}</strong>
                  <span>{project.root}</span>
                </button>
              ))}
              {filteredCodexProjects.length === 0 && <p>No matching saved Codex projects.</p>}
            </div>
            <div className="modal-actions">
              {workstreamProjectRoots[overviewProjectLinkTarget.id] && <button className="secondary" onClick={() => {
                unlinkWorkstreamProject(overviewProjectLinkTarget.id);
                setOverviewProjectLinkWorkstreamId(null);
              }}>Remove link</button>}
              <button className="secondary" onClick={() => setOverviewProjectLinkWorkstreamId(null)}>Cancel</button>
            </div>
          </section>
        </div>
      )}

      {newTaskOpen && (
        <div className="modal-backdrop" onMouseDown={() => setNewTaskOpen(false)}>
          <section className="review-modal create-task-modal" onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Create workstream">
            <div className="modal-header"><div><span className="eyebrow">Human workstream</span><h2>Create Workstream</h2></div><button onClick={() => setNewTaskOpen(false)} aria-label="Close">×</button></div>
            <p className="create-task-intro">One workstream can contain multiple Codex sessions. You decide when the work is complete.</p>
            <label className="field-label"><span>Name</span><input autoFocus value={newTaskTitle} onChange={(event) => setNewTaskTitle(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") createWorkstream(); }} placeholder="e.g. Produce the GitHub video" /></label>
            <label className="field-label"><span>Description (optional)</span><input value={newTaskSubtitle} onChange={(event) => setNewTaskSubtitle(event.target.value)} placeholder="e.g. Script, recording, and final edit" /></label>
            <div className="local-save-note">Workstream names and session links are stored only in this browser on this Mac.</div>
            <div className="modal-actions"><button className="secondary" onClick={() => setNewTaskOpen(false)}>Cancel</button><button className="primary" onClick={createWorkstream} disabled={!newTaskTitle.trim()}>Create</button></div>
          </section>
        </div>
      )}

      {deleteTaskOpen && deleteTarget && (
        <div className="modal-backdrop" onMouseDown={() => { setDeleteTaskOpen(false); setDeleteTaskId(null); }}>
          <section className="review-modal delete-task-modal" onMouseDown={(event) => event.stopPropagation()} role="alertdialog" aria-modal="true" aria-labelledby="delete-workstream-title" aria-describedby="delete-workstream-description">
            <div className="modal-header"><div><span className="eyebrow">Delete workstream</span><h2 id="delete-workstream-title">Delete “{deleteTarget.title}”?</h2></div><button onClick={() => { setDeleteTaskOpen(false); setDeleteTaskId(null); }} aria-label="Close">×</button></div>
            <p className="create-task-intro" id="delete-workstream-description">This removes the workstream from My Work. The Codex sessions themselves will not be deleted.</p>
            <div className="delete-summary"><strong>{deleteTargetThreads.length}</strong><span>{deleteTargetReleaseCount === 0 ? "session links will be removed; shared sessions stay linked elsewhere" : `${deleteTargetReleaseCount} ${deleteTargetReleaseCount === 1 ? "session" : "sessions"} will become unlinked`}</span></div>
            <div className="modal-actions"><button className="secondary" onClick={() => { setDeleteTaskOpen(false); setDeleteTaskId(null); }}>Cancel</button><button className="primary danger-primary" onClick={deleteCurrentWorkstream}>Delete workstream</button></div>
          </section>
        </div>
      )}

      {unlinkAllTarget && (
        <div className="modal-backdrop" onMouseDown={() => setUnlinkAllWorkstreamId(null)}>
          <section className="review-modal delete-task-modal" onMouseDown={(event) => event.stopPropagation()} role="alertdialog" aria-modal="true" aria-labelledby="unlink-all-title" aria-describedby="unlink-all-description">
            <div className="modal-header"><div><span className="eyebrow">Unplaced Sessions</span><h2 id="unlink-all-title">Unlink all unplaced Sessions from “{unlinkAllTarget.title}”?</h2></div><button onClick={() => setUnlinkAllWorkstreamId(null)} aria-label="Close">×</button></div>
            <p className="create-task-intro" id="unlink-all-description">This removes only the Sessions currently waiting to be placed. Sessions already allocated to timeline Tasks remain linked, and the Codex Sessions themselves will not be deleted.</p>
            <div className="delete-summary"><strong>{unlinkAllTargetThreads.length}</strong><span>{unlinkAllReleaseCount === 0 ? "session links will be removed; all Sessions remain linked to other Projects" : `${unlinkAllReleaseCount} ${unlinkAllReleaseCount === 1 ? "Session" : "Sessions"} will become unlinked`}</span></div>
            <div className="modal-actions"><button className="secondary" onClick={() => setUnlinkAllWorkstreamId(null)}>Cancel</button><button className="primary danger-primary" onClick={unlinkAllWorkstreamSessions}>Unlink unplaced Sessions</button></div>
          </section>
        </div>
      )}

      {renameTaskOpen && renameTarget && (
        <div className="modal-backdrop" onMouseDown={() => { setRenameTaskOpen(false); setRenameTaskId(null); }}>
          <section className="review-modal rename-task-modal" onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Rename workstream">
            <div className="modal-header"><div><span className="eyebrow">Workstream details</span><h2>Rename “{renameTarget.title}”</h2></div><button onClick={() => { setRenameTaskOpen(false); setRenameTaskId(null); }} aria-label="Close">×</button></div>
            <label className="field-label"><span>Name</span><input autoFocus value={renameTaskTitle} onChange={(event) => setRenameTaskTitle(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") renameCurrentWorkstream(); }} /></label>
            <label className="field-label"><span>Description</span><input value={renameTaskSubtitle} onChange={(event) => setRenameTaskSubtitle(event.target.value)} /></label>
            <div className="modal-actions"><button className="secondary" onClick={() => { setRenameTaskOpen(false); setRenameTaskId(null); }}>Cancel</button><button className="primary" onClick={renameCurrentWorkstream} disabled={!renameTaskTitle.trim()}>Save changes</button></div>
          </section>
        </div>
      )}
    </main>
  );
}
