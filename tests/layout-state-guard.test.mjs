import assert from "node:assert/strict";
import test from "node:test";
import { createCoreState } from "../scripts/agenttempo-core/schema.mjs";
import { changedLayoutFields } from "../scripts/layout-state-guard.mjs";

test("live completion changes do not count as a layout change", () => {
  const before = createCoreState();
  const after = structuredClone(before);
  after.revision = 2;
  after.attention.unreadSince.session = 100;
  after.attention.completionCursors.session = 90;
  assert.deepEqual(changedLayoutFields(before, after), []);
});

test("project lanes and selected sessions are checked", () => {
  const before = createCoreState();
  const after = structuredClone(before);
  after.overview.projectLanes.project = "on-deck";
  after.overview.selectedThreads.project = ["session"];
  assert.deepEqual(changedLayoutFields(before, after).sort(), [
    "layout.overview.projectLanes.project",
    "layout.overview.selectedThreads.project",
  ].sort());
});
