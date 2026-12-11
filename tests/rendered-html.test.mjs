import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  appServerListLimit,
  appServerThreadSnapshot,
  codexProjectsFromState,
  currentTaskFromUserText,
  isInternalGuardianSession,
  isInternalSpawnedSubagentSession,
  inferJsonlStatus,
  isHumanUserMessage,
  latestSessionRollouts,
  missingRetainedThreadIds,
  mapWithConcurrency,
  modifiedWithinRecentDays,
  rolloutThreadId,
  resolveCodexExecutable,
  selectRetainedRolloutFiles,
  selectRetainedThreads,
} from "../scripts/codex-session-adapter.mjs";

test("keeps a completed Session completed when an internal task start has no newer user or agent activity", () => {
  const status = inferJsonlStatus({
    latestTaskStartedAt: 300,
    latestTaskCompletedAt: 200,
    latestUserMessageAt: 100,
    latestAgentActivityAt: 100,
    pendingAttentionCalls: new Map(),
  }, Date.now() - 60 * 60_000);

  assert.equal(status.state, "completed");
  assert.match(status.reason, /no new user message or agent activity/);
});

test("treats a delegated turn with agent activity but no newer user message as running", () => {
  const status = inferJsonlStatus({
    latestTaskStartedAt: 300,
    latestTaskCompletedAt: 200,
    latestUserMessageAt: 100,
    latestAgentActivityAt: 350,
    pendingAttentionCalls: new Map(),
  }, Date.now() - 5_000);

  assert.equal(status.state, "running");
  assert.equal(status.latestAgentActivityAt, 350);
});

test("treats a task started after a newer user message as unfinished", () => {
  const status = inferJsonlStatus({
    latestTaskStartedAt: 300,
    latestTaskCompletedAt: 200,
    latestUserMessageAt: 250,
    latestAgentActivityAt: 100,
    pendingAttentionCalls: new Map(),
  }, Date.now() - 60 * 60_000);

  assert.equal(status.state, "stale");
});

test("mirrors the authoritative Codex Project collection without inferred session folders", () => {
  const state = {
    "electron-saved-workspace-roots": [
      "/Users/example/Documents/codex projects/New project",
      "/Users/example/Documents/Orbit Store",
    ],
    "local-projects": {
      "new": { id: "new", name: "New project", rootPaths: ["/Users/example/Documents/codex projects/New project"] },
      "stock-current": { id: "stock-current", name: "Orbit Store", rootPaths: ["/Users/example/Documents/Orbit Store"] },
      "stock-legacy": { id: "stock-legacy", name: "Orbit Store", rootPaths: ["/Users/example/Documents/codex projects/Orbit Store"] },
      "smart": { id: "smart", name: "Atlas API", rootPaths: ["/Users/example/Documents/codex projects/Atlas API"] },
    },
    "project-order": ["smart", "stock-current", "stock-legacy", "new"],
  };
  assert.deepEqual(
    codexProjectsFromState(state, [
      "/Users/example/Documents/Orbit Store",
      "/Users/example/Documents/codex projects/Atlas API/subfolder",
    ]),
    [
      { id: "smart", name: "Atlas API", root: "/Users/example/Documents/codex projects/Atlas API", roots: ["/Users/example/Documents/codex projects/Atlas API"] },
      { id: "stock-current", name: "Orbit Store", root: "/Users/example/Documents/Orbit Store", roots: ["/Users/example/Documents/Orbit Store"] },
      { id: "stock-legacy", name: "Orbit Store", root: "/Users/example/Documents/codex projects/Orbit Store", roots: ["/Users/example/Documents/codex projects/Orbit Store"] },
      { id: "new", name: "New project", root: "/Users/example/Documents/codex projects/New project", roots: ["/Users/example/Documents/codex projects/New project"] },
    ],
  );
});

test("maps the latest Codex sidebar name ahead of the original preview", () => {
  const thread = appServerThreadSnapshot({
    id: "thread-1",
    sessionId: "session-1",
    name: "Renamed in Codex",
    preview: "Original first message",
    status: { type: "idle" },
  });

  assert.equal(thread.name, "Renamed in Codex");
  assert.equal(thread.preview, "Original first message");
});

test("ignores injected plugin context when choosing a session's user message", () => {
  assert.equal(isHumanUserMessage({
    type: "message",
    role: "user",
    internal_chat_message_metadata_passthrough: {
      content_item_kinds: ["plugins.recommendations", "agents_md.instructions", "environments.environment_context"],
    },
  }), false);
  assert.equal(isHumanUserMessage({
    type: "message",
    role: "user",
    internal_chat_message_metadata_passthrough: { content_item_kinds: ["user.text", "user.image"] },
  }), true);
  assert.equal(isHumanUserMessage({
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: "<recommended_plugins>list</recommended_plugins>\n<environment_context>context</environment_context>" }],
  }), false);
  assert.equal(isHumanUserMessage({ type: "message", role: "user" }), true);
});

test("finds linked Sessions missing from the recent App Server page", () => {
  assert.deepEqual(
    missingRetainedThreadIds(
      [{ id: "recent-1" }, { id: "recent-2" }],
      ["recent-2", "older-linked", "older-linked"],
    ),
    ["older-linked"],
  );
});

test("widens App Server discovery for retained Sessions without unbounded reads", async () => {
  assert.equal(appServerListLimit(30, 203), 100);
  assert.equal(appServerListLimit(30, 800), 100);
  assert.equal(resolveCodexExecutable("codex"), "codex");
  assert.notEqual(resolveCodexExecutable("/missing/codex"), "/missing/codex");

  let active = 0;
  let maximumActive = 0;
  const values = await mapWithConcurrency(Array.from({ length: 24 }, (_, index) => index), 4, async (value) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
    return value * 2;
  });
  assert.equal(maximumActive, 4);
  assert.deepEqual(values, Array.from({ length: 24 }, (_, index) => index * 2));
});

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the single-console product shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>AgentTempo — Workstreams and Agent Status<\/title>/i);
  assert.match(html, /AgentTempo/);
  assert.match(html, /Refreshing…/);
  assert.match(html, /Auto every 15s/);
  assert.match(html, /Alerts · [\s\S]*?Balanced/);
  assert.match(html, /Enable Chrome fallback/);
  assert.doesNotMatch(html, /Mirrored automatically from Codex/);
  assert.doesNotMatch(html, /Create Project/);
  assert.match(html, /aria-label="Project folders"/);
  assert.match(html, />Sessions</);
  assert.match(html, /Search Sessions/);
  assert.match(html, />Messages</);
  assert.doesNotMatch(html, /Current workstream/);
  assert.doesNotMatch(html, /Session Queue/);
  assert.doesNotMatch(html, /Task timeline/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/);
});

test("includes automatic local refresh and persistent thread grouping", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  const adapter = await readFile(new URL("../scripts/codex-session-adapter.mjs", import.meta.url), "utf8");
  const server = await readFile(new URL("../scripts/codex-session-server.mjs", import.meta.url), "utf8");
  const liveRunner = await readFile(new URL("../scripts/dev-live.mjs", import.meta.url), "utf8");
  const launcher = await readFile(new URL("../scripts/launcher/start-agenttempo.mjs", import.meta.url), "utf8");
  const packageJson = await readFile(new URL("../package.json", import.meta.url), "utf8");

  assert.match(page, /setInterval\([^;]+15_000/s);
  assert.match(page, /http:\/\/127\.0\.0\.1:4319\/self-tools\//);
  assert.match(page, /target="agenttempo-self-tools"/);
  assert.match(page, /aria-label="Open Self Tools"/);
  assert.match(page, /<span aria-hidden="true">↗<\/span>/);
  assert.doesNotMatch(page, /self-tools-open-new-tab/);
  assert.match(server, /const selfToolsMountPath = "\/self-tools"/);
  assert.match(server, /fileStream\.once\("error",/);
  assert.match(server, /response\.once\("close", stopReading\)/);
  assert.doesNotMatch(server, /createReadStream\(file, rangeMatch \? \{ start, end \} : undefined\)\.pipe\(response\)/);
  assert.match(server, /async function focusOrOpenLocalPage\(/);
  assert.match(server, /\/api\/local-page/);
  assert.match(server, /async function serveSelfTools\(/);
  assert.match(server, /Self Tools path is outside the configured folder/);
  assert.match(server, /"Accept-Ranges": "bytes"/);
  assert.match(server, /if \(await serveSelfTools\(request, response\)\) return/);
  assert.match(page, /hwm\.workstreams\.v1/);
  assert.match(page, /hwm\.assignments\.v1/);
  assert.match(page, /hwm\.timeline-tasks\.v1/);
  assert.match(page, /hwm\.workstream-project-roots\.v2/);
  assert.doesNotMatch(page, /hwm\.dismissed-attention\.v1/);
  assert.match(page, /hwm\.hidden-threads\.v1/);
  assert.match(page, /hwm\.hidden-workstreams\.v1/);
  assert.match(page, /hwm\.notification-mode\.v1/);
  assert.match(page, /hwm\.notification-volume\.v1/);
  assert.match(page, /hwm\.auto-route-known-threads\.v1/);
  assert.match(page, /coreHydrationTargetRef\.current = \{ \.\.\.core, pendingSessionIntent: null \}/);
  assert.match(page, /if \(!hasSameCoreContent\(target, renderedState\)\) return/);
  assert.match(page, /workstreams: workstreams\.map\(\(\{ id, title, subtitle \}\) => \(\{ id, title, subtitle \}\)\)/);
  assert.doesNotMatch(page, /\/Users\/example/);
  assert.match(page, /codexNewProjectRoot/);
  assert.match(page, /client\.createSession\(workstreamId, taskId, requestId\)/);
  assert.doesNotMatch(page, /codex:\/\/threads\/new/);
  assert.match(page, /import \{ sessionPromotionProject \} from "\.\/lib\/session-project-routing"/);
  assert.match(page, /newlyObservedRecentActivity/);
  assert.match(page, /autoPromotionBaselineAt\.current = Date\.now\(\)/);
  assert.match(page, /A page load, reload, or hot reload is a read-only baseline/);
  assert.match(page, /enteredActiveState/);
  assert.match(page, /newlyUnread/);
  assert.match(page, /setOverviewProjectLanes/);
  assert.match(page, /setOverviewProjectOrderIds/);
  assert.match(page, /setOverviewSessionOrderByWorkstream/);
  assert.match(page, /new-codex-session-button/);
  assert.match(page, /Create a new Codex session for/);
  assert.match(page, /function normalizedProjectRoot\(/);
  assert.match(page, /setWorkstreamProjectRoots/);
  assert.match(page, /reconcileCodexProjects/);
  assert.match(page, /codexProjectsAuthoritative/);
  assert.doesNotMatch(page, /normalizedProjectRoot\(threadById\.get\(threadId\)\?\.cwd\)/);
  assert.match(page, /function beginNewCodexSession\(/);
  assert.match(page, /Sessions waiting to be placed/);
  assert.match(page, /className="task-new-session-button task-icon-button"/);
  assert.match(page, /function NewSessionIcon\(/);
  assert.match(page, /function EditIcon\(/);
  assert.match(page, /function DeleteIcon\(/);
  assert.match(page, /className="delete task-icon-button"/);
  assert.match(page, /aria-label={`Edit \$\{task\.title\}`}/);
  assert.match(page, /aria-label={`Delete \$\{task\.title\}`}/);
  assert.match(page, /function createWorkstream\(/);
  assert.match(page, /function assignThread\(/);
  assert.match(page, /const threadWorkstreamIdsById = useMemo/);
  assert.match(page, /timelineTasks\.forEach\(\(task\) => task\.sessionIds\.forEach/);
  assert.doesNotMatch(page, /previousWorkstreamId/);
  assert.match(page, /function startThreadDrag\(/);
  assert.match(page, /application\/x-agenttempo-thread/);
  assert.match(page, /thread-drop-active/);
  assert.match(page, /assignThread\(threadId, current\.id\)/);
  assert.match(page, /assignThread\(threadId, ""\)/);
  assert.match(page, /function deleteCurrentWorkstream\(/);
  assert.match(page, /targetIsVisible && visibleWorkstreams\.length <= 1/);
  assert.match(page, /releasedThreadIds/);
  assert.match(page, /folder-delete-button/);
  assert.match(page, /aria-label={`Delete \$\{item\.title\}`}/);
  assert.match(page, /function renameCurrentWorkstream\(/);
  assert.match(page, /function reorderWorkstream\(/);
  assert.match(page, /className="workstream-drag-handle"/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /\.workstream-drag-handle \{[\s\S]*?top: 50%;[\s\S]*?left: 0;[\s\S]*?width: 26px;[\s\S]*?height: 48px;/);
  assert.match(page, /workstreamReorderTarget/);
  assert.match(page, /event\.clientY < bounds\.top \+ bounds\.height \/ 2 \? "before" : "after"/);
  assert.doesNotMatch(page, /title="Open workstream · drag card to reorder"/);
  assert.match(page, /function moveWorkstreamToFolder\(/);
  assert.match(page, /function restoreWorkstream\(/);
  assert.match(page, /Project Folder/);
  assert.doesNotMatch(page, /You decide when work is done/);
  assert.match(page, /visibleWorkstreams\.map/);
  assert.match(page, /className="workstream-card-menu"/);
  assert.match(page, /details\[data-popover-menu\]\[open\]/);
  assert.match(page, /document\.addEventListener\("pointerdown", closeOpenPopoverMenus\)/);
  assert.match(page, /className="notification-menu" data-popover-menu="true"/);
  assert.match(page, /className="workstream-card-menu" data-popover-menu="true"/);
  assert.match(page, /workstream-title-row/);
  assert.match(page, /project-unread-count/);
  assert.match(page, /function locateProjectSession\(/);
  assert.match(page, /Control center/);
  assert.match(page, /Active and linked sessions in one place/);
  assert.match(page, /function openOverviewSessionInProject\(/);
  assert.match(page, /function openOverview\(\)/);
  assert.match(page, /const \[overviewOpen, setOverviewOpen\] = useState\(true\)/);
  assert.match(page, /onClick=\{openOverview\}/);
  assert.match(page, /defaultPinnedProjectIds/);
  assert.match(page, /overviewAttentionThreads/);
  assert.match(page, /overviewRunningThreads/);
  assert.doesNotMatch(page, /Overview board/);
  assert.match(page, /overviewProjectGroups/);
  assert.match(page, /const laneGroups = overviewProjectGroups\.filter/);
  assert.match(page, /overview-zone-grid/);
  assert.doesNotMatch(page, /new ResizeObserver/);
  assert.doesNotMatch(page, /packOverviewCards/);
  assert.match(await readFile(new URL("../app/components/use-project-pointer-drag.ts", import.meta.url), "utf8"), /projectDropTarget/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /grid-template-columns: repeat\(auto-fill, minmax\(min\(280px, 100%\), 360px\)\)/);
  assert.match(page, /StudioProjectShelf/);
  assert.doesNotMatch(page, /overviewOnDeckCollapsed/);
  assert.match(page, /id="overview-focus-projects"/);
  assert.doesNotMatch(page, /High-intensity work you are actively driving\./);
  assert.match(page, /OVERVIEW_PROJECT_LANES_KEY/);
  assert.match(page, /setOverviewProjectLane/);
  assert.match(page, /project-cluster/);
  assert.match(page, /project-status-\$\{group\.visualState\}/);
  assert.match(page, /threads\.every\(\(thread\) => thread\.state === "completed"\)/);
  assert.match(page, /className="studio-project-grip"/);
  const tempoCss = await readFile(new URL("../app/tempo.css", import.meta.url), "utf8");
  assert.match(page, /Also in/);
  assert.doesNotMatch(page, /Overview board/);
  assert.match(page, /shelf-layout/);
  assert.doesNotMatch(page, /className={`overview-project-rail/);
  assert.match(page, /overviewDraggingWorkstreamId/);
  assert.match(page, /pinOverviewWorkstream/);
  assert.match(page, /function ChooseSessionsIcon/);
  assert.match(page, /function OpenInCodexIcon/);
  assert.match(page, /aria-label={`View sessions for \$\{group\.workstream\.title\}`}/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /grid-template-columns: 27px minmax\(0, 1fr\) 98px/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /grid-template-columns: repeat\(3, 30px\)/);
  assert.match(page, /Open \$\{group\.workstream\.title\} in Codex/);
  assert.match(page, /codexThreadUrl\(overviewCodexProjectThread\)/);
  assert.match(page, /overviewSessionCreationPending = creatingSession\?\.workstreamId === group\.workstream\.id/);
  assert.doesNotMatch(page, />Codex ↗<\/a>/);
  assert.match(page, /function HideFromBoardIcon/);
  assert.doesNotMatch(page, /studio-stack-toggle/);
  assert.match(tempoCss, /data-masonry="on"/);
  assert.match(page, /function LocateIcon/);
  assert.match(page, /className="overview-session-more"/);
  assert.match(page, /<span>Locate in Project<\/span>/);
  assert.match(page, /className="overview-session-overflow-actions"/);
  assert.match(page, /className="studio-row-hide" disabled=\{!coreHydrated\}/);
  assert.match(page, /className="overview-open-button"/);
  assert.match(page, /className="studio-remove-project"/);
  assert.match(page, /className="overview-project-drag-zone"/);
  assert.match(page, /title="Drag Project to any grid position"/);
  assert.match(page, /projectPointer\.begin/);
  assert.doesNotMatch(page, /overview-project-drag-handle/);
  assert.match(page, /function moveOverviewWorkstreamToSlot/);
  assert.match(page, /function storeShelfProject/);
  assert.match(page, /function restoreShelfProject/);
  assert.match(page, /data-overview-workstream-id=\{group\.workstream\.id\}/);
  assert.match(page, /data-overview-lane=\{group\.lane\}/);
  assert.match(page, /overviewShelfPinnedWorkstreamIds/);
  assert.doesNotMatch(page, /className="overview-project-slot-placeholder"/);
  assert.match(page, /data-drop-label/);
  assert.match(page, /function removeOverviewWorkstream/);
  assert.match(page, /OVERVIEW_PROJECT_ORDER_KEY/);
  assert.match(page, /OVERVIEW_HIDDEN_WORKSTREAMS_KEY/);
  assert.match(page, /displayWorkstreams\.map/);
  assert.match(page, /overviewSelectedThreadIds/);
  assert.match(page, /overviewDismissedThreadIds/);
  assert.match(page, /OVERVIEW_DISMISSED_THREADS_KEY/);
  assert.match(page, /overviewPinnedThreadIds/);
  assert.doesNotMatch(page, /SessionPickerSearch|Add sessions|overviewPickerWorkstreamId/);
  assert.match(page, /Search in the Sessions sidebar and drag a session here/);
  assert.doesNotMatch(tempoCss, /search-results-open[^{}]*\{[^}]*--right-rail\s*:/);
  assert.match(page, /function hideSessionFromBoard/);
  assert.doesNotMatch(page, /Unlink from this Project/);
  assert.match(page, /function OverviewReadStateControl/);
  assert.match(page, /className={`session-state \$\{tone\} overview-session-state-control/);
  assert.doesNotMatch(page, /className="overview-unread-badge"/);
  assert.match(page, /className="overview-session-more-menu"/);
  assert.doesNotMatch(page, /className="overview-more-remove"/);
  assert.doesNotMatch(page, /automaticallyShown \? "Active" : selectedForOverview \? "Remove" : "Add"/);
  assert.doesNotMatch(page, /Choose Sessions to keep on this board/);
  assert.match(page, /function beginNewCodexSessionForWorkstream/);
  assert.match(page, /onClick=\{\(\) => void beginNewCodexSessionForWorkstream\(group\.workstream\.id\)\}/);
  assert.match(page, /className="overview-new-session-button overview-project-icon-action"/);
  assert.match(page, /<NewSessionIcon \/>/);
  assert.match(page, /className="overview-session-rail"/);
  assert.match(page, /Name, task, path, or message…/);
  assert.match(page, /overviewSessionRailThreads/);
  assert.match(page, /OVERVIEW_MANUAL_THREAD_LINKS_KEY/);
  assert.match(page, /function linkOverviewSessionToProject/);
  assert.match(page, /linkOverviewSessionToProject\(sessionId, group\.workstream\.id\)/);
  assert.doesNotMatch(page, /Project overview/);
  assert.match(page, /<OpenInCodexIcon \/>/);
  assert.match(page, /onDoubleClick=\{\(\) => locateProjectSession\(item\.id, projectThreads\)\}/);
  assert.match(page, /double-click to locate unread session/);
  assert.match(page, /double-click to locate running session/);
  assert.match(page, /threads\.find\(\(thread\) => thread\.state === "running"\)/);
  assert.match(page, /className="project-unread-count project-unread-locate"/);
  assert.match(page, /data-thread-id=\{thread\.id\}/);
  assert.match(page, /scrollIntoView\(\{ behavior: "smooth", block: "center" \}\)/);
  assert.match(page, /const highlightDelay = .* \? 0 : 140/);
  assert.match(page, /locate-unread-pulse/);
  assert.match(page, /locate-running-pulse/);
  assert.match(page, /DEFAULT_DOCUMENT_TITLE/);
  assert.match(page, /function unreadFaviconHref\(/);
  assert.match(page, /document\.title = totalUnreadCount > 0/);
  assert.match(page, /link\[rel~="icon"\]/);
  assert.match(page, /totalUnreadCount > 99 \? "99\+"/);
  assert.doesNotMatch(page, /const badgeText =/);
  assert.match(page, /<circle cx="52" cy="12" r="7" fill="#FF5A52"/);
  assert.match(page, /function ReadStateButton\(/);
  assert.match(page, /function setThreadUnread\(/);
  assert.match(page, /hwm\.unread-thread-ids\.v1/);
  assert.match(page, /unreadSince === true \? \[\[threadId, 1\]\]/);
  assert.match(page, /latestUserMessageAt/);
  assert.match(page, /latestTaskCompletedAt/);
  assert.match(page, /COMPLETION_CURSORS_KEY/);
  assert.match(page, /latestCompletion > observedCompletion/);
  assert.match(page, /hasNewTimestampedCompletion\(latestCompletion, observedCompletion, previous\?\.state, wasDiscoveredAfterBaseline\)/);
  assert.match(page, /COMPLETION_CURSOR_CLEANUP_KEY/);
  assert.doesNotMatch(page, /overviewPriorityThreads/);
  assert.doesNotMatch(page, /Priority sessions/);
  assert.match(page, /thread\.state !== "completed" && unreadSince/);
  assert.match(page, /setPendingReadStateMutations/);
  assert.match(page, /setThreadUnread\(threadId, false, undefined, completedAt\)/);
  assert.match(page, /writer\.mutate\(\(\) => client\.setThreadUnread/);
  assert.match(page, /className={`session-read-toggle/);
  assert.match(page, /\{!task\.completed && <ReadStateButton/);
  assert.match(adapter, /latestUserMessageAt/);
  assert.match(adapter, /latestTaskCompletedAt/);
  assert.match(adapter, /\["running", "waiting", "stale"\]\.includes\(thread\.state\)/);
  assert.match(adapter, /createReadStream\(file\.path/);
  assert.doesNotMatch(adapter, /readFile\(file\.path,\s*"utf8"\)/);
  assert.match(page, /queue-session-title/);
  assert.match(page, /function selectWorkstream\(workstreamId: string\) \{\s+closeOverview\(\);\s+setSelected\(workstreamId\);\s+\}/);
  assert.match(page, /unreadCount/);
  assert.match(page, /folderUnreadCount/);
  assert.doesNotMatch(page, /Running · \$\{running\}/);
  assert.doesNotMatch(page, /className={`status-dot/);
  assert.doesNotMatch(page, /className="subtitle"/);
  assert.match(page, /project-session-dot/);
  assert.doesNotMatch(page, /progress-track/);
  assert.match(page, /openRenameWorkstream\(item\.id\)/);
  assert.match(page, /setDeleteTaskId\(item\.id\)/);
  assert.match(page, /function hideThread\(/);
  assert.match(page, /codex:\/\/threads\//);
  assert.match(page, /currentAttentionByThread/);
  assert.doesNotMatch(page, /otherAttentionItems/);
  assert.doesNotMatch(page, /task-status-card/);
  assert.doesNotMatch(page, /event-note/);
  assert.match(page, /task-timeline/);
  assert.match(page, /timeline-marker/);
  assert.match(page, /function createTimelineTask\(/);
  assert.match(page, /function toggleTimelineTask\(/);
  assert.match(page, /function addSessionToTimelineTask\(/);
  assert.match(page, /function removeSessionFromTimelineTask\(/);
  assert.match(page, /function moveTimelineSessionToQueue\(/);
  assert.match(page, /application\/x-agenttempo-source-task/);
  assert.match(page, /startThreadDrag\(event, thread\.id, task\.id\)/);
  assert.match(page, /Release to remove from this task/);
  assert.match(page, /function beginEditingTimelineTask\(/);
  assert.match(page, /function saveTimelineTaskTitle\(/);
  assert.match(page, /function reorderTimelineTask\(/);
  assert.match(page, /function finishTimelineTaskDrag\(/);
  assert.match(page, /application\/x-agenttempo-timeline-task/);
  assert.match(page, /timeline-task-drag-handle/);
  assert.match(page, /timelineReorderTarget/);
  assert.match(page, /timeline-task-form timeline-task-form-end/);
  assert.match(page, /Add next task/);
  assert.match(page, /timeline-title-edit/);
  assert.match(page, /Search all unlinked sessions/);
  assert.match(page, /function refreshSessionQueue\(/);
  assert.match(page, /Current task/);
  assert.match(page, /thread\.currentTask/);
  assert.match(page, /searchParams\.set\("priority", "active"\)/);
  assert.match(page, /searchParams\.append\("retain", threadId\)/);
  assert.match(page, /older sessions follow in the background/);
  assert.match(page, /visibleQueueThreads/);
  assert.match(page, /\{ running: 0, waiting: 1, completed: 2, stale: 3 \}/);
  assert.match(page, /sessionScope/);
  assert.match(page, /useState<"all" \| "unlinked">\("all"\)/);
  assert.match(page, /session-scope/);
  assert.match(page, /All local sessions, including sessions already linked/);
  assert.match(page, /threadWorkstreamIdsById\.get\(thread\.id\)/);
  assert.doesNotMatch(page, /Choose work/);
  assert.doesNotMatch(page, /<select value=""/);
  assert.match(page, /The same session can appear under more than one task/);
  assert.match(page, /threadWorkstreamIdsById\.get\(thread\.id\)\?\.has\(item\.id\)/);
  assert.match(page, /function reorderSessionInTimelineTask\(/);
  assert.match(page, /className="timeline-session-drag-handle"/);
  assert.match(page, /sessionReorderTarget/);
  assert.match(page, /event\.clientY < bounds\.top \+ bounds\.height \/ 2 \? "before" : "after"/);
  assert.match(page, /renderUnplacedProjectSessions\(true\)/);
  assert.match(page, /Tasks are optional/);
  assert.match(page, /Open .* in Codex/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /\.timeline-session-card > a \{ min-width: 104px; min-height: 44px;/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /\.unplaced-session-card > a \{ min-width: 132px; min-height: 44px;/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /\.timeline-session-card\.unread-result\.locate-unread-pulse/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /@keyframes locate-running-session/);
  assert.match(page, /task\.completed \? "in-completed-task"/);
  assert.match(page, /Mark .* complete/);
  assert.doesNotMatch(page, /Mark handled/);
  assert.doesNotMatch(page, /Change the workstream for/);
  assert.doesNotMatch(page, /Needs You Elsewhere/);
  assert.match(page, /Codex sessions themselves will not be deleted/);
  assert.doesNotMatch(page, /AI grouping automatically/);
  assert.match(page, /does not call AI or consume usage/);
  assert.match(page, /window\.Notification\.requestPermission\(\)/);
  assert.match(page, /\/api\/native-alert/);
  assert.match(page, /\/api\/alert-config/);
  assert.match(page, /method: "POST"/);
  assert.match(page, /new window\.Notification/);
  assert.match(page, /silent: true/);
  assert.match(page, /AgentTempo native alert test/);
  assert.doesNotMatch(page, /Notification sound volume/);
  assert.match(page, /30_000/);
  assert.match(page, /newlyUnreadThreads\.push\(thread\)/);
  assert.match(page, /showSystemNotification\("Result ready"/);
  assert.doesNotMatch(page, /if \(!isCurrentWorkstream\)/);
  assert.match(page, /if \(hasNewCompletion && isLinked\) \{/);
  assert.match(page, /thread\.state === "waiting"/);
  assert.match(page, /hasObservedThreadStates/);
  assert.match(page, /New result/);
  assert.match(page, /new EventSource\(`/);
  assert.match(page, /\/api\/page-presence\?tabId=/);
  assert.match(server, /127\.0\.0\.1/);
  assert.match(server, /allowedOrigins/);
  assert.match(server, /\/usr\/bin\/osascript/);
  assert.doesNotMatch(server, /afplay|playDirectAlertSound|playSentMessageSound|sent-message-sound/);
  assert.match(server, /delivered silent banner/);
  assert.match(server, /request\.method === "POST"/);
  assert.match(server, /pollForNativeAlerts/);
  assert.match(server, /refreshPrioritySessions/);
  assert.match(server, /background refresh failed/);
  assert.match(server, /server\.closeAllConnections\?\.\(\)/);
  assert.match(server, /let shuttingDown = false/);
  assert.match(server, /AGENTTEMPO_NEW_PROJECT_ROOT/);
  assert.match(server, /config: \{ newProjectRoot \}/);
  assert.match(server, /baselineReady: alertBaselineReady/);
  assert.match(server, /function alertSignalsFrom\(/);
  assert.match(server, /15_000/);
  assert.match(server, /text\/event-stream/);
  assert.match(server, /pageConnections\.size === 0/);
  assert.match(server, /15_000/);
  assert.match(liveRunner, /dev-live\.pid/);
  assert.match(liveRunner, /spawn\(process\.execPath, \["--watch", "scripts\/codex-session-server\.mjs"\]/);
  assert.match(liveRunner, /child\.on\("exit"/);
  assert.match(launcher, /detached: true/);
  assert.match(launcher, /http:\/\/127\.0\.0\.1:3000\//);
  assert.match(launcher, /AgentTempo\.log/);
  assert.match(launcher, /CODEX_EXECUTABLE: codexExecutable/);
  assert.match(launcher, /ChatGPT\.app\/Contents\/Resources\/codex/);
  assert.match(packageJson, /"launch": "node scripts\/launcher\/start-agenttempo\.mjs"/);
});

test("extracts a compact current task without calling AI", () => {
  assert.equal(currentTaskFromUserText("Please update the project dashboard\nwith the latest state"), "Please update the project dashboard with the latest state");
  assert.equal(currentTaskFromUserText(`# Files mentioned by the user:

## codex-clipboard-example.png: /tmp/codex-clipboard-example.png

Image attachment: true

## My request:
Find the session about my train ticket refund.
<image name=[Image #1] path="/tmp/codex-clipboard-example.png">  </image>`), "Find the session about my train ticket refund.");
  assert.equal(
    currentTaskFromUserText(`# Response annotations:
<response-annotations>
[{"text":"Earlier answer","annotation":"Show this task in AgentTempo"}]
</response-annotations>

## My request for Codex:
`),
    "Show this task in AgentTempo",
  );
});

test("includes old Codex sessions when their rollout was updated recently", () => {
  const nowMs = Date.parse("2026-07-27T00:00:00.000Z");
  assert.equal(modifiedWithinRecentDays(Date.parse("2026-07-26T23:59:00.000Z"), nowMs, 7), true);
  assert.equal(modifiedWithinRecentDays(Date.parse("2026-07-19T23:59:00.000Z"), nowMs, 7), false);
});

test("retains linked sessions outside the recent queue limit", () => {
  const retainedId = "019f721f-e846-73c1-a7c3-35a451ba189e";
  const recentId = "019f721a-b66e-76c2-89ee-b24505a54b3e";
  const files = [
    { path: `/tmp/rollout-new-${recentId}.jsonl` },
    { path: "/tmp/rollout-other-019f7000-0000-7000-8000-000000000000.jsonl" },
    { path: `/tmp/rollout-old-${retainedId}.jsonl` },
  ];
  assert.equal(rolloutThreadId(files[2].path), retainedId);
  assert.deepEqual(
    selectRetainedRolloutFiles(files, 1, [retainedId]).map((file) => file.path),
    [files[0].path, files[2].path],
  );
  assert.deepEqual(
    selectRetainedThreads([
      { id: recentId },
      { id: "019f7000-0000-7000-8000-000000000000" },
      { id: retainedId },
    ], 1, [retainedId]).map((thread) => thread.id),
    [recentId, retainedId],
  );
});

test("uses the durable Session ID and newest lifecycle evidence across resume rollouts", () => {
  const threadId = "01a0610f-78ce-7460-81b3-3a15e85247dc";
  const continuationId = "01a06110-2336-7231-82d9-b50c702d7765";
  const continuationPath = `/tmp/rollout-2026-09-02T15-40-42-${threadId}_${continuationId}.jsonl`;
  assert.equal(rolloutThreadId(continuationPath), threadId);
  assert.deepEqual(selectRetainedRolloutFiles([{ path: continuationPath }], 0, [threadId]), [{ path: continuationPath }]);

  const latest = latestSessionRollouts([
    { id: threadId, state: "running", recencyAt: 300, latestTaskStartedAt: 300_000, rolloutPath: continuationPath },
    { id: threadId, state: "stale", recencyAt: 100, latestTaskStartedAt: 100_000, rolloutPath: "/tmp/original.jsonl" },
    { id: "another", state: "completed", recencyAt: 200, latestTaskCompletedAt: 200_000 },
  ]);
  assert.deepEqual(latest.map((thread) => [thread.id, thread.state]), [
    [threadId, "running"],
    ["another", "completed"],
  ]);
});

test("filters internal guardian approval sessions without hiding other subagents", () => {
  assert.equal(isInternalGuardianSession({ source: { subagent: { other: "guardian" } } }), true);
  assert.equal(isInternalGuardianSession({ source: { subAgent: { other: "guardian" } } }), true);
  assert.equal(isInternalGuardianSession({ source: { subagent: { other: "review" } } }), false);
  assert.equal(isInternalGuardianSession({ source: { subagent: { other: "worker" } } }), false);
  assert.equal(isInternalGuardianSession({ source: "subAgentOther" }), false);
});

test("filters Codex thread_spawn subagents while retaining their parent session", () => {
  assert.equal(isInternalSpawnedSubagentSession({
    source: {
      subAgent: {
        thread_spawn: {
          parent_thread_id: "parent-thread",
          depth: 1,
          agent_nickname: "Ampere",
        },
      },
    },
  }), true);
  assert.equal(isInternalSpawnedSubagentSession({ source: "vscode" }), false);
  assert.equal(isInternalSpawnedSubagentSession({ source: { subagent: { other: "worker" } } }), false);
});

test("question replies show human text without protocol metadata", () => {
  assert.equal(currentTaskFromUserText('<send_user_message_question_reply>[{"questionItemId":"private-id","question":"Choose","answer":"Use option A"}]</send_user_message_question_reply>'), "Use option A");
  assert.equal(currentTaskFromUserText('<send_user_message_question_reply>broken'), "Replied to a question");
});

test("scheduled task previews show the task rather than heartbeat metadata", () => {
  assert.equal(currentTaskFromUserText('<heartbeat><automation_id>internal-id</automation_id><instructions>Review the daily work log.</instructions></heartbeat>'), 'Review the daily work log.');
});
