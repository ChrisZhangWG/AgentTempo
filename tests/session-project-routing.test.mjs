import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sessionPromotionProject } from "../app/lib/session-project-routing.ts";
import { CoreStore } from "../scripts/agenttempo-core/store.mjs";

const projects = [
  { name: "New project", root: "/local/New project" },
  { name: "Pan", root: "/external/Pan" },
  { name: "Nested", root: "/local/New project/nested" },
];
const workstreams = projects.map((p) => ({ id: p.name, title: p.name }));
const roots = Object.fromEntries(projects.map((p) => [p.name, p.root]));
const route = (linked = [], primary, cwd = "/local/New project") =>
  sessionPromotionProject(cwd, projects, new Set(linked), primary, workstreams, roots);

test("an existing placement wins over the original cwd, including missing cwd and offline registry", () => {
  assert.equal(route(["Pan"]), "Pan");
  assert.equal(route(["Pan"], undefined, null), "Pan");
  assert.equal(sessionPromotionProject("/local/New project", [], new Set(["Pan"]), undefined, workstreams, roots), "Pan");
});

test("a chosen primary wins and intentional shared memberships remain untouched", () => {
  const shared = new Set(["Pan", "New project"]);
  assert.equal(sessionPromotionProject("/local/New project", projects, shared, "Pan", workstreams, roots), "Pan");
  assert.deepEqual([...shared], ["Pan", "New project"]);
  assert.equal(route([], "Pan"), "Pan");
  assert.equal(route(["Pan", "New project"]), "Pan");
});

test("only unassigned sessions use cwd inference, with nested roots and path boundaries", () => {
  assert.equal(route(), "New project");
  assert.equal(route([], undefined, "/local/New project/nested/src/"), "Nested");
  assert.equal(route([], undefined, "/local/New project-other"), null);
  assert.equal(route([], undefined, null), null);
  assert.equal(route(["deleted"], "deleted"), "New project");
});

test("repair survives saved state reopening and a stale page without losing content, unread or other links", async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), "agenttempo-project-routing-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const store = new CoreStore({ rootDir });
  const initial = await store.read();
  initial.workstreams.items = workstreams.map((w) => ({ ...w, subtitle: "Local" }));
  initial.workstreams.projectRoots = roots;
  initial.memberships.manual = { session: ["Pan", "New project"], shared: ["Pan", "New project"] };
  initial.overview.selectedThreads = { Pan: ["session", "shared"], "New project": ["session", "shared"] };
  initial.overview.sessionOrderByWorkstream = structuredClone(initial.overview.selectedThreads);
  initial.attention.unreadSince.session = 12345;
  await store.replace(initial, { expectedRevision: 0, mutationId: "setup" });
  const repaired = await store.setOverviewDismissal("New project", "session", { dismissed: true, mutationId: "repair" });
  // An old page attempts to replay its pre-repair membership snapshot.
  await store.replace(initial, { expectedRevision: repaired.revision, mutationId: "stale-page" });
  const reopened = await new CoreStore({ rootDir }).read();
  assert.deepEqual(reopened.memberships.manual.session, ["Pan"]);
  assert.deepEqual(reopened.overview.selectedThreads["New project"], ["shared"]);
  assert.deepEqual(reopened.overview.sessionOrderByWorkstream["New project"], ["shared"]);
  assert.deepEqual(reopened.memberships.manual.shared, ["Pan", "New project"]);
  assert.equal(reopened.attention.unreadSince.session, 12345);
  // Running, waiting and unread signals all call this same route; neither a
  // refresh nor a fresh turn can infer a new membership from the old cwd.
  const promotedProject = sessionPromotionProject("/local/New project", projects,
    new Set(reopened.memberships.manual.session), reopened.memberships.primaryAssignments.session, workstreams, roots);
  assert.equal(promotedProject, "Pan");
});
