import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, appendFile, rm, stat, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { watchSessions } from "../scripts/agenttempo-core/session-watch.mjs";
import { inspectRolloutCached, refreshPrioritySessions } from "../scripts/codex-session-adapter.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "at-watch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "2026", "12", "13");
  await mkdir(folder, { recursive: true });
  return { root, path: join(folder, "rollout-test.jsonl") };
}

test("nested file changes wake one serialized queue and shutdown cancels pending work", { timeout: 6000 }, async (t) => {
  const { root, path } = await fixture(t);
  const calls = [];
  let busy = false;
  let overlap = false;
  const watcher = watchSessions(root, async (paths) => {
    if (busy) overlap = true;
    busy = true;
    calls.push(paths);
    if (calls.length === 1) {
      watcher.enqueue("a");
      watcher.enqueue("a");
      await delay(120);
    }
    busy = false;
  }, { delay: 40 });
  t.after(() => watcher.close());
  await writeFile(join(root, "unrelated.txt"), "ignore");
  await writeFile(path, "{}\n");
  for (let i = 0; i < 80 && calls.length < 2; i++) await delay(50);
  assert.ok(calls[0].has(path));
  assert.ok(calls[1].has("a"));
  assert.equal(overlap, false);
  watcher.enqueue("cancel");
  watcher.close();
  await delay(100);
  assert.equal(calls.length, 2);
});

test("appends resume a completed session, repair split records and reset truncated evidence", async (t) => {
  const { path } = await fixture(t);
  const read = async () => inspectRolloutCached({ path, ...await stat(path) });
  const line = (type, payload, time) => JSON.stringify({ type, payload, timestamp: new Date(time).toISOString() }) + "\n";
  const now = Date.now();
  await writeFile(path, line("session_meta", { id: "test" }, now) + line("event_msg", { type: "task_complete" }, now));
  const initial = await read();
  assert.equal(initial.state, "completed");
  await appendFile(path, line("response_item", { type: "message", role: "user", content: [{ text: "Run" }] }, now + 1)
    + line("event_msg", { type: "task_started" }, now + 2));
  const next = await refreshPrioritySessions({ threads: [initial] }, new Set([path]));
  assert.equal(next.threads[0].state, "running");
  const request = line("response_item", { type: "function_call", name: "request_user_input", call_id: "wait" }, now + 3);
  await appendFile(path, request.slice(0, 25));
  assert.equal((await read()).state, "running");
  await appendFile(path, request.slice(25));
  assert.equal((await read()).state, "waiting");
  await appendFile(path, line("response_item", { type: "function_call_output", call_id: "wait" }, now + 4)
    + line("event_msg", { type: "task_complete" }, now + 5));
  assert.equal((await read()).state, "completed");
  await writeFile(path, line("session_meta", { id: "other" }, now));
  assert.equal((await read()).state, "stale");
  assert.equal((await read()).id, "other");
});

test("a completed turn clears an unanswered permission request", async t => {
  const {path} = await fixture(t);
  const events = [
    ["event_msg", {type:"task_started"}],
    ["response_item", {type:"function_call",name:"request_permissions",call_id:"hold"}],
    ["event_msg", {type:"task_complete"}],
  ];
  await writeFile(path, events.map(([type,payload], i) =>
    JSON.stringify({type,payload,timestamp:new Date(1700000000000+i).toISOString()})+"\n").join(""));
  assert.equal((await inspectRolloutCached({path, ...await stat(path)})).state, "completed");
});

test("macOS sees appends before the writer closes the session file", {skip:process.platform !== "darwin",timeout:4500}, async t => {
  const {root,path} = await fixture(t);
  const {open} = await import("node:fs/promises");
  const file = await open(path,"a");
  t.after(() => file.close());
  const events = [];
  const watcher = watchSessions(root, async batch => events.push(batch));
  t.after(() => watcher.close());
  watcher.track([path]);
  await delay(350);
  events.length = 0;
  await file.write("test\n");
  for (let i=0; i<40 && !events.length; i++) await delay(50);
  assert.ok(events.some(batch => batch.has(path)));
});
