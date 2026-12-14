#!/usr/bin/env node

import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { inspectCodexSessions, refreshPrioritySessions } from "./codex-session-adapter.mjs";
import { watchRemoteHost } from "./agenttempo-core/remote-codex.mjs";
import { watchSessions } from "./agenttempo-core/session-watch.mjs";
import { CoreEventBus } from "./agenttempo-core/event-bus.mjs";
import { legacyPayloadHash, migrateLegacyLocalStorage } from "./agenttempo-core/migrate-local-storage.mjs";
import { retainedThreadIdsForRefresh } from "./agenttempo-core/session-retention.mjs";
import { CoreStore } from "./agenttempo-core/store.mjs";
import { SessionCreationService } from "./agenttempo-core/session-creation.mjs";
import { focusThreadIds, focusView } from "./agenttempo-core/views.mjs";
import { searchSessionArchive, previewSessionArchive } from "./agenttempo-core/session-search-service.mjs";
import { findSessionsWithOpenAI } from "./agenttempo-core/openai-session-search.mjs";
import { codexProjectSessions } from "./agenttempo-core/codex-project-sessions.mjs";

import { replyLoopStatus, changeReplyLoop } from "./replyloop-service.mjs";
import { jujianStatus, startJujian } from "./jujian-service.mjs";

const execFileAsync = promisify(execFile);
const host = "127.0.0.1";
const port = Number.parseInt(process.env.HWM_ADAPTER_PORT ?? "4319", 10);
const newProjectRoot = process.env.AGENTTEMPO_NEW_PROJECT_ROOT?.trim()
  || join(homedir(), "Documents", "codex projects", "New project");
const selfToolsRoot = process.env.AGENTTEMPO_SELF_TOOLS_ROOT?.trim()
  || join(homedir(), "Library", "CloudStorage", "OneDrive-Personal", "self tools");
const selfToolsMountPath = "/self-tools";
const rolloutRoot = join(homedir(), ".codex", "sessions");
const archivedRolloutRoot = join(homedir(), ".codex", "archived_sessions");
const localPageUrls = {
  agenttempo: "http://127.0.0.1:3000/",
  "self-tools": `http://${host}:${port}${selfToolsMountPath}/`,
};
const staticContentTypes = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};
let cache = null;
let cacheAt = 0;
let cacheRefreshPromise = null;
let releaseTimer;
// Only after a full catalog scan, never for incremental status updates.
// Wait for response serialization to finish before releasing its scratch space.
function releaseScanMemory() {
  if (!globalThis.gc || releaseTimer) return;
  releaseTimer = setTimeout(() => {
    releaseTimer = undefined;
    if (!cacheRefreshPromise) void globalThis.gc({ type: "major", execution: "async" });
  }, 1200);
  releaseTimer.unref();
}
let cacheRetentionKey = "";
let alertConfig = null;
let alertBaseline = new Map();
let alertBaselineReady = false;
const coreStore = new CoreStore();
const sessionCreation = new SessionCreationService({ store: coreStore });
const coreEvents = new CoreEventBus();
const pageConnections = new Map();
let aiSearchRunning = false;
// This is a same-origin local capability, not a network authentication scheme.
// It prevents blind cross-site writes in addition to CORS/Origin validation.
const coreWriteToken = randomBytes(24).toString("base64url");
const readerSpeechToken = randomBytes(24).toString("base64url");

const allowedOrigins = new Set([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:4319",
  "http://127.0.0.1:4319",
]);

function send(response, status, payload, origin = null, headers = {}) {
  const corsOrigin = origin && allowedOrigins.has(origin) ? origin : null;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(corsOrigin ? { "Access-Control-Allow-Origin": corsOrigin, Vary: "Origin" } : {}),
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, If-Match, X-AgentTempo-Core-Token, X-Reader-Speech-Token",
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function hasCoreWriteAccess(request, origin) {
  return Boolean(origin && allowedOrigins.has(origin))
    && request.headers["x-agenttempo-core-token"] === coreWriteToken;
}

function coreEtag(revision) {
  return `"core-${revision}"`;
}

function expectedRevision(request) {
  const header = request.headers["if-match"];
  const match = typeof header === "string" && /^"core-(\d+)"$/.exec(header.trim());
  return match ? Number.parseInt(match[1], 10) : null;
}

function coreError(response, error, origin) {
  if (error?.code === "REVISION_CONFLICT") {
    send(response, 409, { error: error.message, state: error.current }, origin, { ETag: coreEtag(error.current.revision) });
    return;
  }
  if (error?.code === "INVALID_MUTATION") {
    send(response, 400, { error: error.message }, origin);
    return;
  }
  if (error?.code === "CORE_CORRUPT") {
    send(response, 503, { error: error.message, readOnly: true }, origin);
    return;
  }
  send(response, 500, { error: error instanceof Error ? error.message : String(error) }, origin);
}

async function handleCoreRoute(request, response, origin) {
  const requestUrl = new URL(request.url, `http://${host}:${port}`);
  const { pathname } = requestUrl;
  if (request.method === "GET" && pathname === "/api/v1/core/project-availability") {
    try { send(response, 200, { projects: await sessionCreation.availability() }, origin); }
    catch (error) { coreError(response, error, origin); }
    return true;
  }
  if (request.method === "POST" && pathname === "/api/v1/core/sessions") {
    if (!hasCoreWriteAccess(request, origin)) {
      send(response, 403, { error: "Session creation requires an authorized local page" }, origin);
      return true;
    }
    try {
      const result = await sessionCreation.launch(await readJsonBody(request));
      cacheAt = 0;
      coreEvents.publish({ type: "state", revision: result.state.revision, updatedAt: result.state.updatedAt });
      // Creation can outlast a browser's user-activation window. Open the
      // verified identity natively so async work cannot trigger popup blocking.
      let opened = false;
      if (process.platform === "darwin") {
        try { await execFileAsync("/usr/bin/open", [result.url], { timeout: 5_000 }); opened = true; }
        catch { /* The saved session remains available through its normal Open action. */ }
      }
      send(response, 200, { ...result, opened }, origin);
    } catch (error) {
      send(response, error.status ?? 503, {
        error: error.status ? error.message : "Codex could not finish saving the session. Please retry the same request.",
        ...(error.code === "session_creation_needs_new_request" ? { code: error.code } : {}),
      }, origin);
    }
    return true;
  }
  if (request.method === "GET" && pathname === "/api/v1/core/state") {
    try {
      const state = await coreStore.read();
      send(response, 200, { state, writeToken: coreWriteToken, degraded: coreStore.degraded }, origin, { ETag: coreEtag(state.revision) });
    } catch (error) { coreError(response, error, origin); }
    return true;
  }
  if (request.method === "PUT" && pathname === "/api/v1/core/state") {
    try {
      if (!hasCoreWriteAccess(request, origin)) {
        send(response, 403, { error: "Core writes require an authorized local page" }, origin);
        return true;
      }
      const payload = await readJsonBody(request, 2_000_000);
      const state = await coreStore.replace(payload.state, {
        expectedRevision: expectedRevision(request),
        mutationId: payload.mutationId,
      });
      coreEvents.publish({ type: "state", revision: state.revision, updatedAt: state.updatedAt });
      send(response, 200, { state }, origin, { ETag: coreEtag(state.revision) });
    } catch (error) { coreError(response, error, origin); }
    return true;
  }
  if (request.method === "POST" && pathname === "/api/v1/core/overview-dismissals") {
    try {
      if (!hasCoreWriteAccess(request, origin)) {
        send(response, 403, { error: "Core writes require an authorized local page" }, origin);
        return true;
      }
      const payload = await readJsonBody(request);
      const state = await coreStore.setOverviewDismissal(payload.workstreamId, payload.threadId, {
        dismissed: payload.dismissed === true,
        showOnBoard: payload.showOnBoard === true,
        mutationId: payload.mutationId,
      });
      coreEvents.publish({ type: "state", revision: state.revision, updatedAt: state.updatedAt });
      send(response, 200, { state }, origin, { ETag: coreEtag(state.revision) });
    } catch (error) { coreError(response, error, origin); }
    return true;
  }
  if (request.method === "POST" && pathname === "/api/v1/core/session-moves") {
    try {
      if (!hasCoreWriteAccess(request, origin)) {
        send(response, 403, { error: "Session moves require an authorized local page" }, origin);
        return true;
      }
      const payload = await readJsonBody(request);
      const state = await coreStore.moveSession(payload.threadId, payload.sourceId, payload.targetId, { mutationId: payload.mutationId });
      coreEvents.publish({ type: "state", revision: state.revision, updatedAt: state.updatedAt });
      send(response, 200, { state }, origin, { ETag: coreEtag(state.revision) });
    } catch (error) { coreError(response, error, origin); }
    return true;
  }
  if (request.method === "POST" && pathname === "/api/v1/core/thread-read-state") {
    try {
      if (!hasCoreWriteAccess(request, origin)) {
        send(response, 403, { error: "Core writes require an authorized local page" }, origin);
        return true;
      }
      const payload = await readJsonBody(request);
      const state = await coreStore.setThreadUnread(payload.threadId, {
        unread: payload.unread === true,
        unreadSince: payload.unreadSince,
        completedAt: payload.completedAt,
        mutationId: payload.mutationId,
      });
      coreEvents.publish({ type: "state", revision: state.revision, updatedAt: state.updatedAt });
      send(response, 200, { state }, origin, { ETag: coreEtag(state.revision) });
    } catch (error) { coreError(response, error, origin); }
    return true;
  }
  if (request.method === "POST" && pathname === "/api/v1/core/migrations/local-storage") {
    try {
      if (!hasCoreWriteAccess(request, origin)) {
        send(response, 403, { error: "Core writes require an authorized local page" }, origin);
        return true;
      }
      const payload = await readJsonBody(request, 1_000_000);
      const legacy = payload.legacy && typeof payload.legacy === "object" && !Array.isArray(payload.legacy) ? payload.legacy : null;
      if (!legacy) {
        send(response, 400, { error: "A legacy localStorage payload is required" }, origin);
        return true;
      }
      const hash = legacyPayloadHash(legacy);
      // Archive raw browser state before it can become authoritative Core data.
      await coreStore.archiveMigrationSource(hash, JSON.stringify(legacy));
      const result = await coreStore.migrate(migrateLegacyLocalStorage(legacy), { sourceHash: hash });
      if (result.imported) {
        coreEvents.publish({ type: "state", revision: result.state.revision, updatedAt: result.state.updatedAt, migration: true });
      }
      send(response, 200, { state: result.state, imported: result.imported, reason: result.reason }, origin, { ETag: coreEtag(result.state.revision) });
    } catch (error) { coreError(response, error, origin); }
    return true;
  }
  if (request.method === "GET" && pathname === "/api/v1/core/views/focus") {
    try {
      const state = await coreStore.read();
      const snapshot = await refreshSessionCache(false, focusThreadIds(state));
      send(response, 200, {
        revision: state.revision,
        updatedAt: state.updatedAt,
        projects: focusView(state, snapshot),
      }, origin, { ETag: coreEtag(state.revision) });
    } catch (error) { coreError(response, error, origin); }
    return true;
  }
  if (request.method === "GET" && pathname === "/api/v1/core/events") {
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      ...(origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
    });
    response.write("event: ready\ndata: connected\n\n");
    const unsubscribe = coreEvents.subscribe((event) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
    const keepalive = setInterval(() => response.write(": keepalive\n\n"), 15_000);
    keepalive.unref();
    request.on("close", () => { clearInterval(keepalive); unsubscribe(); });
    return true;
  }
  return false;
}

async function readJsonBody(request, maxBytes = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Request body is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function focusOrOpenLocalPage(page) {
  const targetUrl = localPageUrls[page];
  if (!targetUrl) throw new Error("Unknown local page");

  const script = [
    "on run argv",
    "set targetUrl to item 1 of argv",
    "tell application \"Google Chrome\"",
    "repeat with browserWindow in windows",
    "repeat with tabIndex from 1 to (count of tabs of browserWindow)",
    "set browserTab to tab tabIndex of browserWindow",
    "if (URL of browserTab as text) starts with targetUrl then",
    "set active tab index of browserWindow to tabIndex",
    "set index of browserWindow to 1",
    "activate",
    "return \"focused\"",
    "end if",
    "end repeat",
    "end repeat",
    "open location targetUrl",
    "activate",
    "return \"opened\"",
    "end tell",
    "end run",
  ];
  const { stdout } = await execFileAsync("/usr/bin/osascript", script.flatMap((line) => ["-e", line]).concat([targetUrl]), { timeout: 5000 });
  return stdout.trim() || "opened";
}

async function showNativeBanner(title, body) {
  if (process.platform !== "darwin") throw new Error("Native alerts require macOS");
  await execFileAsync("/usr/bin/osascript", [
    "-e", "on run argv",
    "-e", "set notificationTitle to item 1 of argv",
    "-e", "set notificationBody to item 2 of argv",
    "-e", "display notification notificationBody with title notificationTitle",
    "-e", "end run",
    "--",
    title,
    body,
  ], { timeout: 5000 });
}

// Studio never requests or plays audio. Codex owns audible notifications.
async function deliverNativeAlert(title, body, source = "manual") {
  await showNativeBanner(title, body);
  process.stdout.write(`[native-alert] ${new Date().toISOString()} delivered silent banner (${source})\n`);
}

async function refreshSessionCache(force = false, requestedThreadIds = []) {
  const retainedIds = await retainedThreadIdsForRefresh(coreStore, {
    requestedThreadIds,
    alertThreadIds: alertConfig ? [...alertConfig.links.keys()] : [],
  });
  const retentionKey = retainedIds.join(",");
  if (!force && cache && cacheRetentionKey === retentionKey && Date.now() - cacheAt <= 2500) return cache;
  if (cacheRefreshPromise) {
    await cacheRefreshPromise;
    if (cacheRetentionKey === retentionKey) return cache;
  }
  // Keep a broad metadata index in memory so Project pickers and the global
  // Session search do not silently lose older, still-valid conversations.
  // Rollout parsing is cached by file metadata, so this does not re-read every
  // full transcript during reconciliation.
  cacheRefreshPromise = inspectCodexSessions({ limit: 100, retainedThreadIds: retainedIds })
    .then((result) => {
      cache = result;
      trackLocalFiles();
      syncRemoteWatches();
      cacheAt = Date.now();
      cacheRetentionKey = retentionKey;
      releaseScanMemory();
      return result;
    })
    .finally(() => {
      cacheRefreshPromise = null;
    });
  return cacheRefreshPromise;
}

function alertSignalsFrom(snapshot) {
  return new Map((snapshot?.threads ?? []).map((thread) => [thread.id, {
    state: thread.state,
    latestTaskCompletedAt: thread.latestTaskCompletedAt ?? 0,
  }]));
}

async function withLocalConfig(snapshot) {
  snapshot = await sessionCreation.filterSnapshot(snapshot);
  void sessionCreation.refreshTitles(snapshot.threads ?? []).catch(() => {});
  return {
    ...snapshot,
    config: { newProjectRoot },
  };
}

function sendStaticError(response, status, message) {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(message);
}

function pipeStaticFile(file, response, options) {
  const fileStream = createReadStream(file, options);
  const stopReading = () => fileStream.destroy();

  // Browsers routinely cancel media/range requests when they seek, reload, or
  // leave the page. Handle that cancellation locally so a closed client does
  // not become an uncaught ReadStream error that stops the whole adapter.
  response.once("close", stopReading);
  fileStream.once("error", () => {
    response.off("close", stopReading);
    if (!response.destroyed) response.destroy();
  });
  fileStream.once("end", () => response.off("close", stopReading));
  fileStream.pipe(response);
}

async function serveSelfTools(request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const requestUrl = new URL(request.url, `http://${host}:${port}`);
  const { pathname } = requestUrl;
  if (pathname !== selfToolsMountPath && !pathname.startsWith(`${selfToolsMountPath}/`)) return false;

  const relativePath = decodeURIComponent(pathname.slice(selfToolsMountPath.length)).replace(/^\/+/, "") || "index.html";
  if (relativePath.includes("\0")) {
    sendStaticError(response, 400, "Invalid Self Tools path");
    return true;
  }

  try {
    const root = await realpath(selfToolsRoot);
    const candidate = resolve(root, relativePath);
    if (isAbsolute(relative(root, candidate)) || relative(root, candidate).startsWith("..")) {
      sendStaticError(response, 403, "Self Tools path is outside the configured folder");
      return true;
    }
    const file = await realpath(candidate);
    if (isAbsolute(relative(root, file)) || relative(root, file).startsWith("..")) {
      sendStaticError(response, 403, "Self Tools path is outside the configured folder");
      return true;
    }
    const details = await stat(file);
    if (!details.isFile()) {
      sendStaticError(response, 404, "Self Tools file not found");
      return true;
    }
    const rangeMatch = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
    const requestedStart = rangeMatch?.[1] ? Number.parseInt(rangeMatch[1], 10) : 0;
    const requestedEnd = rangeMatch?.[2] ? Number.parseInt(rangeMatch[2], 10) : details.size - 1;
    if (rangeMatch && (!Number.isInteger(requestedStart) || !Number.isInteger(requestedEnd) || requestedStart < 0 || requestedStart > requestedEnd || requestedStart >= details.size)) {
      response.writeHead(416, { "Content-Range": `bytes */${details.size}`, "Cache-Control": "no-store" });
      response.end();
      return true;
    }
    const start = Math.min(requestedStart, details.size - 1);
    const end = Math.min(requestedEnd, details.size - 1);
    const contentLength = end - start + 1;
    response.writeHead(rangeMatch ? 206 : 200, {
      "Content-Type": staticContentTypes[extname(file).toLocaleLowerCase()] ?? "application/octet-stream",
      "Content-Length": rangeMatch ? contentLength : details.size,
      "Cache-Control": "no-store",
      "Accept-Ranges": "bytes",
      ...(rangeMatch ? { "Content-Range": `bytes ${start}-${end}/${details.size}` } : {}),
      "X-Content-Type-Options": "nosniff",
    });
    if (request.method === "HEAD") response.end();
    else pipeStaticFile(file, response, rangeMatch ? { start, end } : undefined);
  } catch (error) {
    if (error?.code === "ENOENT") sendStaticError(response, 404, "Self Tools file not found");
    else sendStaticError(response, 500, "Self Tools could not be opened");
  }
  return true;
}

async function pollForNativeAlerts(snapshot) {
  if (pageConnections.size === 0 || !alertConfig) return;
  try {
    const nextSignals = alertSignalsFrom(snapshot);
    if (!alertBaselineReady) {
      alertBaseline = nextSignals;
      alertBaselineReady = true;
      return;
    }

    for (const thread of snapshot.threads ?? []) {
      const previous = alertBaseline.get(thread.id);
      const link = alertConfig.links.get(thread.id);
      if (!previous || !link) continue;

      if (thread.state === "waiting" && previous.state !== "waiting" && alertConfig.mode !== "quiet" && link.workstreamId !== alertConfig.currentWorkstreamId) {
        const title = thread.waitingKind === "approval" ? "Approval required" : "Codex needs your input";
        await deliverNativeAlert(title, `${thread.name} · ${link.workstreamTitle}`, "session-waiting");
      }
    }
    alertBaseline = nextSignals;
  } catch (error) {
    process.stderr.write(`[native-alert] ${new Date().toISOString()} poll failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

let sessionWatch;
// Files filtered from the board (such as subagents) can also stream output.
// Discover each once and reconsider it at the minute reconciliation.
const unlisted = new Set();
const remoteWatches = new Map();

function syncRemoteWatches() {
  if (!sessionWatch) return;
  const active = new Set(cache?.sources.remote.filter((source) => source.ok).map((source) => source.hostId));
  for (const [id, close] of remoteWatches) {
    if (!active.has(id)) {
      close();
      remoteWatches.delete(id);
    }
  }
  for (const id of active) {
    if (remoteWatches.has(id)) continue;
    const close = watchRemoteHost(id, () => sessionWatch?.enqueue(null), () => {
      if (remoteWatches.get(id) === close) remoteWatches.delete(id);
    });
    if (close) remoteWatches.set(id, close);
  }
}

function stopWatching() {
  sessionWatch?.close();
  sessionWatch = undefined;
  unlisted.clear();
  for (const close of remoteWatches.values()) close();
  remoteWatches.clear();
}

function trackLocalFiles() {
  if (!sessionWatch || !cache) return;
  const local = cache.threads.filter(thread => thread.rolloutPath?.startsWith(rolloutRoot + sep));
  const priority = thread => thread.state === "running" || thread.state === "waiting";
  local.sort((a,b) => Number(priority(b)) - Number(priority(a)) || b.recencyAt - a.recencyAt);
  sessionWatch.track(local.map(thread => thread.rolloutPath));
}

function visibleSignal(thread) {
  return [thread.state, thread.waitingKind, thread.latestTaskStartedAt,
    thread.latestTaskCompletedAt, thread.latestUserMessageAt, thread.currentTask].join("|");
}

async function updateSessions(paths) {
  if (!pageConnections.size) return;
  if (cacheRefreshPromise) await cacheRefreshPromise;
  const before = cache;
  const known = new Map(before?.threads.map((thread) => [thread.rolloutPath, thread]));
  if (paths.has(null)) unlisted.clear();
  for (const path of paths) {
    if (unlisted.has(path) && !known.has(path)) paths.delete(path);
  }
  if (!paths.size) return;
  const full = !before || paths.has(null) || [...paths].some((path) => !known.has(path) || !existsSync(path));
  if (full) {
    await refreshSessionCache(true);
    for (const path of paths) {
      if (path && existsSync(path) && !cache.threads.some((thread) => thread.rolloutPath === path)) {
        unlisted.add(path);
      }
    }
  } else {
    const next = await refreshPrioritySessions(before, paths);
    // A concurrent manual refresh takes precedence. Replay any racing writes.
    if (cache !== before || cacheRefreshPromise) {
      for (const path of paths) sessionWatch?.enqueue(path);
      return;
    }
    cache = next;
    trackLocalFiles();
    if (before.threads.length === next.threads.length && !next.threads.some((thread) =>
      paths.has(thread.rolloutPath) && visibleSignal(thread) !== visibleSignal(known.get(thread.rolloutPath)))) return;
  }
  if (!pageConnections.size) return;
  cacheAt = Date.now();
  for (const response of pageConnections.values()) {
    response.write("event: sessions-changed\ndata: refresh\n\n");
  }
  await pollForNativeAlerts(cache);
}

const server = createServer(async (request, response) => {
  const origin = request.headers.origin ?? null;
  if (origin && !allowedOrigins.has(origin)) {
    send(response, 403, { error: "Origin not allowed" });
    return;
  }
  if (request.method === "OPTIONS") {
    send(response, 204, {}, origin);
    return;
  }
  if (request.url === "/api/replyloop/status" && request.method === "GET") {
    try { send(response, 200, { ...await replyLoopStatus(), writeToken: coreWriteToken }, origin); }
    catch (error) { send(response, 503, { error: error.message }, origin); }
    return;
  }
  if (["/api/replyloop/start", "/api/replyloop/stop"].includes(request.url) && request.method === "POST") {
    if (!hasCoreWriteAccess(request, origin)) {
      send(response, 403, { error: "Open ReplyLoop from Self Tools to control its service." }, origin);
      return;
    }
    try { send(response, 200, await changeReplyLoop(request.url.endsWith("/start") ? "start" : "stop"), origin); }
    catch (error) { send(response, 409, { error: error.message }, origin); }
    return;
  }
  if (request.url === "/api/jujian/status" && request.method === "GET") {
    try { send(response, 200, { ...await jujianStatus(), writeToken: coreWriteToken }, origin); }
    catch (error) { send(response, 503, { error: error.message }, origin); }
    return;
  }
  if (request.url === "/api/jujian/start" && request.method === "POST") {
    if (!hasCoreWriteAccess(request, origin)) {
      send(response, 403, { error: "Open Jujian from Self Tools to start its service." }, origin);
      return;
    }
    try { send(response, 200, await startJujian(), origin); }
    catch (error) { send(response, 409, { error: error.message }, origin); }
    return;
  }
  if (await serveSelfTools(request, response)) return;
  if (request.method === "GET" && request.url === "/api/still-reader/speech-token") {
    send(response, 200, { token: readerSpeechToken }, origin);
    return;
  }
  if (request.method === "POST" && request.url === "/api/still-reader/speech") {
    if (!origin || !allowedOrigins.has(origin) || request.headers["x-reader-speech-token"] !== readerSpeechToken) {
      send(response, 403, { error: "Open Still Reader to use voice reading." }, origin);
      return;
    }
    try {
      const payload = await readJsonBody(request, 12_000);
      if (typeof payload.text !== "string" || !payload.text.trim() || payload.text.length > 1000
        || !["zh-CN-YunyangNeural", "zh-CN-XiaoxiaoNeural"].includes(payload.voice)) {
        send(response, 400, { error: "Invalid speech request." }, origin);
        return;
      }
      const python = join(homedir(), "Library", "Application Support", "Still Reader", "speech-runtime", "bin", "python");
      const script = join(selfToolsRoot, "tools", "still-reader", "scripts", "edge-speech.py");
      const child = spawn(python, [script], { stdio: ["pipe", "pipe", "ignore"] });
      let result = "";
      let failed = false;
      const timer = setTimeout(() => { failed = true; child.kill(); }, 30_000);
      const cancel = () => { if (!response.writableEnded) child.kill(); };
      response.once("close", cancel);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (data) => { result += data; if (result.length > 8_000_000) { failed = true; child.kill(); } });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(payload));
      child.once("error", () => {
        clearTimeout(timer);
        if (!response.destroyed) send(response, 503, { error: "Voice service is unavailable." }, origin);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        response.off("close", cancel);
        if (response.destroyed || response.writableEnded) return;
        if (code !== 0 || failed) { send(response, 502, { error: "Voice synthesis failed. Check your connection and try again." }, origin); return; }
        try { send(response, 200, JSON.parse(result), origin); }
        catch { send(response, 502, { error: "Voice service returned an invalid response." }, origin); }
      });
    } catch {
      if (!response.destroyed) send(response, 400, { error: "Invalid speech request." }, origin);
    }
    return;
  }
  if (request.url?.startsWith("/api/v1/core/") && await handleCoreRoute(request, response, origin)) return;
  if (request.method === "POST" && request.url === "/api/ai-session-search") {
    if (!origin || !allowedOrigins.has(origin)) {
      send(response, 403, { error: "Open AgentTempo to start an AI search." }, origin);
      return;
    }
    if (aiSearchRunning) {
      send(response, 429, { error: "An AI search is already running." }, origin);
      return;
    }
    try {
      const payload = await readJsonBody(request, 64_000);
      const query = typeof payload.query === "string" ? payload.query.trim() : "";
      if (query.length < 2 || query.length > 300) {
        send(response, 400, { error: "Enter a description between 2 and 300 characters." }, origin);
        return;
      }
      const mode = payload.mode ?? "fast";
      if (!["fast", "deep", "luna"].includes(mode)) {
        send(response, 400, { error: "Choose fast, deep or Luna search." }, origin);
        return;
      }
      const excludedIds = payload.excludedIds ?? [];
      if (!Array.isArray(excludedIds) || excludedIds.length > 1000 || excludedIds.some((id) => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
        send(response, 400, { error: "Invalid excluded session IDs." }, origin);
        return;
      }
      aiSearchRunning = true;
      const abort = new AbortController();
      response.on("close", () => abort.abort());
      send(response, 200, await findSessionsWithOpenAI(rolloutRoot, query, { signal: abort.signal, mode, excludedIds, additionalRoots: [archivedRolloutRoot] }), origin);
    } catch (error) {
      if (!response.destroyed) send(response, 500, { error: error instanceof Error ? error.message : String(error) }, origin);
    } finally {
      aiSearchRunning = false;
    }
    return;
  }
  if (request.method === "POST" && request.url === "/api/local-page") {
    try {
      const payload = await readJsonBody(request);
      const result = await focusOrOpenLocalPage(payload.page);
      send(response, 200, { ok: true, result, page: payload.page }, origin);
    } catch (error) {
      send(response, 400, { error: error instanceof Error ? error.message : String(error) }, origin);
    }
    return;
  }
  if (request.method === "POST" && request.url === "/api/native-alert") {
    try {
      const payload = await readJsonBody(request);
      const title = typeof payload.title === "string" ? payload.title.trim().slice(0, 120) : "";
      const body = typeof payload.body === "string" ? payload.body.trim().slice(0, 280) : "";
      if (!title || !body) {
        send(response, 400, { error: "Title and body are required" }, origin);
        return;
      }
      await deliverNativeAlert(title, body, "manual");
      send(response, 200, { ok: true, delivery: "macOS", silent: true }, origin);
    } catch (error) {
      send(response, 500, { error: error instanceof Error ? error.message : String(error) }, origin);
    }
    return;
  }
  if (request.method === "POST" && request.url === "/api/alert-config") {
    try {
      const payload = await readJsonBody(request, 1_000_000);
      const mode = ["quiet", "balanced", "immediate"].includes(payload.mode) ? payload.mode : "balanced";
      const links = new Map((Array.isArray(payload.links) ? payload.links : [])
        .slice(0, 5000)
        .filter((link) => link && typeof link.threadId === "string" && typeof link.workstreamId === "string")
        .map((link) => [link.threadId, {
          workstreamId: link.workstreamId,
          workstreamTitle: typeof link.workstreamTitle === "string" ? link.workstreamTitle.slice(0, 120) : "AgentTempo",
        }]));
      alertConfig = {
        mode,
        currentWorkstreamId: typeof payload.currentWorkstreamId === "string" ? payload.currentWorkstreamId : null,
        links,
      };
      if (!alertBaselineReady) {
        alertBaseline = alertSignalsFrom(await refreshSessionCache(true));
        alertBaselineReady = true;
      }
      send(response, 200, { ok: true, mode, tracked: links.size }, origin);
    } catch (error) {
      send(response, 500, { error: error instanceof Error ? error.message : String(error) }, origin);
    }
    return;
  }
  if (request.method !== "GET") {
    send(response, 405, { error: "Method not allowed" }, origin);
    return;
  }
  if (request.url === "/health") {
    send(response, 200, {
      ok: true,
      service: "human-workstream-codex-adapter",
      alerts: {
        configured: Boolean(alertConfig),
        mode: alertConfig?.mode ?? null,
        tracked: alertConfig?.links.size ?? 0,
        baselineReady: alertBaselineReady,
      },
    }, origin);
    return;
  }
  if (request.method === "GET" && request.url?.startsWith("/api/session-preview?")) {
    if (!origin || !allowedOrigins.has(origin)) { send(response, 403, { error: "Open AgentTempo to preview a conversation." }, origin); return; }
    const params = new URL(request.url, `http://${host}:${port}`).searchParams;
    const id = params.get("id") ?? "";
    const query = params.get("q") ?? "";
    const anchor = params.get("anchor") ?? "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) || query.length > 300 || anchor.length > 600) {
      send(response, 400, { error: "Invalid preview request." }, origin); return;
    }
    const abort = new AbortController();
    response.on("close", () => abort.abort());
    try {
      const preview = await previewSessionArchive(rolloutRoot, id, { signal: abort.signal, query, anchor, additionalRoots: [archivedRolloutRoot] });
      send(response, preview ? 200 : 404, preview ?? { error: "This conversation is no longer in the local archive." }, origin);
    } catch (error) { if (!response.destroyed) send(response, 500, { error: error instanceof Error ? error.message : "Preview unavailable." }, origin); }
    return;
  }
  if (request.url?.startsWith("/api/session-content-search")) {
    const requestUrl = new URL(request.url, `http://${host}:${port}`);
    const query = requestUrl.searchParams.get("q")?.trim() ?? "";
    if (query.length < 2 || query.length > 300) {
      send(response, 400, { error: "Enter a description between 2 and 300 characters." }, origin);
      return;
    }
    const abort = new AbortController();
    response.on("close", () => abort.abort());
    try {
      const found = await searchSessionArchive(rolloutRoot, query, { signal: abort.signal, additionalRoots: [archivedRolloutRoot] });
      send(response, 200, { ...found, results: found.results.map((item) => ({ id: item.id, title: item.title, snippet: item.snippet, passages: item.passages, matched: item.matched, updatedAt: item.updatedAt })) }, origin);
    } catch (error) {
      if (!response.destroyed) send(response, 500, { error: error instanceof Error ? error.message : String(error) }, origin);
    }
    return;
  }
  if (request.url?.startsWith("/api/page-presence")) {
    const requestUrl = new URL(request.url, `http://${host}:${port}`);
    const tabId = requestUrl.searchParams.get("tabId");
    if (!tabId) {
      send(response, 400, { error: "Missing tabId" }, origin);
      return;
    }
    const existing = pageConnections.get(tabId);
    if (existing && existing !== response) existing.end();
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      ...(origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
    });
    response.write("event: ready\ndata: connected\n\n");
    pageConnections.set(tabId, response);
    // Browser windows reuse their existing SSE socket. The menu already
    // listens to /v1/core/events, and only needs session updates here.
    if (!tabId.startsWith("menu-")) {
      const unsubscribe = coreEvents.subscribe(({ revision }) => {
        response.write(`event: board-revision\ndata: ${revision}\n\n`);
      });
      response.once("close", unsubscribe);
    }
    sessionWatch ??= watchSessions(rolloutRoot, updateSessions);
    trackLocalFiles();
    syncRemoteWatches();
    request.on("close", () => {
      if (pageConnections.get(tabId) !== response) return;
      pageConnections.delete(tabId);
      if (!pageConnections.size) {
        stopWatching();
      }
    });
    return;
  }
  if (request.method === "GET" && request.url?.startsWith("/api/codex-project-sessions?")) {
    try {
      const projectId = new URL(request.url, `http://${host}:${port}`).searchParams.get("projectId");
      if (!projectId) return send(response, 400, { error: "Project ID is required" }, origin);
      send(response, 200, { threads: await codexProjectSessions(projectId) }, origin);
    } catch (error) {
      send(response, 503, { error: error instanceof Error ? error.message : String(error) }, origin);
    }
    return;
  }
  if (request.url?.startsWith("/api/codex-sessions")) {
    try {
      const requestUrl = new URL(request.url, `http://${host}:${port}`);
      const requestedThreadIds = requestUrl.searchParams.getAll("retain")
        .filter((threadId) => /^[0-9a-f-]{36}$/i.test(threadId))
        .slice(0, 200);
      if (requestUrl.searchParams.get("priority") === "active" && cache) {
        cache = await refreshPrioritySessions(cache);
        cacheAt = Date.now();
        send(response, 200, await withLocalConfig(cache), origin);
        void refreshSessionCache(true, requestedThreadIds).catch((error) => {
          process.stderr.write(`[session-refresh] ${new Date().toISOString()} background refresh failed: ${error instanceof Error ? error.message : String(error)}\n`);
        });
        return;
      }
      const result = await withLocalConfig(await refreshSessionCache(false, requestedThreadIds));
      if (requestUrl.searchParams.get("view") === "menu") {
        // The native panel needs no full message previews, project roots or runtime metadata.
        const threads = result.threads.map(({ id, name, hostId, state, currentTask, latestTaskCompletedAt }) =>
          ({ id, name, hostId, state, currentTask, latestTaskCompletedAt }));
        send(response, 200, { threads, sources: { remote: result.sources.remote } }, origin);
      } else {
        send(response, 200, result, origin);
      }
    } catch (error) {
      send(response, 500, { error: error instanceof Error ? error.message : String(error) }, origin);
    }
    return;
  }
  send(response, 404, { error: "Not found" }, origin);
});

server.listen(port, host, () => {
  process.stdout.write(`Codex session adapter listening on http://${host}:${port}\n`);
});

const presenceTimer = setInterval(() => {
  for (const [tabId, response] of pageConnections) {
    try {
      response.write(": keepalive\n\n");
    } catch {
      pageConnections.delete(tabId);
      if (!pageConnections.size) stopWatching();
    }
  }
}, 5_000);
presenceTimer.unref();

let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(presenceTimer);
    stopWatching();
    server.close();
    for (const response of pageConnections.values()) response.end();
    pageConnections.clear();
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 250).unref();
  });
}
