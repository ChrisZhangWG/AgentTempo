import assert from "node:assert/strict";
import test from "node:test";
import { collectLegacyLocalState, coreToPageSlices, hasLegacyLocalState, pageSlicesToCore, reconcileSessionOrderByWorkstream } from "../app/lib/legacy-local-state.ts";

test("collects every legacy hwm key without deleting or mutating browser storage", () => {
  const values = new Map([
    ["hwm.workstreams.v1", "[{\"id\":\"research\"}]"],
    ["hwm.notification-mode.v1", "immediate"],
  ]);
  const legacy = collectLegacyLocalState({ getItem: (key) => values.get(key) ?? null });
  assert.equal(legacy["hwm.workstreams.v1"], "[{\"id\":\"research\"}]");
  assert.equal(legacy["hwm.notification-mode.v1"], "immediate");
  assert.equal(hasLegacyLocalState(legacy), true);
  assert.equal(values.get("hwm.workstreams.v1"), "[{\"id\":\"research\"}]");
});

test("converts Overview selections and lanes to Core and back without changing page behavior", () => {
  const snapshot = pageSlicesToCore({
    workstreams: [{ id: "research", title: "Research", subtitle: "Local" }],
    assignments: { thread1: "research" },
    timelineTasks: [],
    workstreamProjectRoots: { research: "/tmp/research" },
    unreadThreadIds: { thread1: 100 },
    completionCursors: { thread1: 90 },
    hiddenThreads: {},
    hiddenWorkstreamIds: [],
    autoRouteKnownThreadIds: ["thread1"],
    overviewManualThreadLinks: { thread1: ["research"] },
    overviewPinnedWorkstreamIds: ["research"],
    overviewSelectedThreadIds: { "research:thread1": true },
    overviewDismissedThreadIds: { "research:thread2": true },
    overviewProjectOrderIds: ["research"],
    overviewHiddenWorkstreamIds: [],
    overviewProjectLanes: { research: "onDeck" },
    overviewSessionOrderByWorkstream: { research: ["thread1", "thread2"] },
    overviewProjectRailHidden: true,
    overviewSessionRailHidden: false,
    notificationMode: "immediate",
    notificationVolume: 0.25,
    sentMessageSound: true,
    pendingSessionIntent: null,
  });
  const core = {
    ...snapshot,
    revision: 3,
    createdAt: "2026-08-12T00:00:00.000Z",
    updatedAt: "2026-08-12T00:00:00.000Z",
    migration: null,
  };
  const slices = coreToPageSlices(core);
  assert.deepEqual(slices.overviewSelectedThreadIds, { "research:thread1": true });
  assert.deepEqual(slices.overviewDismissedThreadIds, { "research:thread2": true });
  assert.deepEqual(slices.overviewProjectLanes, { research: "onDeck" });
  assert.deepEqual(slices.overviewSessionOrderByWorkstream, { research: ["thread1", "thread2"] });
  assert.equal(slices.notificationVolume, 0.25);
  assert.equal(slices.sentMessageSound, true);
});

test("keeps saved session order when a live scan temporarily omits a linked session", () => {
  const memberships = new Map([
    ["temporarily-missing", new Set(["research"])],
    ["still-visible", new Set(["research"])],
  ]);
  const current = { research: ["temporarily-missing", "still-visible"] };
  assert.deepEqual(
    reconcileSessionOrderByWorkstream(current, ["research"], memberships),
    current,
  );

  memberships.set("newly-linked", new Set(["research"]));
  assert.deepEqual(
    reconcileSessionOrderByWorkstream(current, ["research"], memberships),
    { research: ["temporarily-missing", "still-visible", "newly-linked"] },
  );
});
