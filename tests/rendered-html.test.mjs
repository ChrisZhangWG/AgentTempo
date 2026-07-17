import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { currentTaskFromUserText, recentLocalSessionDates } from "../scripts/codex-session-adapter.mjs";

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

test("server-renders the Workstream product shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>AgentTempo — Workstreams and Agent Status<\/title>/i);
  assert.match(html, /AgentTempo/);
  assert.match(html, /Current workstream/);
  assert.match(html, /Refreshing…/);
  assert.match(html, /Auto every 15s/);
  assert.match(html, /Alerts · [\s\S]*?Balanced/);
  assert.match(html, /Enable Chrome fallback/);
  assert.match(html, /Create workstream/);
  assert.match(html, /Session Queue/);
  assert.match(html, /No linked sessions/);
  assert.match(html, /Task timeline/);
  assert.match(html, /Add the first task/);
  assert.match(html, /Search sessions/);
  assert.match(html, />All</);
  assert.match(html, />Unlinked</);
  assert.match(html, />Refresh</);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/);
});

test("includes automatic local refresh and persistent thread grouping", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  const server = await readFile(new URL("../scripts/codex-session-server.mjs", import.meta.url), "utf8");
  const liveRunner = await readFile(new URL("../scripts/dev-live.mjs", import.meta.url), "utf8");
  const launcher = await readFile(new URL("../scripts/launcher/start-agenttempo.mjs", import.meta.url), "utf8");
  const packageJson = await readFile(new URL("../package.json", import.meta.url), "utf8");

  assert.match(page, /setInterval\([^;]+15_000/s);
  assert.match(page, /hwm\.workstreams\.v1/);
  assert.match(page, /hwm\.assignments\.v1/);
  assert.match(page, /hwm\.timeline-tasks\.v1/);
  assert.doesNotMatch(page, /hwm\.dismissed-attention\.v1/);
  assert.match(page, /hwm\.hidden-threads\.v1/);
  assert.match(page, /hwm\.hidden-workstreams\.v1/);
  assert.match(page, /hwm\.notification-mode\.v1/);
  assert.match(page, /hwm\.auto-route-known-threads\.v1/);
  assert.doesNotMatch(page, /\/Users\/chris/);
  assert.match(page, /codexNewProjectRoot/);
  assert.match(page, /function belongsToCodexNewProject\(/);
  assert.match(page, /newThreads\.filter\(\(thread\) => belongsToCodexNewProject\(thread, codexNewProjectRoot\)\)/);
  assert.match(page, /Automatically linked from Codex/);
  assert.match(page, /if \(!next\[thread\.id\]\) next\[thread\.id\] = targetId/);
  assert.match(page, /codex:\/\/threads\/new\?path=/);
  assert.match(page, /encodeURIComponent\(codexNewProjectRoot\)/);
  assert.match(page, /new-codex-session-button/);
  assert.match(page, /Create a new Codex session in New project/);
  assert.match(page, /function createWorkstream\(/);
  assert.match(page, /function assignThread\(/);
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
  assert.match(page, /function moveWorkstreamToFolder\(/);
  assert.match(page, /function restoreWorkstream\(/);
  assert.match(page, /Project Folder/);
  assert.doesNotMatch(page, /You decide when work is done/);
  assert.match(page, /visibleWorkstreams\.map/);
  assert.match(page, /className="workstream-card-menu"/);
  assert.match(page, /workstream-title-row/);
  assert.match(page, /project-unread-count/);
  assert.match(page, /session-unread-count/);
  assert.match(page, /unreadThreadIds\[thread\.id\] && !task\.completed/);
  assert.match(page, /queue-session-title/);
  assert.match(page, /function selectWorkstream\(workstreamId: string\) \{\s+setSelected\(workstreamId\);\s+\}/);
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
  assert.match(page, /priority=active/);
  assert.match(page, /older sessions follow in the background/);
  assert.match(page, /visibleQueueThreads/);
  assert.match(page, /\{ running: 0, waiting: 1, completed: 2, stale: 3 \}/);
  assert.match(page, /sessionScope/);
  assert.match(page, /useState<"all" \| "unlinked">\("all"\)/);
  assert.match(page, /session-scope/);
  assert.match(page, /All local sessions, including sessions already linked/);
  assert.match(page, /workstreams\.find\(\(workstream\) => workstream\.id === assignments\[thread\.id\]\)/);
  assert.doesNotMatch(page, /Choose work/);
  assert.doesNotMatch(page, /<select value=""/);
  assert.match(page, /The same session can appear under more than one task/);
  assert.match(page, /renderUnplacedProjectSessions\(true\)/);
  assert.match(page, /Tasks are optional/);
  assert.match(page, /Open .* in Codex/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /\.timeline-session-card > a \{ min-width: 104px; min-height: 44px;/);
  assert.match(await readFile(new URL("../app/globals.css", import.meta.url), "utf8"), /\.unplaced-session-card > a \{ min-width: 132px; min-height: 44px;/);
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
  assert.match(page, /silent: false/);
  assert.match(page, /AgentTempo native alert test/);
  assert.match(page, /30_000/);
  assert.match(page, /newlyUnreadThreadIds\.push\(thread\.id\)/);
  assert.doesNotMatch(page, /if \(!isCurrentWorkstream\)/);
  assert.match(page, /thread\.state === "completed" && workstreamId\) \{/);
  assert.match(server, /alertConfig\.mode === "immediate"/);
  assert.match(page, /thread\.state === "waiting"/);
  assert.match(page, /hasObservedThreadStates/);
  assert.match(page, /New result/);
  assert.match(page, /new EventSource\(`/);
  assert.match(page, /\/api\/page-presence\?tabId=/);
  assert.match(server, /127\.0\.0\.1/);
  assert.match(server, /allowedOrigins/);
  assert.match(server, /\/usr\/bin\/osascript/);
  assert.match(server, /\/usr\/bin\/afplay/);
  assert.match(server, /codex-notification\.wav/);
  assert.match(server, /banner \+ direct sound/);
  assert.match(server, /request\.method === "POST"/);
  assert.match(server, /pollForNativeAlerts/);
  assert.match(server, /refreshPrioritySessions/);
  assert.match(server, /background refresh failed/);
  assert.match(server, /AGENTTEMPO_NEW_PROJECT_ROOT/);
  assert.match(server, /config: \{ newProjectRoot \}/);
  assert.match(server, /baselineReady: alertBaselineReady/);
  assert.match(server, /session-completed/);
  assert.match(server, /15_000/);
  assert.match(server, /text\/event-stream/);
  assert.match(server, /pageConnections\.size === 0/);
  assert.match(server, /15_000/);
  assert.match(liveRunner, /dev-live\.pid/);
  assert.match(liveRunner, /spawn\(process\.execPath, \["--watch", "scripts\/codex-session-server\.mjs"\]/);
  assert.match(liveRunner, /child\.on\("exit"/);
  assert.match(launcher, /detached: true/);
  assert.match(launcher, /http:\/\/localhost:3000\//);
  assert.match(launcher, /AgentTempo\.log/);
  assert.match(launcher, /CODEX_EXECUTABLE: codexExecutable/);
  assert.match(launcher, /ChatGPT\.app\/Contents\/Resources\/codex/);
  assert.match(packageJson, /"launch": "node scripts\/launcher\/start-agenttempo\.mjs"/);
});

test("extracts a compact current task without calling AI", () => {
  assert.equal(currentTaskFromUserText("Please update the project dashboard\nwith the latest state"), "Please update the project dashboard with the latest state");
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

test("scans Codex rollout folders using the Mac local calendar date", () => {
  const originalTimeZone = process.env.TZ;
  try {
    process.env.TZ = "Asia/Hong_Kong";
    const dates = recentLocalSessionDates(new Date("2026-07-17T22:08:41.000Z"), 2);
    assert.deepEqual(dates, [
      { year: "2026", month: "07", day: "18" },
      { year: "2026", month: "07", day: "17" },
    ]);
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  }
});
