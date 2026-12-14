#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { open, readFile, readdir, stat } from "node:fs/promises";

import { remoteCodexSnapshot, remoteProjectsFromState } from "./agenttempo-core/remote-codex.mjs";

const SOURCE_KINDS = [
  "cli",
  "vscode",
  "exec",
  "appServer",
  "subAgent",
  "subAgentReview",
  "subAgentCompact",
  "subAgentThreadSpawn",
  "subAgentOther",
  "unknown",
];

export function isInternalGuardianSession(thread) {
  const source = thread?.source;
  if (!source || typeof source !== "object") return false;
  const subagent = source.subagent ?? source.subAgent;
  return subagent?.other === "guardian";
}

export function isInternalSpawnedSubagentSession(thread) {
  const source = thread?.source;
  if (!source || typeof source !== "object") return false;
  const subagent = source.subagent ?? source.subAgent;
  const spawn = subagent?.thread_spawn ?? subagent?.threadSpawn;
  if (!spawn || typeof spawn !== "object") return false;
  return typeof spawn.parent_thread_id === "string"
    || typeof spawn.parentThreadId === "string"
    || Number(spawn.depth) > 0;
}

export function isInternalAgentSession(thread) {
  return isInternalGuardianSession(thread) || isInternalSpawnedSubagentSession(thread);
}

const DEFAULT_LIMIT = 40;
const RECENT_DAYS = 7;
const CURRENT_TASK_LIMIT = 180;
const rolloutInspectionCache = new Map();
const CODEX_GLOBAL_STATE_PATH = join(homedir(), ".codex", ".codex-global-state.json");

export function rolloutThreadId(path) {
  if (typeof path !== "string") return null;
  const fileName = path.split(/[\\/]/).at(-1) ?? "";
  // Continuation rollouts append a second UUID after the durable Session ID.
  // The first UUID is therefore the only stable identity across resume files.
  return fileName.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? null;
}

export function selectRetainedRolloutFiles(files, limit, retainedThreadIds = []) {
  const retained = new Set(retainedThreadIds);
  return files.filter((file, index) => index < limit || retained.has(rolloutThreadId(file.path)));
}

export function selectRetainedThreads(threads, limit, retainedThreadIds = []) {
  const retained = new Set(retainedThreadIds);
  return threads.filter((thread, index) => index < limit || retained.has(thread.id));
}

function rolloutEvidenceAt(thread) {
  return Math.max(
    (thread.recencyAt ?? 0) * 1000,
    thread.latestUserMessageAt ?? 0,
    thread.latestAgentActivityAt ?? 0,
    thread.latestTaskStartedAt ?? 0,
    thread.latestTaskCompletedAt ?? 0,
  );
}

/** Keep one authoritative lifecycle record when a resumed Session has several rollout files. */
export function latestSessionRollouts(threads) {
  const latestById = new Map();
  for (const thread of threads) {
    const existing = latestById.get(thread.id);
    if (!existing || rolloutEvidenceAt(thread) > rolloutEvidenceAt(existing)) latestById.set(thread.id, thread);
  }
  return [...latestById.values()].sort((left, right) => rolloutEvidenceAt(right) - rolloutEvidenceAt(left));
}

function normalizedProjectPath(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  return resolve(value.trim()).replace(/\/+$/, "");
}

function projectNameFromPath(path) {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

export function codexProjectsFromState(state = {}, sessionRoots = []) {
  const localProjects = state?.["local-projects"] && typeof state["local-projects"] === "object"
    ? state["local-projects"]
    : {};
  const savedRoots = Array.isArray(state?.["electron-saved-workspace-roots"])
    ? state["electron-saved-workspace-roots"]
    : [];
  const activeRoots = Array.isArray(state?.["active-workspace-roots"])
    ? state["active-workspace-roots"]
    : [];
  const rootLabels = state?.["electron-workspace-root-labels"] && typeof state["electron-workspace-root-labels"] === "object"
    ? state["electron-workspace-root-labels"]
    : {};
  const orderedProjectIds = [
    ...(Array.isArray(state?.["project-order"]) ? state["project-order"] : []),
    ...(Array.isArray(state?.["pinned-project-ids"]) ? state["pinned-project-ids"] : []),
    ...Object.keys(localProjects),
  ];

  // local-projects is Codex's authoritative Project collection. Return one
  // record per Codex Project, not one record per historical/session folder.
  // This preserves Codex ordering and prevents inferred cwd values from
  // creating duplicate AgentTempo Projects.
  if (Object.keys(localProjects).length > 0) {
    const projects = [];
    const seenIds = new Set();
    for (const projectId of [...new Set(orderedProjectIds)]) {
      const project = localProjects[projectId];
      if (!project || typeof project !== "object" || seenIds.has(projectId)) continue;
      const roots = (Array.isArray(project.rootPaths) ? project.rootPaths : [])
        .map(normalizedProjectPath)
        .filter(Boolean);
      if (roots.length === 0) continue;
      seenIds.add(projectId);
      projects.push({
        id: typeof project.id === "string" ? project.id : projectId,
        name: typeof project.name === "string" && project.name.trim() ? project.name.trim() : projectNameFromPath(roots[0]),
        root: roots[0],
        roots,
      });
    }
    return [...projects, ...remoteProjectsFromState(state)];
  }

  // Older Codex versions may not expose local-projects. Only then use saved
  // roots, active roots, and finally Session cwd values as a compatibility
  // fallback; these results are not marked authoritative by the caller.
  const candidates = [...savedRoots, ...activeRoots, ...sessionRoots];
  const seenRoots = new Set();
  return [...remoteProjectsFromState(state), ...candidates.flatMap((rawRoot) => {
    const root = normalizedProjectPath(rawRoot);
    if (!root || seenRoots.has(root)) return [];
    seenRoots.add(root);
    return [{
      id: null,
      name: typeof rootLabels[rawRoot] === "string" && rootLabels[rawRoot].trim()
        ? rootLabels[rawRoot].trim()
        : projectNameFromPath(root),
      root,
      roots: [root],
    }];
  })];
}

async function readCodexProjects(sessionRoots = []) {
  try {
    const state = JSON.parse(await readFile(CODEX_GLOBAL_STATE_PATH, "utf8"));
    return { projects: codexProjectsFromState(state), authoritative: Boolean(state?.["local-projects"] && typeof state["local-projects"] === "object") };
  } catch {
    return { projects: codexProjectsFromState({}, sessionRoots), authoritative: false };
  }
}

function messageText(entry) {
  const content = entry?.payload?.content;
  if (!Array.isArray(content)) return "";
  return content.map((item) => typeof item?.text === "string" ? item.text : "").join(" ").trim();
}

export function isHumanUserMessage(payload) {
  if (payload?.type !== "message" || payload.role !== "user") return false;
  const kinds = payload.internal_chat_message_metadata_passthrough?.content_item_kinds;
  // Codex can record injected context as a user-role message before the real request.
  if (Array.isArray(kinds)) return kinds.some((kind) => typeof kind === "string" && kind.startsWith("user."));
  // Older rollouts lack kinds metadata but wrap the injected plugin/context block.
  const text = Array.isArray(payload.content)
    ? payload.content.map((item) => typeof item?.text === "string" ? item.text : "").join(" ").trim()
    : "";
  return !(text.startsWith("<recommended_plugins>") && text.endsWith("</environment_context>"));
}

export function currentTaskFromUserText(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  let candidate = text.trim();
  if (candidate.startsWith("<heartbeat>")) {
    candidate = candidate.match(/<instructions>\s*([\s\S]*?)\s*<\/instructions>/)?.[1] ?? "Scheduled task running";
  }
  if (candidate.startsWith("<send_user_message_question_reply>")) {
    const body = candidate.replace(/^<send_user_message_question_reply>\s*/, "").replace(/\s*<\/send_user_message_question_reply>$/, "");
    try {
      const replies = JSON.parse(body);
      const answers = (Array.isArray(replies) ? replies : [replies]).flatMap((reply) => {
        const answer = reply?.answer ?? reply?.response;
        if (typeof answer === "string") return [answer];
        if (Array.isArray(answer)) return answer.filter((value) => typeof value === "string");
        return [];
      });
      candidate = answers.length ? answers.join(" · ") : "Replied to a question";
    } catch { candidate = "Replied to a question"; }
  }

  const requestMarkers = ["## My request for Codex:", "## My request:"];
  const requestMarker = requestMarkers
    .map((marker) => ({ marker, index: candidate.lastIndexOf(marker) }))
    .sort((left, right) => right.index - left.index)[0];
  if (requestMarker.index >= 0) {
    const request = candidate.slice(requestMarker.index + requestMarker.marker.length)
      .replace(/<image\b[\s\S]*?<\/image>/gi, " ")
      .trim();
    if (request) {
      candidate = request;
    } else {
      const annotations = candidate.match(/<response-annotations>\s*([\s\S]*?)\s*<\/response-annotations>/i)?.[1];
      if (annotations) {
        try {
          const parsed = JSON.parse(annotations);
          const latestAnnotation = Array.isArray(parsed)
            ? parsed.map((item) => item?.annotation).filter((item) => typeof item === "string" && item.trim()).at(-1)
            : null;
          if (latestAnnotation) candidate = latestAnnotation;
        } catch {
          // Keep the original user text when an annotation payload is incomplete.
        }
      }
    }
  }
  candidate = candidate
    .replace(/<image\b[\s\S]*?<\/image>/gi, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!candidate) return null;
  return candidate.length > CURRENT_TASK_LIMIT
    ? `${candidate.slice(0, CURRENT_TASK_LIMIT - 1).trimEnd()}…`
    : candidate;
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function appServerStatus(status) {
  if (!status || typeof status !== "object") {
    return { state: "stale", reason: "App Server did not return a runtime status" };
  }
  if (status.type === "active") {
    const flags = Array.isArray(status.activeFlags) ? status.activeFlags : [];
    if (flags.includes("waitingOnApproval")) {
      return { state: "waiting", reason: "Waiting on approval", waitingKind: "approval" };
    }
    if (flags.includes("waitingOnUserInput")) {
      return { state: "waiting", reason: "Waiting on user input", waitingKind: "userInput" };
    }
    return { state: "running", reason: "App Server reports an active thread" };
  }
  if (status.type === "idle") {
    return { state: "completed", reason: "Current turn is idle", completionScope: "turn" };
  }
  if (status.type === "notLoaded") {
    return { state: "stale", reason: "Thread is stored but not loaded in this App Server" };
  }
  return { state: "stale", reason: `App Server status: ${status.type}` };
}

export function appServerThreadSnapshot(thread) {
  return {
    id: thread.id,
    sessionId: thread.sessionId,
    name: thread.name || thread.preview || "Untitled Codex thread",
    preview: thread.preview || "",
    cwd: thread.cwd || null,
    projectId: thread.projectId ?? null,
    source: thread.source,
    recencyAt: thread.recencyAt ?? null,
    nativeActivityAt: (thread.recencyAt ?? 0) * 1000,
    rawStatus: thread.status,
    ...appServerStatus(thread.status),
  };
}

export function missingRetainedThreadIds(threads, retainedThreadIds = []) {
  const listed = new Set(threads.map((thread) => thread.id));
  return [...new Set(retainedThreadIds)].filter((threadId) => !listed.has(threadId));
}

export function appServerListLimit(limit, retainedCount) {
  // Large pages can time out before Codex returns any sidebar titles.
  // Missing linked Sessions are fetched individually below.
  return Math.min(100, Math.max(limit, limit + retainedCount));
}

export function resolveCodexExecutable(configured = process.env.CODEX_EXECUTABLE?.trim()) {
  if (configured && (!configured.includes("/") || existsSync(configured))) return configured;
  return [
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
    "/Applications/Codex.app/Contents/Resources/codex",
    "/opt/homebrew/bin/codex", "/usr/local/bin/codex",
  ].find((path) => existsSync(path)) ?? "codex";
}

async function listFromAppServer(limit = DEFAULT_LIMIT, retainedThreadIds = []) {
  const codexExecutable = resolveCodexExecutable();
  const child = spawn(codexExecutable, ["app-server", "--listen", "stdio://"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  let stderr = "";

  let disconnected;
  function disconnect(error) {
    disconnected = error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  }
  child.on("error", disconnect);
  child.once("close", () => disconnect(new Error("Codex App Server exited before replying")));
  child.stdin.on("error", () => {
    // Spawn failures are surfaced through the child error handler above.
  });

  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });

  lines.on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const waiter = pending.get(String(message.id));
    if (!waiter) return;
    pending.delete(String(message.id));
    if (message.error) waiter.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  });

  function request(method, params = {}) {
    if (disconnected) return Promise.reject(disconnected);
    const id = nextId++;
    const promise = new Promise((resolve, reject) => pending.set(String(id), { resolve, reject }));
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    return promise;
  }

  function notify(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ method, params })}\n`);
  }

  try {
    await withTimeout(
      request("initialize", {
        clientInfo: {
          name: "human_workstream_manager_probe",
          title: "Human Workstream Manager Probe",
          version: "0.1.0",
        },
      }),
      8000,
      "App Server initialize",
    );
    notify("initialized", {});

    const result = await withTimeout(
      request("thread/list", {
        // Include a wider recent page when AgentTempo has many durable links.
        // This preserves Codex sidebar titles and reduces direct thread/read
        // requests while the final adapter output remains capped below.
        limit: appServerListLimit(limit, retainedThreadIds.length),
        archived: false,
        sourceKinds: SOURCE_KINDS,
        modelProviders: [],
        sortKey: "recency_at",
        sortDirection: "desc",
      }),
      15000,
      "thread/list",
    );
    const listedThreads = result?.data ?? [];
    const missingThreadIds = missingRetainedThreadIds(listedThreads, retainedThreadIds);
    const retainedThreads = (await mapWithConcurrency(missingThreadIds, 8, async (threadId) => {
      try {
        const readResult = await withTimeout(
          request("thread/read", { threadId, includeTurns: false }),
          8000,
          `thread/read ${threadId}`,
        );
        return readResult?.thread ?? null;
      } catch {
        return null;
      }
    })).filter(Boolean);

    return {
      ok: true,
      threads: [...listedThreads, ...retainedThreads].map(appServerThreadSnapshot),
      nextCursor: result?.nextCursor ?? null,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      stderr: stderr.trim() || undefined,
      threads: [],
    };
  } finally {
    lines.close();
    child.kill("SIGTERM");
  }
}

export function modifiedWithinRecentDays(mtimeMs, nowMs = Date.now(), days = RECENT_DAYS) {
  return Number.isFinite(mtimeMs)
    && mtimeMs >= nowMs - days * 24 * 60 * 60_000;
}

async function recentRolloutFiles(days = RECENT_DAYS, retainedThreadIds = []) {
  const root = join(homedir(), ".codex", "sessions");
  const retained = new Set(retainedThreadIds);
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const rolloutEntries = entries.filter((entry) => (
      entry.isFile()
      && entry.name.startsWith("rollout-")
      && entry.name.endsWith(".jsonl")
    ));
    const nowMs = Date.now();
    const inspected = await mapWithConcurrency(rolloutEntries, 16, async (entry) => {
      try {
        const path = join(entry.parentPath, entry.name);
        const info = await stat(path);
        return modifiedWithinRecentDays(info.mtimeMs, nowMs, days) || retained.has(rolloutThreadId(path))
          ? { path, mtimeMs: info.mtimeMs, size: info.size }
          : null;
      } catch {
        return null;
      }
    });
    return inspected.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
}

export function inferJsonlStatus(evidence, mtimeMs) {
  const startedAt = evidence.latestTaskStartedAt;
  const completedAt = evidence.latestTaskCompletedAt;
  const latestUserMessageAt = evidence.latestUserMessageAt;
  const latestAgentActivityAt = evidence.latestAgentActivityAt;
  const lifecycle = {
    latestTaskStartedAt: Number.isFinite(startedAt) ? startedAt : 0,
    latestTaskCompletedAt: Number.isFinite(completedAt) ? completedAt : 0,
    latestAgentActivityAt: Number.isFinite(latestAgentActivityAt) ? latestAgentActivityAt : 0,
  };

  const unresolvedAttentionCall = [...evidence.pendingAttentionCalls.values()]
    .sort((a, b) => b.sequence - a.sequence)[0]?.entry ?? null;

  if (unresolvedAttentionCall) {
    return {
      state: "waiting",
      reason: unresolvedAttentionCall.payload?.name === "request_permissions"
        ? "JSONL shows an unresolved permission request"
        : "JSONL shows an unresolved user-input request",
      waitingKind: unresolvedAttentionCall.payload?.name === "request_permissions" ? "approval" : "userInput",
      ...lifecycle,
    };
  }
  // A stored rollout can receive a lifecycle `task_started` event when Codex
  // restores or switches its runtime, without the user starting more work. Do
  // not let that event overwrite a known completed result unless either a new
  // user message or actual agent output follows it. Agent output is necessary
  // evidence for delegated or internally resumed turns, which may legitimately
  // run without appending another role=user message to the parent rollout.
  const hasUserMessageSinceCompletion = latestUserMessageAt > completedAt;
  const hasAgentActivitySinceStart = latestAgentActivityAt > startedAt;
  if (completedAt > 0 && startedAt > completedAt && !hasUserMessageSinceCompletion && !hasAgentActivitySinceStart) {
    return {
      state: "completed",
      reason: "JSONL contains task_complete; later task_started had no new user message or agent activity",
      completionScope: "turn",
      ...lifecycle,
    };
  }
  if (startedAt > completedAt) {
    const ageMs = Date.now() - mtimeMs;
    if (ageMs < 10 * 60_000) {
      return { state: "running", reason: "Latest turn started and has no task_complete event", ...lifecycle };
    }
    return { state: "stale", reason: "Turn has no completion event and the rollout stopped updating", ...lifecycle };
  }
  if (completedAt > 0) {
    return { state: "completed", reason: "JSONL contains task_complete", completionScope: "turn", ...lifecycle };
  }
  return { state: "stale", reason: "No reliable task lifecycle event found", ...lifecycle };
}

async function inspectRollout(file, previous) {
  // A rollout normally grows by appending complete lines. Verify the old
  // boundary before reusing evidence across append, rename or truncation.
  const handle = await open(file.path, "r");
  try {
    const info = await handle.stat();
    const boundary = async (end) => {
      const bytes = Buffer.alloc(Math.min(128, end));
      await handle.read(bytes, 0, bytes.length, end - bytes.length);
      return bytes;
    };
    const append = previous && previous.ino === info.ino && previous.size < info.size
      && previous.tail.at(-1) === 10 && previous.tail.equals(await boundary(previous.size));
    const start = append ? previous.size : 0;
    const evidence = append
      ? { ...previous.evidence, pendingAttentionCalls: new Map(previous.evidence.pendingAttentionCalls) }
      : emptyEvidence();
    if (info.size > start) {
      await readEvidence(handle.createReadStream({
        start, end: info.size - 1, encoding: "utf8", autoClose: false,
      }), evidence);
    }
    return {
      size: info.size, mtimeMs: info.mtimeMs, ino: info.ino,
      tail: await boundary(info.size), evidence,
      thread: rolloutThread(evidence, { path: file.path, mtimeMs: info.mtimeMs }),
    };
  } finally {
    await handle.close();
  }
}

function emptyEvidence() {
  return {
    meta: {},
    firstUserText: "",
    currentTask: null,
    latestUserMessageAt: 0,
    latestMessageAt: 0,
    latestAgentActivityAt: 0,
    latestTaskStartedAt: 0,
    latestTaskCompletedAt: 0,
    pendingAttentionCalls: new Map(),
    sequence: 0,
  };
}

async function readEvidence(input, evidence) {
  const lines = createInterface({
    input,
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // Ignore a partially written final line or an incompatible record.
      continue;
    }
    evidence.sequence += 1;
    const payload = entry.payload ?? {};
    if (entry.type === "session_meta" && !evidence.meta.id) {
      // Avoid holding full system instructions in every cached session.
      const { id, cwd, source, attached_thread, forked_from_id } = payload;
      evidence.meta = { id, cwd, source, attached_thread, forked_from_id };
    }
    if (entry.type === "event_msg" && payload.type === "task_started") {
      const timestamp = entry.timestamp ? Date.parse(entry.timestamp) : 0;
      if (Number.isFinite(timestamp)) evidence.latestTaskStartedAt = timestamp;
    }
    if (entry.type === "event_msg" && payload.type === "task_complete") {
      const timestamp = entry.timestamp ? Date.parse(entry.timestamp) : 0;
      if (Number.isFinite(timestamp)) {
        evidence.latestTaskCompletedAt = timestamp;
        // A finished turn cannot still be waiting for an unanswered tool call.
        if (timestamp >= evidence.latestTaskStartedAt) evidence.pendingAttentionCalls.clear();
      }
    }
    if (entry.type !== "response_item") continue;
    const humanMessage = isHumanUserMessage(payload);
    if (humanMessage || (payload.type === "message" && payload.role === "assistant")) {
      const timestamp = Date.parse(entry.timestamp);
      if (Number.isFinite(timestamp)) evidence.latestMessageAt = Math.max(evidence.latestMessageAt, timestamp);
    }
    if (humanMessage) {
      const text = messageText(entry);
      if (!evidence.firstUserText) evidence.firstUserText = text;
      evidence.currentTask = currentTaskFromUserText(text);
      const timestamp = entry.timestamp ? Date.parse(entry.timestamp) : 0;
      evidence.latestUserMessageAt = Number.isFinite(timestamp) ? timestamp : 0;
    } else {
      const timestamp = entry.timestamp ? Date.parse(entry.timestamp) : 0;
      if (Number.isFinite(timestamp)) evidence.latestAgentActivityAt = timestamp;
    }
    if (
      (payload.type === "custom_tool_call_output" || payload.type === "function_call_output")
      && payload.call_id
    ) {
      evidence.pendingAttentionCalls.delete(payload.call_id);
    }
    if (
      (payload.type === "custom_tool_call" || payload.type === "function_call")
      && ["request_user_input", "request_permissions"].includes(payload.name)
      && payload.call_id
    ) {
      evidence.pendingAttentionCalls.set(payload.call_id, { entry: { payload: { name: payload.name } }, sequence: evidence.sequence });
    }
  }

}

function rolloutThread(evidence, file) {
  const meta = evidence.meta;
  const userText = evidence.firstUserText;
  const firstTask = currentTaskFromUserText(userText);
  const currentTask = evidence.currentTask;
  const status = inferJsonlStatus(evidence, file.mtimeMs);
  return {
    id: meta.id || rolloutThreadId(file.path) || file.path,
    name: firstTask || "Untitled Codex thread",
    preview: userText,
    currentTask,
    attachedThread: meta.attached_thread === true,
    forkedFromId: meta.forked_from_id ?? null,
    latestUserMessageAt: evidence.latestUserMessageAt,
    latestMessageAt: evidence.latestMessageAt,
    cwd: meta.cwd || null,
    source: meta.source || null,
    recencyAt: Math.floor(file.mtimeMs / 1000),
    rolloutPath: file.path,
    ...status,
  };
}

export async function inspectRolloutCached(file) {
  const cached = rolloutInspectionCache.get(file.path);
  if (cached && cached.mtimeMs === file.mtimeMs && cached.size === file.size) {
    if (cached.thread.state === "running") cached.thread = rolloutThread(cached.evidence, file);
    return cached.thread;
  }
  const updated = await inspectRollout(file, cached);
  rolloutInspectionCache.set(file.path, updated);
  return updated.thread;
}

export async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function listFromJsonl(limit = DEFAULT_LIMIT, retainedThreadIds = []) {
  try {
    const files = selectRetainedRolloutFiles(await recentRolloutFiles(RECENT_DAYS, retainedThreadIds), limit, retainedThreadIds).sort((a, b) => {
      const stateRank = (file) => {
        const state = rolloutInspectionCache.get(file.path)?.thread?.state;
        return state === "running" ? 0 : state === "waiting" ? 1 : state === "completed" ? 2 : 3;
      };
      return stateRank(a) - stateRank(b) || b.mtimeMs - a.mtimeMs;
    });
    // Drop evidence for files no longer in the active or retained set.
    const activePaths = new Set(files.map(file => file.path));
    for (const path of rolloutInspectionCache.keys()) {
      if (!activePaths.has(path)) rolloutInspectionCache.delete(path);
    }
    const threads = await mapWithConcurrency(files, 2, async (file) => {
      try {
        return await inspectRolloutCached(file);
      } catch (error) {
        return {
          id: file.path,
          name: "Unreadable Codex rollout",
          state: "stale",
          reason: error instanceof Error ? error.message : String(error),
          rolloutPath: file.path,
          recencyAt: Math.floor(file.mtimeMs / 1000),
        };
      }
    });
    return { ok: true, threads: latestSessionRollouts(threads) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), threads: [] };
  }
}

export async function refreshPrioritySessions(snapshot, changedPaths) {
  if (!snapshot || !Array.isArray(snapshot.threads)) return snapshot;
  // Reinspect stale records as part of the fast refresh too. A thread can be
  // reported as notLoaded by the short-lived App Server while its rollout is
  // still being written, or it can gain a task_complete event after the
  // previous snapshot. Leaving stale records to the slower background pass
  // makes a gray dot appear stuck even though reliable local evidence is now
  // available.
  const priorityThreads = changedPaths
    ? snapshot.threads.filter((thread) => changedPaths.has(thread.rolloutPath))
    : snapshot.threads.filter((thread) => ["running", "waiting", "stale"].includes(thread.state) && thread.rolloutPath);
  const updates = new Map();
  await mapWithConcurrency(priorityThreads, 4, async (thread) => {
    try {
      const info = await stat(thread.rolloutPath);
      const refreshed = await inspectRolloutCached({ path: thread.rolloutPath, mtimeMs: info.mtimeMs, size: info.size });
      updates.set(thread.id, refreshed);
    } catch {
      // Keep the last known state when a priority rollout disappears mid-refresh.
    }
  });
  const threads = snapshot.threads.map((thread) => {
    const refreshed = updates.get(thread.id);
    if (!refreshed) return thread;
    const {
      state, reason, waitingKind, completionScope, recencyAt, currentTask,
      attachedThread, forkedFromId, latestUserMessageAt, latestMessageAt, latestTaskStartedAt, latestTaskCompletedAt,
    } = refreshed;
    return {
      ...thread, state, reason, waitingKind, completionScope, recencyAt, currentTask,
      attachedThread, forkedFromId, latestUserMessageAt, latestMessageAt, latestTaskStartedAt, latestTaskCompletedAt,
    };
  }).filter((thread) => thread.attachedThread !== true);
  const counts = threads.reduce((result, thread) => {
    result[thread.state] = (result[thread.state] ?? 0) + 1;
    return result;
  }, {});
  return {
    ...snapshot,
    generatedAt: new Date().toISOString(),
    counts,
    threads,
    refresh: { tier: "active-first", priorityCount: priorityThreads.length },
  };
}

export function mergeSources(appServer, jsonl) {
  const byId = new Map();
  for (const thread of jsonl.threads) {
    byId.set(thread.id, { ...thread, evidence: ["jsonl"] });
  }
  for (const thread of appServer.threads) {
    const existing = byId.get(thread.id);
    const appIsRuntimeEvidence = thread.rawStatus?.type !== "notLoaded";
    byId.set(thread.id, {
      ...(existing ?? {}),
      ...thread,
      ...(existing && !appIsRuntimeEvidence
        ? {
            state: existing.state,
            reason: `${existing.reason}; App Server sees the stored thread as notLoaded`,
            completionScope: existing.completionScope,
          }
        : {}),
      evidence: [...new Set([...(existing?.evidence ?? []), "appServer"])],
    });
  }
  return [...byId.values()]
    .filter((thread) => !isInternalAgentSession(thread) && thread.attachedThread !== true)
    .sort((a, b) => (b.recencyAt ?? 0) - (a.recencyAt ?? 0));
}

export async function inspectCodexSessions({ limit = DEFAULT_LIMIT, retainedThreadIds = [] } = {}) {
  const [appServer, jsonl, remote] = await Promise.all([
    listFromAppServer(limit, retainedThreadIds),
    listFromJsonl(limit, retainedThreadIds),
    remoteCodexSnapshot().catch((error) => ({ threads: [], sources: [{ ok: false, error: error.message }] })),
  ]);
  const remoteIds = new Set(remote.threads.map((thread) => thread.id));
  const threads = [...selectRetainedThreads(mergeSources(appServer, jsonl), limit, retainedThreadIds).filter((thread) => !remoteIds.has(thread.id)), ...remote.threads];
  const counts = threads.reduce((result, thread) => {
    result[thread.state] = (result[thread.state] ?? 0) + 1;
    return result;
  }, {});
  const projectSnapshot = await readCodexProjects(threads.map((thread) => thread.cwd).filter(Boolean));
  return {
    generatedAt: new Date().toISOString(),
    counts,
    projects: projectSnapshot.projects,
    projectsAuthoritative: projectSnapshot.authoritative,
    sources: {
      remote: remote.sources,
      appServer: { ok: appServer.ok, count: appServer.threads.length, error: appServer.error },
      jsonl: { ok: jsonl.ok, count: jsonl.threads.length, error: jsonl.error },
    },
    threads,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const limitArg = process.argv.find((arg) => arg.startsWith("--limit="));
  const limit = limitArg ? Number.parseInt(limitArg.split("=")[1], 10) : DEFAULT_LIMIT;
  const result = await inspectCodexSessions({ limit: Number.isFinite(limit) ? limit : DEFAULT_LIMIT });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
