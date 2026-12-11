import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { codexProjectSessions } from "../scripts/agenttempo-core/codex-project-sessions.mjs";

test("project catalogue includes unlinked main sessions and respects native project assignments", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "agenttempo-project-catalog-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const statePath = join(directory, "state.json");
  const databasePath = join(directory, "state.sqlite");
  const state = {
    "local-projects": { course: { id: "course", name: "Course", rootPaths: ["/course"] }, other: { id: "other" } },
    "thread-project-assignments": {
      old: { projectKind: "local", projectId: "course" },
      side: { projectKind: "local", projectId: "course" },
      archived: { projectKind: "local", projectId: "course" },
      moved: { projectKind: "local", projectId: "other" },
      internal: { projectKind: "local", projectId: "course" },
    },
  };
  await writeFile(statePath, JSON.stringify(state));
  const rolloutPath = join(directory, "rollout.jsonl");
  const assistantMessageAt = "2026-11-22T01:00:01.000Z";
  await writeFile(rolloutPath, [
    { timestamp: "2026-11-22T01:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ text: "Question" }] } },
    { timestamp: assistantMessageAt, type: "response_item", payload: { type: "message", role: "assistant", content: [{ text: "Answer" }] } },
    { timestamp: "2026-11-22T01:00:02.000Z", type: "response_item", payload: { type: "function_call_output" } },
  ].map((entry) => JSON.stringify(entry)).join("\n"));
  const database = new DatabaseSync(databasePath);
  database.exec(`CREATE TABLE threads (id TEXT, name TEXT, title TEXT, preview TEXT, cwd TEXT,
    project_id TEXT, source TEXT, recency_at INTEGER, archived INTEGER, attached_thread_parent_id TEXT, rollout_path TEXT)`);
  database.exec(`CREATE TABLE projects (id TEXT, name TEXT);
    INSERT INTO projects VALUES ('sqlite-id', 'Course'), ('same-name', 'Course')`);
  const insert = database.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const add = (id, project, source, archived, parent, cwd = "/course") => insert.run(id, id, id, "", cwd, project, source, 1, archived, parent, id === "old" ? rolloutPath : null);
  add("old", null, "vscode", 0, null);
  add("native", "course", "vscode", 0, null);
  add("alias", "sqlite-id", "vscode", 0, null, "/course/subfolder");
  add("unrelated", "same-name", "vscode", 0, null, "/course-other");
  add("side", null, "vscode", 0, "old");
  add("archived", null, "vscode", 1, null);
  add("moved", "course", "vscode", 0, null);
  add("internal", null, JSON.stringify({ subagent: { other: "guardian" } }), 0, null);
  database.close();
  const before = await readFile(databasePath);
  const sessions = await codexProjectSessions("course", { statePath, databasePath });
  assert.deepEqual(sessions.map((session) => session.id), ["old", "native", "alias"]);
  assert.deepEqual(sessions.map((session) => session.latestMessageAt), [Date.parse(assistantMessageAt), 0, 0]);
  assert.deepEqual(await readFile(databasePath), before);
  await assert.rejects(codexProjectSessions("missing", { statePath, databasePath }), /unavailable/);
});
