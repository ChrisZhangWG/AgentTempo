"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Status = "focus" | "attention" | "running";
type LiveState = "running" | "waiting" | "completed" | "stale";
type NotificationMode = "quiet" | "balanced" | "immediate";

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
  id: string;
  name: string;
  cwd?: string | null;
  state: LiveState;
  reason: string;
  waitingKind?: "approval" | "userInput";
  recencyAt?: number;
  currentTask?: string | null;
  evidence?: string[];
};

const initialWorkstreams: Workstream[] = [
  { id: "agenttempo", title: "AgentTempo Development", subtitle: "Prototype and live Codex integration", status: "focus", badge: "No sessions linked" },
  { id: "publishing", title: "Content Publishing", subtitle: "Writing, visuals, and release work", status: "focus", badge: "No sessions linked" },
  { id: "research", title: "Research Work", subtitle: "Reading, analysis, and reporting", status: "focus", badge: "No sessions linked" },
];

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

function belongsToCodexNewProject(thread: LiveCodexThread, newProjectRoot: string | null) {
  if (!newProjectRoot) return false;
  const cwd = thread.cwd?.replace(/\/+$/, "");
  return cwd === newProjectRoot || cwd?.startsWith(`${newProjectRoot}/`) === true;
}

export default function Home() {
  const [workstreams, setWorkstreams] = useState<Workstream[]>(initialWorkstreams);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [timelineTasks, setTimelineTasks] = useState<TimelineTask[]>([]);
  const [hiddenThreads, setHiddenThreads] = useState<Record<string, boolean>>({});
  const [hiddenWorkstreamIds, setHiddenWorkstreamIds] = useState<string[]>([]);
  const [storageReady, setStorageReady] = useState(false);
  const [selected, setSelected] = useState(initialWorkstreams[0].id);
  const [liveStatus, setLiveStatus] = useState<"loading" | "connected" | "unavailable">("loading");
  const [liveThreads, setLiveThreads] = useState<LiveCodexThread[]>([]);
  const [liveGeneratedAt, setLiveGeneratedAt] = useState<string | null>(null);
  const [codexNewProjectRoot, setCodexNewProjectRoot] = useState<string | null>(null);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [renameTaskOpen, setRenameTaskOpen] = useState(false);
  const [deleteTaskOpen, setDeleteTaskOpen] = useState(false);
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
  const [folderOpen, setFolderOpen] = useState(false);
  const [draggingThreadId, setDraggingThreadId] = useState<string | null>(null);
  const [draggingThreadSourceTaskId, setDraggingThreadSourceTaskId] = useState<string | null>(null);
  const [threadDropTarget, setThreadDropTarget] = useState<"workstream" | "queue" | null>(null);
  const [timelineTaskDropTarget, setTimelineTaskDropTarget] = useState<string | null>(null);
  const [draggingTimelineTaskId, setDraggingTimelineTaskId] = useState<string | null>(null);
  const [timelineReorderTarget, setTimelineReorderTarget] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  const [sessionScope, setSessionScope] = useState<"all" | "unlinked">("all");
  const [sessionSearch, setSessionSearch] = useState("");
  const [queueRefreshing, setQueueRefreshing] = useState(false);
  const [notificationMode, setNotificationMode] = useState<NotificationMode>("balanced");
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">("default");
  const [unreadThreadIds, setUnreadThreadIds] = useState<Record<string, boolean>>({});
  const refreshInFlight = useRef(false);
  const timelineComposerRef = useRef<HTMLFormElement | null>(null);
  const previousThreadStates = useRef<Record<string, LiveState>>({});
  const hasObservedThreadStates = useRef(false);
  const disconnectNotified = useRef(false);
  const autoRouteKnownThreadIds = useRef<Set<string>>(new Set());
  const autoRouteBaselineExists = useRef(false);

  const threadById = useMemo(() => new Map(liveThreads.map((thread) => [thread.id, thread])), [liveThreads]);

  const displayWorkstreams = useMemo(() => workstreams.map((item) => {
    const assigned = Object.entries(assignments)
      .filter(([, workstreamId]) => workstreamId === item.id)
      .map(([threadId]) => threadById.get(threadId))
      .filter((thread): thread is LiveCodexThread => Boolean(thread));
    if (assigned.length === 0) return { ...item, status: "focus" as const, badge: "No sessions linked", hasUnreadResult: false, unreadCount: 0 };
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
    };
  }), [assignments, threadById, unreadThreadIds, workstreams]);

  const visibleWorkstreams = displayWorkstreams.filter((item) => !hiddenWorkstreamIds.includes(item.id));
  const folderWorkstreams = displayWorkstreams.filter((item) => hiddenWorkstreamIds.includes(item.id));
  const folderUnreadCount = folderWorkstreams.reduce((total, item) => total + item.unreadCount, 0);
  const current = visibleWorkstreams.find((item) => item.id === selected) ?? visibleWorkstreams[0] ?? displayWorkstreams[0];
  const isCurrentNewProject = current?.title.trim().toLocaleLowerCase() === "new project";
  const newCodexSessionUrl = codexNewProjectRoot
    ? `codex://threads/new?path=${encodeURIComponent(codexNewProjectRoot)}`
    : null;
  const renameTarget = workstreams.find((item) => item.id === renameTaskId);
  const deleteTarget = displayWorkstreams.find((item) => item.id === deleteTaskId);
  const deleteTargetThreads = liveThreads.filter((thread) => assignments[thread.id] === deleteTaskId);
  const currentThreads = liveThreads.filter((thread) => assignments[thread.id] === current?.id);
  const currentTimelineTasks = timelineTasks.filter((task) => task.workstreamId === current?.id);
  const placedCurrentThreadIds = new Set(currentTimelineTasks.flatMap((task) => task.sessionIds));
  const unplacedCurrentThreads = currentThreads.filter((thread) => !placedCurrentThreadIds.has(thread.id));
  const linkedThreads = liveThreads.filter((thread) => Boolean(assignments[thread.id]));
  const linkedRunning = linkedThreads.filter((thread) => thread.state === "running").length;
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

  const attentionItems = useMemo(() => liveThreads.flatMap((thread) => {
    const workstreamId = assignments[thread.id];
    if (!workstreamId || !["waiting", "completed"].includes(thread.state)) return [];
    const waitingTitle = thread.waitingKind === "approval"
      ? "Approval required"
      : thread.waitingKind === "userInput"
        ? "Your input is required"
        : "Action required";
    return [{
      thread,
      workstreamId,
      title: thread.state === "waiting" ? waitingTitle : "Result ready for review",
      priority: thread.state === "waiting" ? "decision" : "review",
    }];
  }), [assignments, liveThreads]);
  const currentAttentionByThread = new Map(attentionItems
    .filter((item) => item.workstreamId === current?.id)
    .map((item) => [item.thread.id, item]));

  const sortedLiveThreads = useMemo(() => [...liveThreads].sort((a, b) => {
      const rank: Record<LiveState, number> = { running: 0, waiting: 1, completed: 2, stale: 3 };
      return rank[a.state] - rank[b.state] || (b.recencyAt ?? 0) - (a.recencyAt ?? 0);
    }), [liveThreads]);
  const allUnassignedThreads = useMemo(
    () => sortedLiveThreads.filter((thread) => !assignments[thread.id]),
    [assignments, sortedLiveThreads],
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
      workstreams.find((workstream) => workstream.id === assignments[thread.id])?.title ?? "",
    ].some((value) => value.toLocaleLowerCase().includes(query)));
  }, [assignments, scopedQueueThreads, sessionSearch, workstreams]);
  const visibleQueueThreads = filteredUnassignedThreads.slice(0, sessionSearch.trim() ? 20 : 7);
  const queueOverflowCount = Math.max(0, filteredUnassignedThreads.length - visibleQueueThreads.length);
  const hiddenThreadCount = sortedLiveThreads.length - allVisibleThreads.length;

  useEffect(() => {
    const loadSavedState = window.setTimeout(() => {
      try {
        const savedWorkstreams = window.localStorage.getItem("hwm.workstreams.v1");
        const savedAssignments = window.localStorage.getItem("hwm.assignments.v1");
        const savedTimelineTasks = window.localStorage.getItem("hwm.timeline-tasks.v1");
        const savedHiddenThreads = window.localStorage.getItem("hwm.hidden-threads.v1");
        const savedHiddenWorkstreams = window.localStorage.getItem("hwm.hidden-workstreams.v1");
        const savedNotificationMode = window.localStorage.getItem("hwm.notification-mode.v1");
        const savedAutoRouteKnownThreads = window.localStorage.getItem(AUTO_ROUTE_KNOWN_THREADS_KEY);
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
        if (savedHiddenThreads) setHiddenThreads(JSON.parse(savedHiddenThreads));
        if (savedHiddenWorkstreams) {
          const parsedHiddenWorkstreams = JSON.parse(savedHiddenWorkstreams);
          if (Array.isArray(parsedHiddenWorkstreams)) setHiddenWorkstreamIds(parsedHiddenWorkstreams);
        }
        if (["quiet", "balanced", "immediate"].includes(savedNotificationMode ?? "")) {
          setNotificationMode(savedNotificationMode as NotificationMode);
        }
        if (savedAutoRouteKnownThreads) {
          const parsedKnownThreadIds = JSON.parse(savedAutoRouteKnownThreads);
          if (Array.isArray(parsedKnownThreadIds)) {
            autoRouteKnownThreadIds.current = new Set(parsedKnownThreadIds.filter((id): id is string => typeof id === "string"));
            autoRouteBaselineExists.current = true;
          }
        }
      } catch {
        // Keep the default local state when saved browser data cannot be read.
      } finally {
        setStorageReady(true);
      }
    }, 0);
    return () => window.clearTimeout(loadSavedState);
  }, []);

  useEffect(() => {
    if (!storageReady) return;
    window.localStorage.setItem("hwm.workstreams.v1", JSON.stringify(workstreams));
    window.localStorage.setItem("hwm.assignments.v1", JSON.stringify(assignments));
    window.localStorage.setItem("hwm.timeline-tasks.v1", JSON.stringify(timelineTasks));
    window.localStorage.setItem("hwm.hidden-threads.v1", JSON.stringify(hiddenThreads));
    window.localStorage.setItem("hwm.hidden-workstreams.v1", JSON.stringify(hiddenWorkstreamIds));
    window.localStorage.setItem("hwm.notification-mode.v1", notificationMode);
  }, [assignments, hiddenThreads, hiddenWorkstreamIds, notificationMode, storageReady, timelineTasks, workstreams]);

  useEffect(() => {
    if (!storageReady || liveThreads.length === 0) return;
    if (!autoRouteBaselineExists.current) {
      autoRouteKnownThreadIds.current = new Set(liveThreads.map((thread) => thread.id));
      autoRouteBaselineExists.current = true;
      window.localStorage.setItem(AUTO_ROUTE_KNOWN_THREADS_KEY, JSON.stringify([...autoRouteKnownThreadIds.current]));
      return;
    }

    const newThreads = liveThreads.filter((thread) => !autoRouteKnownThreadIds.current.has(thread.id));
    if (newThreads.length === 0) return;
    newThreads.forEach((thread) => autoRouteKnownThreadIds.current.add(thread.id));
    window.localStorage.setItem(AUTO_ROUTE_KNOWN_THREADS_KEY, JSON.stringify([...autoRouteKnownThreadIds.current]));

    const routableThreads = newThreads.filter((thread) => belongsToCodexNewProject(thread, codexNewProjectRoot));
    if (routableThreads.length === 0) return;
    const existingTarget = workstreams.find((workstream) => workstream.title.trim().toLocaleLowerCase() === "new project");
    const targetId = existingTarget?.id ?? `auto-new-project-${Date.now()}`;
    const timer = window.setTimeout(() => {
      if (!existingTarget) {
        setWorkstreams((items) => [...items, {
          id: targetId,
          title: "New project",
          subtitle: "Automatically linked from Codex",
          status: "focus",
          badge: "No sessions linked",
        }]);
      }
      setAssignments((currentAssignments) => {
        const next = { ...currentAssignments };
        for (const thread of routableThreads) {
          if (!next[thread.id]) next[thread.id] = targetId;
        }
        return next;
      });
      setHiddenThreads((items) => {
        const next = { ...items };
        routableThreads.forEach((thread) => delete next[thread.id]);
        return next;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [codexNewProjectRoot, liveThreads, storageReady, workstreams]);

  useEffect(() => {
    if (!storageReady) return;
    const links = Object.entries(assignments).flatMap(([threadId, workstreamId]) => {
      const workstream = workstreams.find((item) => item.id === workstreamId);
      return workstream ? [{ threadId, workstreamId, workstreamTitle: workstream.title }] : [];
    });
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
  }, [assignments, current?.id, notificationMode, storageReady, workstreams]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setNotificationPermission("Notification" in window ? window.Notification.permission : "unsupported");
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const refreshLiveCodex = useCallback(async (showLoading = false, activeFirst = false) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    if (showLoading) setLiveStatus("loading");
    try {
      const endpoint = activeFirst
        ? "http://127.0.0.1:4319/api/codex-sessions?priority=active"
        : "http://127.0.0.1:4319/api/codex-sessions";
      const response = await fetch(endpoint, { cache: "no-store" });
      if (!response.ok) throw new Error(`Adapter returned ${response.status}`);
      const result = await response.json();
      setLiveThreads(Array.isArray(result.threads) ? result.threads : []);
      setLiveGeneratedAt(result.generatedAt ?? null);
      setCodexNewProjectRoot(typeof result.config?.newProjectRoot === "string" ? result.config.newProjectRoot : null);
      setLiveStatus("connected");
    } catch {
      setLiveStatus("unavailable");
    } finally {
      refreshInFlight.current = false;
    }
  }, []);

  const showSystemNotification = useCallback((title: string, body: string, tag: string, threadId?: string) => {
    void fetch("http://127.0.0.1:4319/api/native-alert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, body }),
    }).then((response) => {
      if (!response.ok) throw new Error(`Native alert returned ${response.status}`);
    }).catch(() => {
      if (notificationPermission !== "granted") return;
      const alert = new window.Notification(title, { body, tag, silent: false });
      alert.onclick = () => {
        window.focus();
        if (threadId) window.location.href = `codex://threads/${encodeURIComponent(threadId)}`;
        alert.close();
      };
    });
  }, [notificationPermission]);

  useEffect(() => {
    if (liveThreads.length === 0) return;
    const nextStates = Object.fromEntries(liveThreads.map((thread) => [thread.id, thread.state])) as Record<string, LiveState>;
    if (!hasObservedThreadStates.current) {
      previousThreadStates.current = nextStates;
      hasObservedThreadStates.current = true;
      return;
    }

    const newlyUnreadThreadIds: string[] = [];
    for (const thread of liveThreads) {
      const previousState = previousThreadStates.current[thread.id];
      if (!previousState || previousState === thread.state) continue;
      const workstreamId = assignments[thread.id];
      if (thread.state === "completed" && workstreamId) {
        newlyUnreadThreadIds.push(thread.id);
      }
    }

    previousThreadStates.current = nextStates;
    if (newlyUnreadThreadIds.length > 0) {
      const timer = window.setTimeout(() => {
        setUnreadThreadIds((items) => ({
          ...items,
          ...Object.fromEntries(newlyUnreadThreadIds.map((threadId) => [threadId, true])),
        }));
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [assignments, liveThreads]);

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

  useEffect(() => {
    const firstRefresh = window.setTimeout(() => void refreshLiveCodex(true), 0);
    const timer = window.setInterval(() => void refreshLiveCodex(false), 15_000);
    return () => {
      window.clearTimeout(firstRefresh);
      window.clearInterval(timer);
    };
  }, [refreshLiveCodex]);

  useEffect(() => {
    const tabId = window.crypto.randomUUID();
    const presence = new EventSource(`http://127.0.0.1:4319/api/page-presence?tabId=${encodeURIComponent(tabId)}`);
    return () => presence.close();
  }, []);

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
      "This banner and Boop come directly from the local Adapter.",
      `agenttempo-sound-test-${Date.now()}`,
    );
  }

  function markThreadRead(threadId: string) {
    setUnreadThreadIds((items) => {
      if (!items[threadId]) return items;
      const next = { ...items };
      delete next[threadId];
      return next;
    });
  }

  function selectWorkstream(workstreamId: string) {
    setSelected(workstreamId);
  }

  function assignThread(threadId: string, workstreamId: string) {
    setAssignments((currentAssignments) => {
      const next = { ...currentAssignments };
      const previousWorkstreamId = next[threadId];
      if (previousWorkstreamId && previousWorkstreamId !== workstreamId) {
        setTimelineTasks((tasks) => tasks.map((task) => task.workstreamId === previousWorkstreamId
          ? { ...task, sessionIds: task.sessionIds.filter((id) => id !== threadId) }
          : task));
      }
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
    if (!hasAnotherPlacement) assignThread(threadId, "");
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

  function reorderWorkstream(draggedId: string, targetId: string) {
    if (draggedId === targetId) return;
    setWorkstreams((items) => {
      const from = items.findIndex((item) => item.id === draggedId);
      const to = items.findIndex((item) => item.id === targetId);
      if (from < 0 || to < 0) return items;
      const next = [...items];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function finishWorkstreamDrag() {
    setDraggingWorkstream(null);
    setWorkstreamDropTarget(null);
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

  function restoreWorkstream(workstreamId: string, targetId?: string) {
    setHiddenWorkstreamIds((ids) => ids.filter((id) => id !== workstreamId));
    if (targetId) reorderWorkstream(workstreamId, targetId);
  }

  function deleteCurrentWorkstream() {
    if (!deleteTarget) return;
    const targetIsVisible = visibleWorkstreams.some((item) => item.id === deleteTarget.id);
    if (targetIsVisible && visibleWorkstreams.length <= 1) return;
    const deletedId = deleteTarget.id;
    const releasedThreadIds = Object.entries(assignments)
      .filter(([, workstreamId]) => workstreamId === deletedId)
      .map(([threadId]) => threadId);
    const remaining = workstreams.filter((item) => item.id !== deletedId);
    setWorkstreams(remaining);
    setAssignments((currentAssignments) => Object.fromEntries(
      Object.entries(currentAssignments).filter(([, workstreamId]) => workstreamId !== deletedId),
    ));
    setHiddenWorkstreamIds((ids) => ids.filter((id) => id !== deletedId));
    setTimelineTasks((tasks) => tasks.filter((task) => task.workstreamId !== deletedId));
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

  function renderUnplacedProjectSessions(primary = false) {
    if (unplacedCurrentThreads.length === 0) return null;
    return (
      <section className={`unplaced-project-sessions ${primary ? "primary" : ""}`}>
        <div className="unplaced-sessions-heading">
          <div>
            <span className="eyebrow">{primary ? "Project sessions" : "Not on the timeline"}</span>
            <strong>{primary ? "Sessions in this workstream" : "Sessions waiting to be placed"}</strong>
          </div>
          <span>{unplacedCurrentThreads.length} {unplacedCurrentThreads.length === 1 ? "session" : "sessions"}</span>
        </div>
        <p>{primary ? "Tasks are optional. You can monitor and open these sessions directly." : "Drag a session into any task. Existing copies stay where they are."}</p>
        <div className="unplaced-session-list">
          {unplacedCurrentThreads.map((thread) => (
            <div
              className={`unplaced-session-card ${thread.state} ${draggingThreadId === thread.id ? "is-dragging" : ""} ${unreadThreadIds[thread.id] ? "unread-result" : ""}`}
              draggable
              onDragStart={(event) => startThreadDrag(event, thread.id)}
              onDragEnd={finishThreadDrag}
              key={thread.id}
            >
              <span className={`session-status-dot ${thread.state}`} aria-hidden="true" />
              <div className="unplaced-session-copy">
                <div><strong>{thread.name}</strong><span className={`session-state ${stateTone[thread.state]}`}>{stateCopy[thread.state]}</span>{unreadThreadIds[thread.id] && <span className="project-unread-count session-unread-count" aria-label="1 unread result">1</span>}</div>
                <small><span className="current-task-label">Current task</span>{thread.currentTask ?? currentAttentionByThread.get(thread.id)?.title ?? thread.reason}</small>
              </div>
              <a draggable={false} href={`codex://threads/${encodeURIComponent(thread.id)}`} onClick={() => markThreadRead(thread.id)} aria-label={`Open ${thread.name} in Codex`}>Open in Codex ↗</a>
            </div>
          ))}
        </div>
      </section>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">A</span>
          <div><strong>AgentTempo</strong><span>Workstreams and agent status</span></div>
        </div>
        <div className="focus-summary">
          <span className={`pulse ${liveStatus === "connected" ? "active" : ""}`} />
          <div>
            <strong>{liveStatus === "connected" ? "Local Codex connected" : liveStatus === "loading" ? "Reading Codex status" : "Codex disconnected"}</strong>
            <span>{liveStatus === "connected"
              ? `${linkedThreads.length} linked · ${unassignedThreads.length} unlinked${liveGeneratedAt ? ` · Updated ${new Date(liveGeneratedAt).toLocaleTimeString("en-HK")}` : ""}`
              : "Live data stays local"}</span>
          </div>
        </div>
        <div className="toolbar-actions">
          <details className="notification-menu">
            <summary title="Notification settings">
              <span className="alert-symbol" aria-hidden="true">◉</span>
              <span className="alert-summary-copy">
                <strong>Alerts · {notificationModeCopy[notificationMode]}</strong>
                <small>{liveStatus === "connected" ? "macOS banner + direct sound" : notificationPermission === "granted" ? "Chrome fallback enabled" : "Local Adapter required"}</small>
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
              {liveStatus === "connected" && <button className="test-alert-button" onClick={testSystemNotification}>🔊 Test macOS alert</button>}
              {liveStatus === "connected" && <p className="alert-permission granted">✓ Native banner and sound use the local Adapter</p>}
              {notificationPermission === "default" && <button className="enable-alerts-button" onClick={() => void requestSystemNotifications()}>Enable Chrome fallback</button>}
              {notificationPermission === "granted" && <p className="alert-permission granted">✓ Chrome fallback is enabled</p>}
              {notificationPermission === "denied" && <p className="alert-permission denied">Chrome fallback is blocked. Native alerts still work while the Adapter is connected.</p>}
              {notificationPermission === "unsupported" && <p className="alert-permission denied">Chrome fallback is unavailable. Native alerts still work while the Adapter is connected.</p>}
            </div>
          </details>
          <button
            className={`live-button ${liveStatus}`}
            onClick={() => void refreshLiveCodex(true)}
            title="Refresh now · status also refreshes automatically every 15 seconds"
          >
            <span className="refresh-symbol" aria-hidden="true">↻</span>
            <span className="refresh-copy">
              <strong>{liveStatus === "loading" ? "Refreshing…" : liveStatus === "unavailable" ? "Reconnect" : "Refresh now"}</strong>
              <small>{liveStatus === "unavailable" ? "Click to retry" : "Auto every 15s"}</small>
            </span>
          </button>
        </div>
      </header>

      <section className="workspace">
        <aside className="sidebar">
          <div className="section-heading">
            <div><span className="eyebrow">Human workstreams</span><h1>My Work</h1></div>
            <button className="add-button" aria-label="Create workstream" onClick={() => setNewTaskOpen(true)}>＋</button>
          </div>
          <p className="sidebar-intro">Choose a real workstream, then see only the Codex sessions that belong to it.</p>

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
              const projectThreads = liveThreads.filter((thread) => assignments[thread.id] === item.id);
              const count = projectThreads.length;
              return (
                <div
                  key={item.id}
                  className={`workstream-card ${current?.id === item.id ? "selected" : ""} ${draggingWorkstream === item.id ? "dragging" : ""} ${item.hasUnreadResult ? "has-unread-result" : ""}`}
                  draggable
                  onDragStart={(event) => {
                    setDraggingWorkstream(item.id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", item.id);
                  }}
                  onDragOver={(event) => {
                    if (!draggingWorkstream) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const draggedId = event.dataTransfer.getData("text/plain") || draggingWorkstream;
                    if (draggedId) {
                      if (hiddenWorkstreamIds.includes(draggedId)) restoreWorkstream(draggedId, item.id);
                      else reorderWorkstream(draggedId, item.id);
                    }
                    finishWorkstreamDrag();
                  }}
                  onDragEnd={finishWorkstreamDrag}
                >
                  <button
                    className="workstream-select"
                    onClick={() => selectWorkstream(item.id)}
                    title="Open workstream · drag card to reorder"
                  >
                    <div className="workstream-title-row">
                      <strong>{item.title}</strong>
                      <span className="workstream-title-meta">
                        {count > 0 && <span className={`badge ${item.status}`}>{item.badge}</span>}
                        {item.unreadCount > 0 && (
                          <span className="project-unread-count" aria-label={`${item.unreadCount} new completed ${item.unreadCount === 1 ? "session" : "sessions"}`}>
                            {item.unreadCount > 99 ? "99+" : item.unreadCount}
                          </span>
                        )}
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
                  <details className="workstream-card-menu">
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
            {isCurrentNewProject && newCodexSessionUrl && (
              <a
                className="new-codex-session-button"
                href={newCodexSessionUrl}
                draggable={false}
                aria-label="Create a new Codex session in New project"
                title={`Open a new Codex session in ${codexNewProjectRoot}`}
              >＋ New Codex session</a>
            )}
          </div>

          <div className="panel-heading timeline-heading">
            <div><span className="eyebrow">Task timeline</span><h3>What this workstream needs next</h3></div>
            <button className="add-timeline-task" onClick={openTimelineTaskComposer}>＋ Add task</button>
          </div>

          {currentTimelineTasks.length === 0 && renderUnplacedProjectSessions(true)}

          {currentTimelineTasks.length > 0 ? (
            <div className="task-timeline">
              {currentTimelineTasks.map((task) => {
                const taskThreads = task.sessionIds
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
                              <button onClick={() => beginEditingTimelineTask(task)}>Edit</button>
                              <button className="delete" onClick={() => deleteTimelineTask(task.id)}>Delete</button>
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
                              className={`timeline-session-card ${thread.state} ${task.completed ? "in-completed-task" : ""} ${draggingThreadId === thread.id ? "is-dragging" : ""} ${unreadThreadIds[thread.id] ? "unread-result" : ""}`}
                              draggable
                              onDragStart={(event) => startThreadDrag(event, thread.id, task.id)}
                              onDragEnd={finishThreadDrag}
                              key={thread.id}
                            >
                              <span className={`session-status-dot ${thread.state}`} aria-hidden="true" />
                              <div className="timeline-session-copy">
                                <div><strong>{thread.name}</strong><span className={`session-state ${stateTone[thread.state]}`}>{stateCopy[thread.state]}</span>{unreadThreadIds[thread.id] && !task.completed && <span className="project-unread-count session-unread-count" aria-label="1 unread result">1</span>}</div>
                                <small><span className="current-task-label">Current task</span>{thread.currentTask ?? attention?.title ?? thread.reason}</small>
                              </div>
                              <a draggable={false} href={`codex://threads/${encodeURIComponent(thread.id)}`} onClick={() => markThreadRead(thread.id)} aria-label={`Open ${thread.name} in Codex`}>Open ↗</a>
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
                      <a href={`codex://threads/${encodeURIComponent(thread.id)}`} onClick={() => markThreadRead(thread.id)} title="Open in Codex">{thread.name}<span aria-hidden="true"> ↗</span></a>
                      {unreadThreadIds[thread.id] && <span className="project-unread-count session-unread-count" aria-label="1 unread result">1</span>}
                    </div>
                    <small className="queue-current-task"><span>Current</span>{thread.currentTask ?? "No current prompt detected"}</small>
                    <small>{stateCopy[thread.state]}{assignments[thread.id] ? ` · ${workstreams.find((workstream) => workstream.id === assignments[thread.id])?.title ?? "Linked"}` : ""}</small>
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
      </section>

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
            <div className="delete-summary"><strong>{deleteTargetThreads.length}</strong><span>{deleteTargetThreads.length === 1 ? "linked session will become unlinked" : "linked sessions will become unlinked"}</span></div>
            <div className="modal-actions"><button className="secondary" onClick={() => { setDeleteTaskOpen(false); setDeleteTaskId(null); }}>Cancel</button><button className="primary danger-primary" onClick={deleteCurrentWorkstream}>Delete workstream</button></div>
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
