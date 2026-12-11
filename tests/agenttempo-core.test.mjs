import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrateLegacyLocalStorage } from "../scripts/agenttempo-core/migrate-local-storage.mjs";
import { CoreStore } from "../scripts/agenttempo-core/store.mjs";
import { focusThreadIds, focusView, linkedThreadIds } from "../scripts/agenttempo-core/views.mjs";
import { createCoreState } from "../scripts/agenttempo-core/schema.mjs";

async function storeFixture() {
  const rootDir = await mkdtemp(join(tmpdir(), "agenttempo-core-"));
  const store = new CoreStore({ rootDir, now: () => "2026-08-12T00:00:00.000Z" });
  return { rootDir, store };
}

test("restoring a removed session adds it to the project card atomically and is safe to retry", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const initial = await store.read();
  initial.workstreams.items = [
    { id: "course", title: "Course", subtitle: "Local" },
    { id: "other", title: "Other", subtitle: "Local" },
  ];
  initial.memberships.manual = { session: ["course", "other"] };
  initial.overview.selectedThreads = { course: ["session"], other: ["session"] };
  initial.overview.sessionOrderByWorkstream = { course: ["session"], other: ["session"] };
  initial.attention.unreadSince.session = 123;
  await store.replace(initial, { expectedRevision: 0, mutationId: "setup" });
  await store.setOverviewDismissal("course", "session", { dismissed: true, mutationId: "remove" });

  const restored = await store.setOverviewDismissal("course", "session", { dismissed: false, showOnBoard: true, mutationId: "restore" });
  assert.deepEqual(restored.memberships.manual.session, ["other", "course"]);
  assert.deepEqual(restored.overview.selectedThreads, { other: ["session"], course: ["session"] });
  assert.deepEqual(restored.overview.sessionOrderByWorkstream.course, ["session"]);
  assert.equal(restored.overview.dismissedThreads.course, undefined);
  assert.equal(restored.attention.unreadSince.session, 123);
  const retried = await store.setOverviewDismissal("course", "session", { dismissed: false, showOnBoard: true, mutationId: "retry" });
  assert.equal(retried.revision, restored.revision);
  const reopened = await new CoreStore({ rootDir }).read();
  assert.deepEqual(reopened.overview.selectedThreads, restored.overview.selectedThreads);
  await assert.rejects(store.setOverviewDismissal("missing", "session", { dismissed: false, showOnBoard: true, mutationId: "invalid" }), /unavailable/);
});

test("creates a normalised local Core document and persists atomically", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const state = await store.read();
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.revision, 0);
  assert.deepEqual(state.workstreams.items, []);
  const persisted = JSON.parse(await readFile(join(rootDir, "core-v1.json"), "utf8"));
  assert.equal(persisted.revision, 0);
});

test("serializes revisions and rejects stale writes", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const original = await store.read();
  original.workstreams.items = [{ id: "alpha", title: "Alpha", subtitle: "Local" }];
  const saved = await store.replace(original, { expectedRevision: 0, mutationId: "create-alpha" });
  assert.equal(saved.revision, 1);
  await assert.rejects(
    store.replace(original, { expectedRevision: 0, mutationId: "stale-write" }),
    (error) => error.code === "REVISION_CONFLICT" && error.current.revision === 1,
  );
  const reread = await store.read();
  assert.equal(reread.workstreams.items[0].title, "Alpha");
});

test("does not advance the revision or create a backup for an unchanged write", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const original = await store.read();
  const unchanged = await store.replace(structuredClone(original), { expectedRevision: 0, mutationId: "no-op" });
  assert.equal(unchanged.revision, 0);
  await assert.rejects(readdir(join(rootDir, "backups")), { code: "ENOENT" });
});

test("persists an Overview dismissal atomically and removes its explicit selection", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const original = await store.read();
  original.workstreams.items = [{ id: "alpha", title: "Alpha", subtitle: "Local" }];
  original.overview.selectedThreads = { alpha: ["thread-1"] };
  const saved = await store.replace(original, { expectedRevision: 0, mutationId: "setup-dismissal" });
  const dismissed = await store.setOverviewDismissal("alpha", "thread-1", { dismissed: true, mutationId: "dismiss-thread" });
  assert.equal(dismissed.revision, saved.revision + 1);
  assert.deepEqual(dismissed.overview.dismissedThreads, { alpha: ["thread-1"] });
  assert.deepEqual(dismissed.overview.selectedThreads, {});
  const reopened = new CoreStore({ rootDir });
  assert.deepEqual((await reopened.read()).overview.dismissedThreads, { alpha: ["thread-1"] });
});

test("persists Session read state atomically and prevents a completed turn replay", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const unread = await store.setThreadUnread("thread-1", {
    unread: true,
    unreadSince: 1_725_000_000_000,
    mutationId: "mark-unread",
  });
  assert.equal(unread.attention.unreadSince["thread-1"], 1_725_000_000_000);
  const read = await store.setThreadUnread("thread-1", {
    unread: false,
    completedAt: 1_725_000_000_500,
    mutationId: "mark-read",
  });
  assert.equal(read.attention.unreadSince["thread-1"], undefined);
  assert.equal(read.attention.completionCursors["thread-1"], 1_725_000_000_500);
  const reopened = new CoreStore({ rootDir });
  assert.equal((await reopened.read()).attention.unreadSince["thread-1"], undefined);
  assert.equal((await reopened.read()).attention.completionCursors["thread-1"], 1_725_000_000_500);
});

test("saved removals survive an older client's snapshot and only explicit re-add clears them", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const original = await store.read();
  original.workstreams.items = [
    { id: "teaching", title: "Teaching", subtitle: "Local" },
    { id: "research", title: "Research", subtitle: "Local" },
  ];
  original.overview.selectedThreads = { teaching: ["session"], research: ["session"] };
  original.overview.sessionOrderByWorkstream = { teaching: ["session"], research: ["session"] };
  original.memberships.primaryAssignments = { session: "teaching" };
  original.memberships.manual = { session: ["teaching", "research"] };
  original.timeline.tasks = [
    { id: "teach-task", workstreamId: "teaching", title: "Teach", completed: false, sessionIds: ["session"] },
    { id: "research-task", workstreamId: "research", title: "Research", completed: false, sessionIds: ["session"] },
  ];
  await store.replace(original, { expectedRevision: 0, mutationId: "setup" });
  const dismissed = await store.setOverviewDismissal("teaching", "session", { dismissed: true, mutationId: "remove" });
  const replayed = await store.replace({ ...original, revision: dismissed.revision }, {
    expectedRevision: dismissed.revision, mutationId: "old-page-auto-promotes",
  });
  assert.deepEqual(replayed.overview.dismissedThreads, { teaching: ["session"] });
  assert.deepEqual(replayed.overview.selectedThreads, { research: ["session"] });
  assert.deepEqual(replayed.memberships.primaryAssignments, {});
  assert.deepEqual(replayed.memberships.manual, { session: ["research"] });
  assert.deepEqual(replayed.timeline.tasks.map((task) => task.sessionIds), [[], ["session"]]);
  assert.deepEqual(replayed.overview.sessionOrderByWorkstream, { research: ["session"] });
  const cleared = await store.setOverviewDismissal("teaching", "session", { dismissed: false, mutationId: "explicit-re-add" });
  cleared.overview.selectedThreads.teaching = ["session"];
  cleared.memberships.manual.session = ["teaching", "research"];
  const readded = await store.replace(cleared, { expectedRevision: cleared.revision, mutationId: "save-re-add" });
  assert.deepEqual(readded.overview.dismissedThreads, {});
  assert.deepEqual(readded.overview.selectedThreads.teaching, ["session"]);
});

test("imports legacy browser state once and preserves a source backup", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const legacy = {
    "hwm.workstreams.v1": JSON.stringify([{ id: "alpha", title: "Alpha", subtitle: "Work" }]),
    "hwm.assignments.v1": JSON.stringify({ thread1: "alpha" }),
    "hwm.unread-thread-ids.v1": JSON.stringify(["thread1"]),
    "hwm.notification-mode.v1": "immediate",
    "hwm.notification-volume.v1": "0.4",
  };
  const imported = migrateLegacyLocalStorage(legacy, { now: "2026-08-12T00:00:00.000Z" });
  const result = await store.migrate(imported, { sourceHash: imported.migration.sourceHash });
  assert.equal(result.imported, true);
  assert.equal(result.state.workstreams.items[0].title, "Alpha");
  assert.equal(result.state.memberships.primaryAssignments.thread1, "alpha");
  assert.equal(result.state.notifications.volume, 0.4);
  assert.equal(result.state.attention.unreadSince.thread1, Date.parse("2026-08-12T00:00:00.000Z"));
  await store.archiveMigrationSource(imported.migration.sourceHash, JSON.stringify(legacy));
  const source = await readFile(join(rootDir, "migration-sources", `local-storage-v1.${imported.migration.sourceHash}.json`), "utf8");
  assert.deepEqual(JSON.parse(source), legacy);
  const retry = await store.migrate(imported, { sourceHash: imported.migration.sourceHash });
  assert.equal(retry.imported, false);
  assert.equal(retry.reason, "already-migrated");
});

test("migrates the exact legacy page records without losing hidden, selected, dismissed or On Deck state", () => {
  const imported = migrateLegacyLocalStorage({
    "hwm.workstreams.v1": JSON.stringify([{ id: "alpha", title: "Alpha", subtitle: "Work" }]),
    "hwm.hidden-threads.v1": JSON.stringify({ threadHidden: true, threadVisible: false }),
    "hwm.overview-selected-threads.v1": JSON.stringify({ "alpha:threadSelected": true }),
    "hwm.overview-dismissed-threads.v1": JSON.stringify({ "alpha:threadDismissed": true }),
    "hwm.overview-project-lanes.v1": JSON.stringify({ alpha: "onDeck" }),
    "hwm.overview-session-order.v1": JSON.stringify({ alpha: ["threadSelected", "threadDismissed"] }),
  }, { now: "2026-08-12T00:00:00.000Z" });
  assert.deepEqual(imported.attention.hiddenThreads, { threadHidden: true });
  assert.deepEqual(imported.overview.selectedThreads, { alpha: ["threadSelected"] });
  assert.deepEqual(imported.overview.dismissedThreads, { alpha: ["threadDismissed"] });
  assert.deepEqual(imported.overview.projectLanes, { alpha: "on-deck" });
});

test("recovers a valid backup and refuses a malformed document when no backup exists", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const original = await store.read();
  original.workstreams.items = [{ id: "saved", title: "Saved", subtitle: "Work" }];
  const saved = await store.replace(original, { expectedRevision: 0, mutationId: "make-backup" });
  const replacement = { ...saved, notifications: { ...saved.notifications, volume: 0.5 } };
  await store.replace(replacement, { expectedRevision: 1, mutationId: "create-backup" });
  await writeFile(join(rootDir, "core-v1.json"), "{not-json", "utf8");
  const recoveredStore = new CoreStore({ rootDir });
  const recovered = await recoveredStore.read();
  assert.equal(recovered.workstreams.items[0].id, "saved");
  assert.equal(recoveredStore.degraded.mode, "recovered-from-backup");

  const brokenRoot = await mkdtemp(join(tmpdir(), "agenttempo-broken-"));
  t.after(() => rm(brokenRoot, { recursive: true, force: true }));
  await writeFile(join(brokenRoot, "core-v1.json"), JSON.stringify({ schemaVersion: 1 }), "utf8");
  await assert.rejects(new CoreStore({ rootDir: brokenRoot }).read(), (error) => error.code === "CORE_CORRUPT");
});

test("builds a stable live Focus projection that excludes On Deck and preserves deep links", () => {
  const state = createCoreState();
  state.workstreams.items = [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }, { id: "hidden", title: "Hidden" }];
  state.workstreams.hiddenIds = ["hidden"];
  state.timeline.tasks = [{ id: "t", workstreamId: "a", title: "T", completed: false, sessionIds: ["two", "three"] }];
  state.overview.projectOrderIds = ["a", "b"];
  state.overview.projectLanes = { b: "on-deck", c: "on-deck" };
  state.overview.sessionOrderByWorkstream = { a: ["one", "two"] };
  const snapshot = { threads: [
    { id: "one", name: "First", state: "completed" },
    { id: "two", name: "Second", state: "running" },
    { id: "three", name: "Third", state: "waiting" },
  ] };
  state.attention.unreadSince = { one: 1 };
  state.memberships.primaryAssignments = { one: "a", hiddenThread: "hidden" };
  state.overview.selectedThreads = { a: ["one"] };
  assert.deepEqual(focusView(state, snapshot), [{
    id: "a",
    name: "A",
    shortName: "A",
    sessions: [
      { id: "one", title: "First", state: "unread", threadID: "one" },
      { id: "two", title: "Second", state: "running", threadID: "two" },
      { id: "three", title: "Third", state: "unread", threadID: "three" },
    ],
  }]);
  assert.deepEqual(focusThreadIds(state), ["one", "two", "three"]);
});

test("collects durable linked Sessions from every membership source", () => {
  const state = createCoreState();
  state.memberships.primaryAssignments = { primary: "a", shared: "a" };
  state.memberships.manual = { manual: ["b"], shared: ["b"] };
  state.timeline.tasks = [{ id: "task", workstreamId: "c", title: "Task", completed: false, sessionIds: ["timeline", "shared"] }];
  assert.deepEqual(linkedThreadIds(state), ["primary", "shared", "manual", "timeline"]);
});

test("concurrent cold reads and a mutation share one initialization", async (t) => {
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, {recursive:true, force:true}));
  const results = await Promise.all([
    ...Array.from({length:30}, () => store.read()),
    store.setThreadUnread("cold-start", {unread:true, unreadSince:123, mutationId:"cold-read-write"}),
  ]);
  assert.equal(results.at(-1).attention.unreadSince["cold-start"],123);
  assert.equal((await new CoreStore({rootDir}).read()).attention.unreadSince["cold-start"],123);
  assert.equal((await readdir(rootDir)).filter(name => name.endsWith('.tmp')).length,0);
});

test("hourly and daily checkpoints survive rapid edits and recover when recent backups fail", async (t) => {
  const {rootDir} = await storeFixture();
  t.after(() => rm(rootDir, {recursive:true, force:true}));
  let now = "2026-10-29T10:00:00.000Z";
  const store = new CoreStore({rootDir, backupLimit:2, now:() => now});
  let state = await store.read();
  for (let index=0; index<8; index++) {
    state.notifications.volume = (index+1)/10;
    state = await store.replace(state, {expectedRevision:state.revision, mutationId:`checkpoint-${index}`});
  }
  const firstCheckpoint = await readFile(join(rootDir,'checkpoints','hourly-2026-10-29T10.json'),'utf8');
  assert.equal(JSON.parse(firstCheckpoint).revision,0);
  assert.equal((await readdir(join(rootDir,'backups'))).length,2);
  now = "2026-10-29T11:00:00.000Z";
  state.notifications.mode = "quiet";
  await store.replace(state, {expectedRevision:state.revision, mutationId:'next-hour'});
  assert.equal(JSON.parse(await readFile(join(rootDir,'checkpoints','hourly-2026-10-29T11.json'),'utf8')).revision,8);
  for (const name of await readdir(join(rootDir,'backups'))) await writeFile(join(rootDir,'backups',name),'broken');
  await writeFile(join(rootDir,'core-v1.json'),'broken-active');
  const reopened = new CoreStore({rootDir});
  assert.equal((await reopened.read()).revision,8);
  assert.match(reopened.degraded.backup,/hourly-2026-10-29T11/);
  const evidence = (await readdir(rootDir)).find(name => name.startsWith('unreadable-core-v1.'));
  assert.equal(await readFile(join(rootDir,evidence),'utf8'),'broken-active');
});

test("folder priority survives normalization, disk reopen and page hydration", async (t) => {
  const { coreToPageSlices, pageSlicesToCore } = await import("../app/lib/legacy-local-state.ts");
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const original = await store.read();
  original.overview.shelfPinnedWorkstreamIds = ["priority-b", "priority-a", "priority-b", " "];
  const saved = await store.replace(original, { expectedRevision: 0, mutationId: "pin-folders" });
  assert.deepEqual(saved.overview.shelfPinnedWorkstreamIds, ["priority-b", "priority-a"]);
  const reopened = await new CoreStore({ rootDir }).read();
  assert.deepEqual(reopened.overview.shelfPinnedWorkstreamIds, ["priority-b", "priority-a"]);
  const slices = coreToPageSlices(reopened);
  assert.deepEqual(slices.overviewShelfPinnedWorkstreamIds, ["priority-b", "priority-a"]);
  assert.deepEqual(pageSlicesToCore(slices).overview, reopened.overview);
});

test("cabinet placement survives a save, disk reopen and hydration without changing project data", async (t) => {
  const { coreToPageSlices, pageSlicesToCore } = await import("../app/lib/legacy-local-state.ts");
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const original = await store.read();
  original.workstreams.items = [{id:"stored",title:"Occasional project",subtitle:""}];
  original.overview.projectLanes = { stored: "on-deck" };
  original.overview.projectOrderIds = ["stored"];
  original.overview.shelfPinnedWorkstreamIds = ["stored"];
  original.overview.sessionOrderByWorkstream = {stored:["session-b","session-a"]};
  original.memberships.manual = {"session-a":["stored"],"session-b":["stored"]};
  const before = structuredClone(original);
  original.overview.cabinetWorkstreamIds = ["stored","stored"," "];
  const saved = await store.replace(original, {expectedRevision:0,mutationId:"cabinet-placement"});
  assert.deepEqual(saved.overview.cabinetWorkstreamIds,["stored"]);
  const reopened = await new CoreStore({rootDir}).read();
  const slices = coreToPageSlices(reopened);
  assert.deepEqual(slices.overviewCabinetWorkstreamIds,["stored"]);
  assert.deepEqual(pageSlicesToCore(slices).overview,reopened.overview);
  assert.deepEqual(reopened.memberships,before.memberships);
  assert.deepEqual(reopened.overview.projectOrderIds,before.overview.projectOrderIds);
  assert.deepEqual(reopened.overview.shelfPinnedWorkstreamIds,before.overview.shelfPinnedWorkstreamIds);
  assert.deepEqual(reopened.overview.sessionOrderByWorkstream,before.overview.sessionOrderByWorkstream);
  slices.overviewCabinetWorkstreamIds = [];
  const removed = pageSlicesToCore(slices);
  assert.deepEqual(removed.overview.cabinetWorkstreamIds,[]);
  assert.deepEqual(removed.memberships,reopened.memberships);
  const oldPage = structuredClone(reopened);
  delete oldPage.overview.cabinetWorkstreamIds;
  oldPage.notifications.mode = "quiet";
  const oldSaved = await store.replace(oldPage,{expectedRevision:reopened.revision,mutationId:"older-page-save"});
  assert.deepEqual(oldSaved.overview.cabinetWorkstreamIds,["stored"]);
  const returned = await store.replace({...oldSaved,...removed},{expectedRevision:oldSaved.revision,mutationId:"explicit-return"});
  assert.equal(returned.overview.cabinetWorkstreamIds,undefined);
  assert.equal((await new CoreStore({rootDir}).read()).overview.cabinetWorkstreamIds,undefined);
});

test("session pins survive reopening Core and merge independently without changing the manual order", async (t) => {
  const { coreToPageSlices, pageSlicesToCore } = await import("../app/lib/legacy-local-state.ts");
  const { rebaseCoreSnapshot } = await import("../app/lib/agenttempo-core-client.ts");
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const original = await store.read();
  original.workstreams.items = [{ id: "course", title: "Course", subtitle: "" }];
  original.overview.sessionOrderByWorkstream = { course: ["a", "b"] };
  original.memberships.primaryAssignments = { a: "course", b: "course" };
  const base = await store.replace(original, { expectedRevision: 0, mutationId: "workspace" });
  const first = structuredClone(base);
  first.overview.pinnedSessionKeys = { "course:a": true };
  const second = structuredClone(base);
  second.overview.pinnedSessionKeys = { "course:b": true };
  const savedFirst = await store.replace(first, { expectedRevision: base.revision, mutationId: "pin-a" });
  const merged = rebaseCoreSnapshot(base, second, savedFirst);
  const saved = await store.replace(merged, { expectedRevision: savedFirst.revision, mutationId: "pin-b" });
  const reopened = await new CoreStore({ rootDir }).read();
  assert.deepEqual(reopened.overview.pinnedSessionKeys, { "course:a": true, "course:b": true });
  assert.deepEqual(pageSlicesToCore(coreToPageSlices(reopened)).overview, reopened.overview);
  assert.deepEqual(reopened.overview.sessionOrderByWorkstream, base.overview.sessionOrderByWorkstream);

  const oldPage = structuredClone(saved);
  delete oldPage.overview.pinnedSessionKeys;
  oldPage.notifications.mode = "quiet";
  const fromOldPage = await store.replace(oldPage, { expectedRevision: saved.revision, mutationId: "old-page" });
  assert.deepEqual(fromOldPage.overview.pinnedSessionKeys, reopened.overview.pinnedSessionKeys);

  const unpin = structuredClone(fromOldPage);
  unpin.overview.pinnedSessionKeys = {};
  const cleared = await store.replace(unpin, { expectedRevision: fromOldPage.revision, mutationId: "unpin" });
  assert.equal(cleared.overview.pinnedSessionKeys, undefined);
  assert.deepEqual(cleared.overview.sessionOrderByWorkstream, base.overview.sessionOrderByWorkstream);
});

test("archiving survives reload without changing links, order, pins, or read state", async (t) => {
  const { coreToPageSlices, pageSlicesToCore } = await import("../app/lib/legacy-local-state.ts");
  const { retainedThreadIdsForRefresh } = await import("../scripts/agenttempo-core/session-retention.mjs");
  const { rootDir, store } = await storeFixture();
  t.after(() => rm(rootDir, { recursive: true, force: true }));

  const original = await store.read();
  original.workstreams.items = [{ id: "project", title: "Project", subtitle: "" }];
  original.memberships.primaryAssignments = { session: "project" };
  original.overview.selectedThreads = { project: ["session"] };
  original.overview.sessionOrderByWorkstream = { project: ["session"] };
  original.overview.pinnedSessionKeys = { "project:session": true };
  original.attention.unreadSince = { session: 100 };
  const before = await store.replace(original, { expectedRevision: 0, mutationId: "baseline" });
  const snapshot = { threads: [{ id: "session", name: "Notes", state: "running" }] };

  const archive = structuredClone(before);
  archive.attention.archivedThreads = { session: true, unlinked: true };
  await store.replace(archive, { expectedRevision: before.revision, mutationId: "archive" });
  const reopened = await new CoreStore({ rootDir }).read();
  assert.deepEqual(reopened.memberships, before.memberships);
  assert.deepEqual(reopened.overview, before.overview);
  assert.deepEqual(reopened.attention.unreadSince, before.attention.unreadSince);
  assert.deepEqual(pageSlicesToCore(coreToPageSlices(reopened)).attention, reopened.attention);
  assert.deepEqual(focusView(reopened, snapshot), []);
  assert.deepEqual(await retainedThreadIdsForRefresh(store), ["session", "unlinked"]);

  const olderPage = structuredClone(reopened);
  delete olderPage.attention.archivedThreads;
  const preserved = await store.replace(olderPage, { expectedRevision: reopened.revision, mutationId: "older-page" });
  assert.deepEqual(preserved.attention.archivedThreads, reopened.attention.archivedThreads);

  const restore = structuredClone(preserved);
  restore.attention.archivedThreads = {};
  const restored = await store.replace(restore, { expectedRevision: preserved.revision, mutationId: "restore" });
  assert.equal(restored.attention.archivedThreads, undefined);
  assert.deepEqual(focusView(restored, snapshot), focusView(before, snapshot));
});
