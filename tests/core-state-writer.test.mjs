import assert from "node:assert/strict";
import test from "node:test";
import { AgentTempoCoreClient, CoreConflictError, CoreStateWriter } from "../app/lib/agenttempo-core-client.ts";
import { rebaseCoreSnapshot, hasSameCoreContent } from "../app/lib/agenttempo-core-client.ts";

test("concurrent cabinet actions preserve other windows' additions and local returns", () => {
  const initial = state();
  const local = structuredClone(initial), remote = state(1);
  local.overview.cabinetWorkstreamIds = ["local"];
  remote.overview.cabinetWorkstreamIds = ["remote"];
  remote.attention.unreadSince = {session:42};
  const first = rebaseCoreSnapshot(initial,local,remote);
  assert.deepEqual(first.overview.cabinetWorkstreamIds,["local","remote"]);
  assert.deepEqual(first.attention.unreadSince,{session:42});
  const returning = structuredClone(first);
  returning.overview.cabinetWorkstreamIds = [];
  const newer = structuredClone(first);
  newer.overview.cabinetWorkstreamIds.push("another-window");
  assert.deepEqual(rebaseCoreSnapshot(first,returning,newer).overview.cabinetWorkstreamIds,["another-window"]);
  assert.deepEqual(rebaseCoreSnapshot(first,returning,first).overview.cabinetWorkstreamIds,[]);
});

function state(revision = 0) {
  return {
    schemaVersion: 1,
    revision,
    createdAt: "2026-08-12T00:00:00.000Z",
    updatedAt: "2026-08-12T00:00:00.000Z",
    migration: null,
    workstreams: { items: [{ id: "a", title: "A", subtitle: "Work" }], hiddenIds: [], projectRoots: {} },
    timeline: { tasks: [] },
    memberships: { primaryAssignments: {}, manual: {} },
    attention: { unreadSince: {}, completionCursors: {}, hiddenThreads: {}, autoRouteKnownThreadIds: [] },
    overview: { pinnedWorkstreamIds: [], selectedThreads: {}, dismissedThreads: {}, projectOrderIds: [], hiddenWorkstreamIds: [], projectLanes: {}, sessionOrderByWorkstream: {}, projectRailHidden: false, sessionRailHidden: false },
    notifications: { mode: "balanced", volume: 1 },
    pendingSessionIntent: null,
  };
}

test("CoreStateWriter coalesces rapid same-tab snapshots with fresh revisions", async () => {
  const writes = [];
  const client = new AgentTempoCoreClient();
  client.replace = async (next) => {
    writes.push(next);
    return { ...next, revision: next.revision + 1, updatedAt: `saved-${next.revision + 1}` };
  };
  const writer = new CoreStateWriter(client, () => {}, () => {}, () => {});
  const first = state();
  const second = { ...state(), notifications: { mode: "immediate", volume: 0.4 } };
  writer.queue(first);
  writer.queue(second);
  await writer.whenIdle();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes.map((entry) => entry.revision), [0, 1]);
  assert.equal(writes[1].notifications.mode, "immediate");
  assert.equal(writes[1].notifications.volume, 0.4);
});

test("CoreStateWriter reapplies local intent on a stale-tab conflict without dropping server changes", async () => {
  let attempts = 0;
  const client = new AgentTempoCoreClient();
  client.replace = async (next) => {
    attempts += 1;
    if (attempts === 1) {
      const remote = state(7);
      remote.workstreams.items.push({ id: "remote", title: "Remote", subtitle: "Work" });
      remote.notifications = { mode: "quiet", volume: 1 };
      throw new CoreConflictError(remote);
    }
    return { ...next, revision: 8 };
  };
  const requested = state();
  requested.notifications = { mode: "immediate", volume: 0.2 };
  const conflicts = [];
  const writer = new CoreStateWriter(client, () => {}, (server) => conflicts.push(server.revision), () => {});
  writer.queue(requested);
  await writer.whenIdle();
  assert.equal(attempts, 2);
  assert.deepEqual(conflicts, [7]);
});

test("CoreStateWriter does not rewrite an unchanged hydrated document", async () => {
  let writes = 0;
  const client = new AgentTempoCoreClient();
  client.replace = async (next) => {
    writes += 1;
    return next;
  };
  const initial = state(12);
  const writer = new CoreStateWriter(client, () => {}, () => {}, () => {}, initial);
  writer.queue(structuredClone(initial));
  await writer.whenIdle();
  assert.equal(writes, 0);
});

test("a conflicted removal deletes map entries while preserving unrelated server changes", async () => {
  const initial = state(12);
  initial.overview.selectedThreads = { a: ["removed"], b: ["retained"] };
  initial.memberships.primaryAssignments = { removed: "a", retained: "b" };
  initial.memberships.manual = { removed: ["a"], retained: ["b"] };
  const desired = structuredClone(initial);
  delete desired.overview.selectedThreads.a;
  delete desired.memberships.primaryAssignments.removed;
  delete desired.memberships.manual.removed;
  desired.overview.dismissedThreads = { a: ["removed"] };
  const server = structuredClone(initial);
  server.revision = 13;
  server.overview.selectedThreads.remote = ["other"];
  server.memberships.manual.other = ["remote"];
  server.attention.unreadSince.other = 1234;
  let attempts = 0;
  let saved;
  const client = new AgentTempoCoreClient();
  client.replace = async (next) => {
    if (++attempts === 1) throw new CoreConflictError(server);
    saved = structuredClone(next);
    return { ...next, revision: 14 };
  };
  const writer = new CoreStateWriter(client, () => {}, () => {}, () => {}, initial);
  writer.queue(desired);
  await writer.whenIdle();
  assert.equal(attempts, 2);
  assert.deepEqual(saved.overview.selectedThreads, { b: ["retained"], remote: ["other"] });
  assert.deepEqual(saved.memberships.primaryAssignments, { retained: "b" });
  assert.deepEqual(saved.memberships.manual, { retained: ["b"], other: ["remote"] });
  assert.deepEqual(saved.overview.dismissedThreads, { a: ["removed"] });
  assert.equal(saved.attention.unreadSince.other, 1234);
});

test("failed saves back off and a manual retry retains the latest edits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = new AgentTempoCoreClient();
  const initial = state(4);
  let available = false;
  const writes = [];
  const statuses = [];
  client.replace = async (next) => {
    writes.push(structuredClone(next));
    if (!available) throw new Error("offline");
    return { ...next, revision: 5 };
  };
  const writer = new CoreStateWriter(client, () => {}, () => {}, () => {}, initial, status => statuses.push(status));
  t.after(() => writer.dispose());
  const desired = structuredClone(initial);
  desired.overview.projectRailHidden = true;
  writer.queue(desired);
  await writer.whenIdle();
  assert.equal(writes.length, 1);
  assert.equal(statuses.at(-1), "error");
  assert.equal(writer.hasUnsavedChanges, true);
  desired.overview.sessionRailHidden = true;
  writer.queue(desired);
  await writer.whenIdle();
  assert.equal(writes.length, 1, "an edit during backoff must not cause a retry storm");
  t.mock.timers.tick(1000);
  await writer.whenIdle();
  assert.equal(writes.length, 2);
  t.mock.timers.tick(1999);
  assert.equal(writes.length, 2, "second retry waits two seconds");
  available = true;
  writer.retry();
  await writer.whenIdle();
  assert.equal(writes.length, 3);
  assert.equal(writes[2].overview.projectRailHidden, true);
  assert.equal(writes[2].overview.sessionRailHidden, true);
  assert.equal(writer.hasUnsavedChanges, false);
  assert.equal(statuses.at(-1), "saved");
});

test("later edits cannot revert unrelated changes merged from a second window", async () => {
  const initial = state(1);
  let server = structuredClone(initial);
  server.revision = 2;
  server.notifications.mode = "quiet";
  server.workstreams.items.push({id: "remote", title: "Remote", subtitle: ""});
  const client = new AgentTempoCoreClient();
  client.replace = async (next) => {
    if (next.revision !== server.revision) throw new CoreConflictError(server);
    server = { ...structuredClone(next), revision: server.revision + 1 };
    return server;
  };
  const writer = new CoreStateWriter(client, () => {}, () => {}, () => {}, initial);
  const local = structuredClone(initial);
  local.overview.projectRailHidden = true;
  writer.queue(local);
  await writer.whenIdle();
  local.overview.sessionRailHidden = true;
  writer.queue(local);
  await writer.whenIdle();
  assert.equal(server.notifications.mode, "quiet");
  assert.equal(server.workstreams.items.at(-1).id, "remote");
  assert.equal(server.overview.projectRailHidden, true);
  assert.equal(server.overview.sessionRailHidden, true);
});

test("creating a session wakes a background save backoff immediately and preserves pending edits", async (t) => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const initial=state(1);
  let server=structuredClone(initial);
  let available=false;
  let attempts=0;
  const operations=[];
  const client=new AgentTempoCoreClient();
  client.replace=async next=>{
    attempts++;
    operations.push("snapshot");
    if(!available)throw new Error("temporarily unavailable");
    assert.equal(next.revision,server.revision);
    server={...structuredClone(next),revision:server.revision+1};
    return structuredClone(server);
  };
  const writer=new CoreStateWriter(client,()=>{},()=>{},()=>{},initial);
  t.after(()=>writer.dispose());
  const local=structuredClone(initial);
  local.overview.projectRailHidden=true;
  writer.queue(local);
  await writer.whenIdle();
  assert.equal(attempts,1);
  available=true;
  const created=writer.mutate(async()=>{
    operations.push("create");
    server.memberships.primaryAssignments.session="a";
    server.revision++;
    return structuredClone(server);
  });
  // No fake clock advance: the create request starts in this same tick.
  assert.deepEqual(operations,["snapshot","create"]);
  await created;
  await writer.whenIdle();
  assert.equal(server.memberships.primaryAssignments.session,"a");
  assert.equal(server.overview.projectRailHidden,true);
  assert.equal(writer.hasUnsavedChanges,false);
  t.mock.timers.tick(30_000);
  assert.equal(attempts,2,"the old background timer must have been cancelled");
});

test("concurrent list edits preserve remote insertions, edits and deletions", async () => {
  const { rebaseCoreSnapshot } = await import("../app/lib/agenttempo-core-client.ts");
  const initial = state(1);
  initial.workstreams.items.push({id:"b", title:"B", subtitle:""});
  initial.overview.projectOrderIds = ["a", "b"];
  const local = structuredClone(initial);
  local.workstreams.items[0].subtitle = "local change";
  local.workstreams.items.push({id:"c", title:"C", subtitle:""});
  local.overview.projectOrderIds = ["b", "a", "c"];
  const remote = structuredClone(initial);
  remote.workstreams.items = [{id:"a",title:"Renamed remotely",subtitle:"Work"},{id:"d",title:"D",subtitle:""}];
  remote.overview.projectOrderIds = ["a", "d"];
  const merged = rebaseCoreSnapshot(initial, local, remote);
  assert.deepEqual(merged.workstreams.items.map(item => item.id), ["a", "c", "d"]);
  assert.deepEqual(merged.workstreams.items[0], {id:"a",title:"Renamed remotely",subtitle:"local change"});
  assert.deepEqual(merged.overview.projectOrderIds, ["a", "c", "d"]);
});

test("disposal cancels retry timers", async (t) => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const client = new AgentTempoCoreClient();
  let writes = 0;
  client.replace = async () => { writes++; throw new Error("offline"); };
  const writer = new CoreStateWriter(client, () => {}, () => {}, () => {});
  writer.queue(state());
  await writer.whenIdle();
  writer.dispose();
  t.mock.timers.tick(60_000);
  assert.equal(writes, 1);
});

test("a session removal and a pending snapshot share revisions without a self-conflict", async () => {
  const initial = state(1);
  initial.overview.selectedThreads.a = ["removed", "kept"];
  initial.memberships.manual.removed = ["a"];
  let server = structuredClone(initial);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let writes = 0;
  let conflicts = 0;
  const client = new AgentTempoCoreClient();
  client.replace = async next => {
    writes++;
    if (next.revision !== server.revision) throw new CoreConflictError(server);
    server = { ...structuredClone(next), revision: server.revision + 1 };
    return server;
  };
  const writer = new CoreStateWriter(client, () => {}, () => { conflicts++; }, () => {}, initial);
  const removal = writer.mutate(async () => {
    await gate;
    server = structuredClone(server);
    server.revision++;
    server.overview.selectedThreads.a = ["kept"];
    server.overview.dismissedThreads.a = ["removed"];
    delete server.memberships.manual.removed;
    return structuredClone(server);
  });
  const local = structuredClone(initial);
  local.overview.selectedThreads.a = ["kept"];
  local.overview.dismissedThreads.a = ["removed"];
  delete local.memberships.manual.removed;
  local.overview.projectRailHidden = true;
  writer.queue(local);
  assert.equal(writes, 0, "snapshot must wait for the compact removal");
  assert.equal(writer.hasUnsavedChanges, true);
  release();
  await removal;
  await writer.whenIdle();
  assert.equal(writes, 1);
  assert.equal(conflicts, 0);
  assert.deepEqual(server.overview.selectedThreads.a, ["kept"]);
  assert.deepEqual(server.overview.dismissedThreads.a, ["removed"]);
  assert.equal(server.memberships.manual.removed, undefined);
  assert.equal(server.overview.projectRailHidden, true);
  assert.equal(writer.hasUnsavedChanges, false);
});

test("read-state mutations wait for in-flight saves and preserve later edits", async () => {
  let server = state(1);
  const initial = structuredClone(server);
  const operations = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const client = new AgentTempoCoreClient();
  client.replace = async next => {
    operations.push("snapshot");
    if (operations.length === 1) await gate;
    if (next.revision !== server.revision) throw new CoreConflictError(server);
    server = { ...structuredClone(next), revision: server.revision + 1 };
    return structuredClone(server);
  };
  const conflicts = [];
  const writer = new CoreStateWriter(client, () => {}, (...args) => conflicts.push(args), () => {}, initial);
  const local = structuredClone(initial);
  local.overview.projectRailHidden = true;
  writer.queue(local);
  const read = writer.mutate(async () => {
    operations.push("read");
    server = structuredClone(server);
    server.revision++;
    server.attention.completionCursors.thread = 123;
    return structuredClone(server);
  });
  local.overview.sessionRailHidden = true;
  writer.queue(local);
  assert.deepEqual(operations, ["snapshot"]);
  release();
  await read;
  await writer.whenIdle();
  assert.deepEqual(operations, ["snapshot", "read", "snapshot"]);
  assert.equal(server.attention.completionCursors.thread, 123);
  assert.equal(server.overview.projectRailHidden, true);
  assert.equal(server.overview.sessionRailHidden, true);
  assert.equal(conflicts.length, 0);
});

test("a failed compact mutation still lets the full snapshot save local intent", async () => {
  const initial = state(1);
  const client = new AgentTempoCoreClient();
  let saved;
  client.replace = async next => {
    saved = structuredClone(next);
    return { ...next, revision: 2 };
  };
  const writer = new CoreStateWriter(client, () => {}, () => {}, () => {}, initial);
  const mutation = writer.mutate(async () => { throw new Error("compact route unavailable"); });
  const local = structuredClone(initial);
  local.overview.dismissedThreads.a = ["removed"];
  writer.queue(local);
  await assert.rejects(mutation, /compact route unavailable/);
  await writer.whenIdle();
  assert.deepEqual(saved.overview.dismissedThreads.a, ["removed"]);
  assert.equal(writer.hasUnsavedChanges, false);
});

test("a revision-only conflict retries without asking the user to reload", async () => {
  const initial = state(1);
  const client = new AgentTempoCoreClient();
  let attempts = 0;
  let conflicts = 0;
  client.replace = async next => {
    if (++attempts === 1) throw new CoreConflictError({ ...structuredClone(initial), revision: 2 });
    return { ...next, revision: 3 };
  };
  const writer = new CoreStateWriter(client, () => {}, () => { conflicts++; }, () => {}, initial);
  const local = structuredClone(initial);
  local.overview.dismissedThreads.a = ["removed"];
  writer.queue(local);
  await writer.whenIdle();
  assert.equal(attempts, 2);
  assert.equal(conflicts, 0);
  assert.equal(writer.hasUnsavedChanges, false);
});

test("a menu lane update is rendered without an echo write or replacing a pending edit", async () => {
  const writes = [];
  const client = new AgentTempoCoreClient();
  client.replace = async (next) => {
    writes.push(next);
    return { ...next, revision: next.revision + 1 };
  };
  const writer = new CoreStateWriter(client, () => {}, () => {}, () => {}, state());
  const stored = state(1);
  stored.overview.projectLanes.a = "on-deck";
  assert.equal(writer.acceptRemote(stored), true);
  writer.queue(structuredClone(stored));
  assert.equal(writes.length, 0);
  assert.equal(writer.acceptRemote(state()), false);
  const local = structuredClone(stored);
  local.overview.projectRailHidden = true;
  writer.queue(local);
  assert.equal(writer.acceptRemote(state(2)), false);
  await writer.whenIdle();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].overview.projectLanes.a, "on-deck");
  assert.equal(writes[0].overview.projectRailHidden, true);
});

test("snapshot comparison ignores JSON key order but preserves session order and read changes", () => {
  const left = state(), right = state(2);
  left.overview.selectedThreads = { p: ["a", "b"], q: [], missing: undefined };
  right.overview.selectedThreads = { q: [], p: ["a", "b"] };
  assert.equal(hasSameCoreContent(left, right), true);
  right.overview.selectedThreads.p.reverse();
  assert.equal(hasSameCoreContent(left, right), false);
  right.overview.selectedThreads.p.reverse();
  right.attention.unreadSince = { b: 1 };
  assert.equal(hasSameCoreContent(left, right), false);
});
