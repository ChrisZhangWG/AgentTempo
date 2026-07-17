#!/usr/bin/env node

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { inspectCodexSessions, refreshPrioritySessions } from "./codex-session-adapter.mjs";

const execFileAsync = promisify(execFile);
const directAlertSound = [
  `${homedir()}/Library/Sounds/codex-notification.wav`,
  "/System/Library/Sounds/Ping.aiff",
].find((path) => existsSync(path));

const host = "127.0.0.1";
const port = Number.parseInt(process.env.HWM_ADAPTER_PORT ?? "4319", 10);
const newProjectRoot = process.env.AGENTTEMPO_NEW_PROJECT_ROOT?.trim()
  || join(homedir(), "Documents", "codex projects", "New project");
let cache = null;
let cacheAt = 0;
let cacheRefreshPromise = null;
let alertConfig = null;
let alertBaseline = new Map();
let alertBaselineReady = false;
const pageConnections = new Map();
let hasSeenPage = false;
let lastPageClosedAt = null;

const allowedOrigins = new Set([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

function send(response, status, payload, origin = null) {
  const corsOrigin = origin && allowedOrigins.has(origin) ? origin : null;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(corsOrigin ? { "Access-Control-Allow-Origin": corsOrigin, Vary: "Origin" } : {}),
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  response.end(JSON.stringify(payload));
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

async function playDirectAlertSound() {
  if (!directAlertSound) throw new Error("No local alert sound file is available");
  await execFileAsync("/usr/bin/afplay", [directAlertSound], { timeout: 5000 });
}

async function deliverNativeAlert(title, body, source = "manual") {
  await Promise.all([showNativeBanner(title, body), playDirectAlertSound()]);
  process.stdout.write(`[native-alert] ${new Date().toISOString()} delivered banner + direct sound (${source})\n`);
}

async function refreshSessionCache(force = false) {
  if (!force && cache && Date.now() - cacheAt <= 2500) return cache;
  if (!cacheRefreshPromise) {
    cacheRefreshPromise = inspectCodexSessions({ limit: 30 })
      .then((result) => {
        cache = result;
        cacheAt = Date.now();
        return result;
      })
      .finally(() => {
        cacheRefreshPromise = null;
      });
  }
  return cacheRefreshPromise;
}

function statesFrom(snapshot) {
  return new Map((snapshot?.threads ?? []).map((thread) => [thread.id, thread.state]));
}

function withLocalConfig(snapshot) {
  return {
    ...snapshot,
    config: { newProjectRoot },
  };
}

async function pollForNativeAlerts() {
  if (pageConnections.size === 0 || !alertConfig) return;
  try {
    const snapshot = await refreshSessionCache(true);
    const nextStates = statesFrom(snapshot);
    if (!alertBaselineReady) {
      alertBaseline = nextStates;
      alertBaselineReady = true;
      return;
    }

    for (const thread of snapshot.threads ?? []) {
      const previousState = alertBaseline.get(thread.id);
      const link = alertConfig.links.get(thread.id);
      if (!previousState || previousState === thread.state || !link) continue;

      if (thread.state === "completed" && alertConfig.mode === "immediate") {
        await deliverNativeAlert("Result ready", `${thread.name} · ${link.workstreamTitle}`, "session-completed");
      }
      if (thread.state === "waiting" && alertConfig.mode !== "quiet" && link.workstreamId !== alertConfig.currentWorkstreamId) {
        const title = thread.waitingKind === "approval" ? "Approval required" : "Codex needs your input";
        await deliverNativeAlert(title, `${thread.name} · ${link.workstreamTitle}`, "session-waiting");
      }
    }
    alertBaseline = nextStates;
  } catch (error) {
    process.stderr.write(`[native-alert] ${new Date().toISOString()} poll failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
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
  if (request.method === "POST" && request.url === "/api/native-alert") {
    try {
      const payload = await readJsonBody(request);
      const title = typeof payload.title === "string" ? payload.title.trim().slice(0, 120) : "";
      const body = typeof payload.body === "string" ? payload.body.trim().slice(0, 280) : "";
      if (!title || !body) {
        send(response, 400, { error: "Title and body are required" }, origin);
        return;
      }
      await deliverNativeAlert(title, body);
      send(response, 200, { ok: true, delivery: "macOS", sound: directAlertSound ? "direct" : null }, origin);
    } catch (error) {
      send(response, 500, { error: error instanceof Error ? error.message : String(error) }, origin);
    }
    return;
  }
  if (request.method === "POST" && request.url === "/api/alert-config") {
    try {
      const payload = await readJsonBody(request, 16_384);
      const mode = ["quiet", "balanced", "immediate"].includes(payload.mode) ? payload.mode : "balanced";
      const links = new Map((Array.isArray(payload.links) ? payload.links : [])
        .slice(0, 100)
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
        alertBaseline = statesFrom(await refreshSessionCache(false));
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
    hasSeenPage = true;
    lastPageClosedAt = null;
    request.on("close", () => {
      if (pageConnections.get(tabId) !== response) return;
      pageConnections.delete(tabId);
      if (pageConnections.size === 0) lastPageClosedAt = Date.now();
    });
    return;
  }
  if (request.url?.startsWith("/api/codex-sessions")) {
    try {
      const requestUrl = new URL(request.url, `http://${host}:${port}`);
      if (requestUrl.searchParams.get("priority") === "active" && cache) {
        cache = await refreshPrioritySessions(cache);
        cacheAt = Date.now();
        send(response, 200, withLocalConfig(cache), origin);
        void refreshSessionCache(true).catch((error) => {
          process.stderr.write(`[session-refresh] ${new Date().toISOString()} background refresh failed: ${error instanceof Error ? error.message : String(error)}\n`);
        });
        return;
      }
      send(response, 200, withLocalConfig(await refreshSessionCache(false)), origin);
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
    }
  }
  if (hasSeenPage && pageConnections.size === 0 && lastPageClosedAt && Date.now() - lastPageClosedAt >= 15_000) {
    process.stdout.write("Last AgentTempo page closed; stopping local services.\n");
    process.exit(0);
  }
}, 5_000);
presenceTimer.unref();

const alertTimer = setInterval(() => {
  void pollForNativeAlerts();
}, 15_000);
alertTimer.unref();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    clearInterval(presenceTimer);
    clearInterval(alertTimer);
    for (const response of pageConnections.values()) response.end();
    server.close(() => process.exit(0));
  });
}
