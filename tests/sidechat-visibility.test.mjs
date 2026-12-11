import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appServerThreadSnapshot, mergeSources, refreshPrioritySessions } from "../scripts/codex-session-adapter.mjs";

test("omits attached Side chats when merging sources while retaining main chats, ordinary forks and legacy records", () => {
  const records = [
    { id: "main", name: "Shared title", attachedThread: false },
    { id: "side", name: "Shared title", attachedThread: true, forkedFromId: "main" },
    { id: "nested-side", name: "Shared title", attachedThread: true, forkedFromId: "side" },
    { id: "fork", name: "Shared title", attachedThread: false, forkedFromId: "main" },
    { id: "legacy", name: "Shared title" },
  ];
  const original = structuredClone(records);
  const appServer = { threads: records.map((thread) => appServerThreadSnapshot({
    id: thread.id, name: thread.name, status: { type: "notLoaded" },
  })) };
  const threads = mergeSources(appServer, { threads: records });
  assert.deepEqual(threads.map((thread) => thread.id), ["main", "fork", "legacy"]);
  assert.equal(threads.find((thread) => thread.id === "fork").forkedFromId, "main");
  assert.deepEqual(records, original);
});

test("fast refresh reads Side chat metadata and excludes both newly identified and cached Side chats from counts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenttempo-sidechat-"));
  try {
    const threads = [];
    for (const [id, attached] of [["main", false], ["side", true]]) {
      const rolloutPath = join(directory, `${id}.jsonl`);
      const meta = { id, cwd: directory, attached_thread: attached, forked_from_id: attached ? "main" : null };
      await writeFile(rolloutPath, JSON.stringify({ type: "session_meta", payload: meta }) + "\n");
      threads.push({ id, name: "Shared title", state: "running", rolloutPath });
    }
    threads.push({ id: "cached-side", name: "Shared title", state: "completed", attachedThread: true });
    const original = structuredClone(threads);
    const snapshot = await refreshPrioritySessions({ threads });
    assert.deepEqual(snapshot.threads.map((thread) => thread.id), ["main"]);
    assert.deepEqual(snapshot.counts, { stale: 1 });
    assert.equal(snapshot.threads[0].attachedThread, false);
    assert.deepEqual(threads, original);
    assert.ok((await stat(join(directory, "side.jsonl"))).isFile());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
