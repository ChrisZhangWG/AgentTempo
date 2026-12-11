import assert from "node:assert/strict";
import test from "node:test";
import { retainedThreadIdsForRefresh } from "../scripts/agenttempo-core/session-retention.mjs";
import { createCoreState } from "../scripts/agenttempo-core/schema.mjs";

test("a parameterless background refresh retains the complete durable Session set", async () => {
  const state = createCoreState();
  state.memberships.primaryAssignments = Object.fromEntries(
    Array.from({ length: 150 }, (_, index) => [`linked-${String(index).padStart(3, "0")}`, "project"]),
  );
  state.memberships.manual = { "manual-only": ["project"] };
  state.timeline.tasks = [{
    id: "task",
    workstreamId: "project",
    title: "Task",
    completed: false,
    sessionIds: ["timeline-only"],
  }];
  const coreStore = { read: async () => structuredClone(state) };

  const retained = await retainedThreadIdsForRefresh(coreStore, {
    alertThreadIds: Object.keys(state.memberships.primaryAssignments).slice(0, 100),
  });

  assert.equal(retained.length, 152);
  assert.ok(retained.includes("linked-149"));
  assert.ok(retained.includes("manual-only"));
  assert.ok(retained.includes("timeline-only"));
});

test("request and alert IDs extend rather than replace durable retention", async () => {
  const state = createCoreState();
  state.memberships.primaryAssignments = { durable: "project" };
  const coreStore = { read: async () => structuredClone(state) };

  assert.deepEqual(await retainedThreadIdsForRefresh(coreStore, {
    requestedThreadIds: ["requested", "durable"],
    alertThreadIds: ["alert"],
  }), ["alert", "durable", "requested"]);
});
