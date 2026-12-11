import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CoreStore } from "../scripts/agenttempo-core/store.mjs";
import { coreToPageSlices } from "../app/lib/legacy-local-state.ts";
import { appServerThreadSnapshot } from "../scripts/codex-session-adapter.mjs";
import { appendActivatedProjects, hasActivityAfterBaseline, hasFreshTurn, hasNewTimestampedCompletion, isSessionAutoPromotionAllowed } from "../app/lib/session-auto-promotion.ts";

test("dismissed sessions qualify for restoration only on a new dated turn", () => {
  const previous = { latestUserMessageAt: 9000, latestTaskStartedAt: 9001 };
  assert.equal(hasFreshTurn(previous, previous, 10000), false);
  assert.equal(hasFreshTurn({ latestUserMessageAt: 10001, latestTaskStartedAt: 9001 }, previous, 10000), true);
  assert.equal(hasFreshTurn({ latestUserMessageAt: 9000, latestTaskStartedAt: 10002 }, previous, 10000), true);
  assert.equal(hasFreshTurn({ latestUserMessageAt: 9999, latestTaskStartedAt: 9999 }, undefined, 10000), false);
});

test("resuming an old session qualifies through native activity when local turn timestamps are missing", () => {
  const nativeThread = { id: "old-session", createdAt: 1, status: { type: "notLoaded" } };
  const previous = { ...appServerThreadSnapshot({ ...nativeThread, recencyAt: 8 }), latestUserMessageAt: 0, latestTaskStartedAt: 0 };
  const resumed = { ...appServerThreadSnapshot({ ...nativeThread, recencyAt: 12 }), latestUserMessageAt: 0, latestTaskStartedAt: 0 };
  assert.equal(previous.nativeActivityAt, 8000);
  assert.equal(resumed.nativeActivityAt, 12000);
  assert.equal(hasActivityAfterBaseline(0, 0, 0, 10000, previous.nativeActivityAt), false);
  assert.equal(hasActivityAfterBaseline(0, 0, 0, 10000, resumed.nativeActivityAt), true);
  assert.equal(hasFreshTurn(resumed, previous, 10000), true);
  assert.equal(hasFreshTurn(resumed, undefined, 10000), true);
  assert.equal(hasFreshTurn(resumed, resumed, 10000), false);
  assert.equal(hasFreshTurn(resumed, previous, 13000), false);
});

test("native activity handles whole-second precision without promoting unchanged or older history", () => {
  const previous = { latestUserMessageAt: 0, latestTaskStartedAt: 0, nativeActivityAt: 9000 };
  const resumed = { ...previous, nativeActivityAt: 10000 };
  assert.equal(hasFreshTurn(resumed, previous, 10500), true);
  assert.equal(hasFreshTurn(previous, previous, 10500), false);
  assert.equal(hasActivityAfterBaseline(0, 0, 0, 10500, 9000), false);
  assert.equal(hasActivityAfterBaseline(0, 0, 0, 10500), false);
});

test("a saved removal blocks activity promotion after reopening, without hiding another Project copy", async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), "agenttempo-removal-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const store = new CoreStore({ rootDir });
  const initial = await store.read();
  initial.overview.selectedThreads = { teaching: ["session"], research: ["session"] };
  await store.replace(initial, { expectedRevision: 0, mutationId: "setup" });
  await store.setOverviewDismissal("teaching", "session", { dismissed: true, mutationId: "remove" });
  const slices = coreToPageSlices(await new CoreStore({ rootDir }).read());
  assert.equal(slices.overviewSelectedThreadIds["teaching:session"], undefined);
  assert.equal(slices.overviewSelectedThreadIds["research:session"], true);
  assert.equal(isSessionAutoPromotionAllowed("teaching", "session", slices.overviewDismissedThreadIds, slices.hiddenThreads), false);
  assert.equal(isSessionAutoPromotionAllowed("research", "session", slices.overviewDismissedThreadIds, slices.hiddenThreads), true);
  // An explicit user selection clears the saved removal and enables activity again.
  delete slices.overviewDismissedThreadIds["teaching:session"];
  assert.equal(isSessionAutoPromotionAllowed("teaching", "session", slices.overviewDismissedThreadIds, slices.hiddenThreads), true);
});

test("global hiding also blocks activity promotion, while new sessions remain eligible", () => {
  assert.equal(isSessionAutoPromotionAllowed("teaching", "hidden", {}, { hidden: true }), false);
  assert.equal(isSessionAutoPromotionAllowed("teaching", "new", {}, { hidden: true }), true);
});

test("paged history from before a reload cannot be treated as new activity", () => {
  const baselineAt = 10_000;
  assert.equal(hasActivityAfterBaseline(9_000, 9_500, 9_900, baselineAt), false);
  assert.equal(hasActivityAfterBaseline(10_001, 9_500, 9_900, baselineAt), true);
  assert.equal(hasActivityAfterBaseline(9_000, 10_001, 9_900, baselineAt), true);
  assert.equal(hasActivityAfterBaseline(9_000, 9_500, 10_001, baselineAt), true);
});

test("activation appends On Deck projects while keeping existing Focus order", () => {
  const lanes = { a: "focus", b: "onDeck", c: "focus", d: "onDeck" };
  const order = appendActivatedProjects(["b", "a", "d", "c"], ["a", "b", "c", "d"], ["c", "b"], lanes, []);
  const after = { ...lanes, b: "focus" };
  assert.deepEqual(order.filter((id) => after[id] === "focus"), ["a", "c", "b"]);
  assert.deepEqual(appendActivatedProjects(order, [], ["a", "c", "b"], after, []), order);
});

test("loading old completion timestamps after a stale scan does not replay history", () => {
  assert.equal(hasNewTimestampedCompletion(1000, 0, "stale", false), false);
  assert.equal(hasNewTimestampedCompletion(1000, 0, "completed", false), false);
  assert.equal(hasNewTimestampedCompletion(1000, 0, undefined, false), false);
  assert.equal(hasNewTimestampedCompletion(1000, 1000, "stale", false), false);
  assert.equal(hasNewTimestampedCompletion(2000, 1000, "stale", false), true);
  assert.equal(hasNewTimestampedCompletion(2000, 0, "running", false), true);
  assert.equal(hasNewTimestampedCompletion(2000, 0, "waiting", false), true);
  assert.equal(hasNewTimestampedCompletion(2000, 0, undefined, true), true);
});
