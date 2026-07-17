#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readdir, readFile, stat } from "node:fs/promises";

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

const DEFAULT_LIMIT = 40;
const RECENT_DAYS = 7;
const CURRENT_TASK_LIMIT = 180;
const rolloutInspectionCache = new Map();

function messageText(entry) {
  const content = entry?.payload?.content;
  if (!Array.isArray(content)) return "";
  return content.map((item) => typeof item?.text === "string" ? item.text : "").join(" ").trim();
}

export function currentTaskFromUserText(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  let candidate = text.trim();
  const requestMarker = "## My request for Codex:";
  if (candidate.includes(requestMarker)) {
    const request = candidate.slice(candidate.lastIndexOf(requestMarker) + requestMarker.length)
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

async function listFromAppServer(limit = DEFAULT_LIMIT) {
  const codexExecutable = process.env.CODEX_EXECUTABLE?.trim() || "codex";
  const child = spawn(codexExecutable, ["app-server", "--listen", "stdio://"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  let stderr = "";

  child.on("error", (error) => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  });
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
        limit,
        archived: false,
        sourceKinds: SOURCE_KINDS,
        modelProviders: [],
        sortKey: "recency_at",
        sortDirection: "desc",
      }),
      15000,
      "thread/list",
    );

    return {
      ok: true,
      threads: (result?.data ?? []).map((thread) => ({
        id: thread.id,
        sessionId: thread.sessionId,
        name: thread.name || thread.preview || "Untitled Codex thread",
        preview: thread.preview || "",
        cwd: thread.cwd || null,
        source: thread.source,
        recencyAt: thread.recencyAt ?? null,
        rawStatus: thread.status,
        ...appServerStatus(thread.status),
      })),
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

export function recentLocalSessionDates(now = new Date(), days = RECENT_DAYS) {
  const dates = [];
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  for (let offset = 0; offset < days; offset += 1) {
    dates.push({
      year: String(cursor.getFullYear()),
      month: String(cursor.getMonth() + 1).padStart(2, "0"),
      day: String(cursor.getDate()).padStart(2, "0"),
    });
    cursor.setDate(cursor.getDate() - 1);
  }
  return dates;
}

async function recentRolloutFiles(days = RECENT_DAYS) {
  const root = join(homedir(), ".codex", "sessions");
  const found = [];
  for (const date of recentLocalSessionDates(new Date(), days)) {
    const dir = join(root, date.year, date.month, date.day);
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(".jsonl")) {
          const path = join(dir, entry.name);
          const info = await stat(path);
          found.push({ path, mtimeMs: info.mtimeMs, size: info.size });
        }
      }
    } catch {
      // No sessions for this local calendar date.
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function parseLines(text) {
  const parsed = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      parsed.push(JSON.parse(line));
    } catch {
      // Ignore partially written or incompatible records.
    }
  }
  return parsed;
}

function findLast(entries, predicate) {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (predicate(entries[index])) return entries[index];
  }
  return null;
}

function inferJsonlStatus(entries, mtimeMs) {
  const taskStarted = findLast(entries, (entry) => entry.type === "event_msg" && entry.payload?.type === "task_started");
  const taskComplete = findLast(entries, (entry) => entry.type === "event_msg" && entry.payload?.type === "task_complete");
  const startedAt = taskStarted?.timestamp ? Date.parse(taskStarted.timestamp) : 0;
  const completedAt = taskComplete?.timestamp ? Date.parse(taskComplete.timestamp) : 0;

  const unresolvedAttentionCall = (() => {
    const resolved = new Set();
    for (const entry of entries) {
      if (entry.type === "response_item" && entry.payload?.type === "custom_tool_call_output" && entry.payload?.call_id) {
        resolved.add(entry.payload.call_id);
      }
    }
    return findLast(entries, (entry) => {
      const payload = entry.payload ?? {};
      return entry.type === "response_item"
        && (payload.type === "custom_tool_call" || payload.type === "function_call")
        && ["request_user_input", "request_permissions"].includes(payload.name)
        && payload.call_id
        && !resolved.has(payload.call_id);
    });
  })();

  if (unresolvedAttentionCall) {
    return {
      state: "waiting",
      reason: unresolvedAttentionCall.payload?.name === "request_permissions"
        ? "JSONL shows an unresolved permission request"
        : "JSONL shows an unresolved user-input request",
      waitingKind: unresolvedAttentionCall.payload?.name === "request_permissions" ? "approval" : "userInput",
    };
  }
  if (startedAt > completedAt) {
    const ageMs = Date.now() - mtimeMs;
    if (ageMs < 10 * 60_000) {
      return { state: "running", reason: "Latest turn started and has no task_complete event" };
    }
    return { state: "stale", reason: "Turn has no completion event and the rollout stopped updating" };
  }
  if (completedAt > 0) {
    return { state: "completed", reason: "JSONL contains task_complete", completionScope: "turn" };
  }
  return { state: "stale", reason: "No reliable task lifecycle event found" };
}

async function inspectRollout(file) {
  const content = await readFile(file.path, "utf8");
  const entries = parseLines(content);
  const meta = entries.find((entry) => entry.type === "session_meta")?.payload ?? {};
  const userMessages = entries.filter((entry) => {
    const payload = entry.payload ?? {};
    return entry.type === "response_item" && payload.type === "message" && payload.role === "user";
  });
  const userText = messageText(userMessages[0]);
  const currentTask = currentTaskFromUserText(messageText(userMessages.at(-1)));
  const status = inferJsonlStatus(entries, file.mtimeMs);
  return {
    id: meta.id || file.path.match(/([0-9a-f]{8}-[0-9a-f-]{27,})\.jsonl$/i)?.[1] || file.path,
    name: userText || "Untitled Codex thread",
    preview: userText,
    currentTask,
    cwd: meta.cwd || null,
    source: meta.source || null,
    recencyAt: Math.floor(file.mtimeMs / 1000),
    rolloutPath: file.path,
    ...status,
  };
}

async function inspectRolloutCached(file) {
  const cached = rolloutInspectionCache.get(file.path);
  if (cached && cached.mtimeMs === file.mtimeMs && cached.size === file.size) return cached.thread;
  const thread = await inspectRollout(file);
  rolloutInspectionCache.set(file.path, { mtimeMs: file.mtimeMs, size: file.size, thread });
  return thread;
}

async function mapWithConcurrency(items, concurrency, mapper) {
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

async function listFromJsonl(limit = DEFAULT_LIMIT) {
  try {
    const files = (await recentRolloutFiles()).slice(0, limit).sort((a, b) => {
      const stateRank = (file) => {
        const state = rolloutInspectionCache.get(file.path)?.thread?.state;
        return state === "running" ? 0 : state === "waiting" ? 1 : state === "completed" ? 2 : 3;
      };
      return stateRank(a) - stateRank(b) || b.mtimeMs - a.mtimeMs;
    });
    const threads = await mapWithConcurrency(files, 4, async (file) => {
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
    return { ok: true, threads };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), threads: [] };
  }
}

export async function refreshPrioritySessions(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.threads)) return snapshot;
  const priorityThreads = snapshot.threads.filter((thread) => ["running", "waiting"].includes(thread.state) && thread.rolloutPath);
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
    const { state, reason, waitingKind, completionScope, recencyAt, currentTask } = refreshed;
    return { ...thread, state, reason, waitingKind, completionScope, recencyAt, currentTask };
  });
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

function mergeSources(appServer, jsonl) {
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
  return [...byId.values()].sort((a, b) => (b.recencyAt ?? 0) - (a.recencyAt ?? 0));
}

export async function inspectCodexSessions({ limit = DEFAULT_LIMIT } = {}) {
  const [appServer, jsonl] = await Promise.all([
    listFromAppServer(limit),
    listFromJsonl(limit),
  ]);
  const threads = mergeSources(appServer, jsonl).slice(0, limit);
  const counts = threads.reduce((result, thread) => {
    result[thread.state] = (result[thread.state] ?? 0) + 1;
    return result;
  }, {});
  return {
    generatedAt: new Date().toISOString(),
    counts,
    sources: {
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
