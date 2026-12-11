import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { zstdCompressSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

test("archive search works with the desktop launcher's restricted PATH", async () => {
  const root = await mkdtemp(join(tmpdir(), "agenttempo-search-test-"));
  const id = "12345678-1234-1234-1234-123456789abc";
  try {
    await writeFile(join(root, `rollout-${id}.jsonl`), [
      { type: "session_meta", payload: { id, source: "vscode" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ text: "AgentTempo verification sample" }] } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    const moduleUrl = new URL("../scripts/agenttempo-core/session-search.mjs", import.meta.url).href;
    const script = `import { searchSessionContent } from ${JSON.stringify(moduleUrl)};
      const result = await searchSessionContent(process.argv[1], 'verification sample', { indexDirectory: process.argv[1] + '/index' });
      console.log(JSON.stringify(result.results.map(item => item.id)));`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, root], {
      env: { ...process.env, PATH: "/usr/bin:/bin" },
    });
    assert.deepEqual(JSON.parse(stdout), [id]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("compressed and archived history is searchable without unpacking originals; unchanged frames are reused", async () => {
  const { searchSessionContent } = await import("../scripts/agenttempo-core/session-search.mjs");
  const { searchSessionArchive } = await import("../scripts/agenttempo-core/session-search-service.mjs");
  const root = await mkdtemp(join(tmpdir(), "agenttempo-compressed-"));
  const active = join(root, "sessions");
  const archived = join(root, "archived_sessions");
  const ids = ["12345678-1234-1234-1234-123456789abc", "87654321-1234-1234-1234-123456789abc"];
  const message = (body) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ text: body }] } }) + "\n";
  const options = { indexDirectory: join(root, "index"), additionalRoots: [archived], refreshIntervalMs: 0 };
  try {
    await mkdir(active); await mkdir(archived);
    await writeFile(join(active, `rollout-${ids[0]}.jsonl.zst`), zstdCompressSync(message("ICMC 微信公众号 active conversation")));
    const path = join(archived, `rollout-${ids[1]}.jsonl.zst`);
    await writeFile(path, zstdCompressSync(message("ICMC 微信公众号 archived conversation")));
    const first = await searchSessionContent(active, "icmc 微信公众号", options);
    assert.deepEqual(new Set(first.results.map((item) => item.id)), new Set(ids));
    assert.equal(first.scanned, 2);
    assert.equal((await searchSessionContent(active, "icmc", options)).indexBytesRead, 0);
    await writeFile(path, zstdCompressSync(message("replacement archived sample")));
    assert.equal((await searchSessionContent(active, "icmc", options)).results.length, 1);
    assert.equal((await searchSessionContent(active, "replacement", options)).results[0]?.id, ids[1]);
    const fromWorker = await searchSessionArchive(active, "replacement", options);
    assert.equal(fromWorker.results[0]?.id, ids[1]);
    await rm(path);
    assert.equal((await searchSessionContent(active, "replacement", options)).results.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("persistent message index reuses unchanged files and tracks append, partial lines, rewrites and removal", async () => {
  const { searchSessionContent } = await import("../scripts/agenttempo-core/session-search.mjs");
  const { appendFile } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "agenttempo-index-test-"));
  const id = "12345678-1234-1234-1234-123456789abc";
  const path = join(root, `rollout-${id}.jsonl`);
  const options = { indexDirectory: join(root, "index"), refreshIntervalMs: 0 };
  const message = (body) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ text: body }] } });
  try {
    await writeFile(path, JSON.stringify({ type: "session_meta", payload: { id, source: "vscode" } }) + "\n" + message("退款 received") + "\n");
    const first = await searchSessionContent(root, "退款", options);
    assert.equal(first.results[0]?.id, id);
    assert.ok(first.indexBytesRead > 0);
    assert.equal((await searchSessionContent(root, "退款", options)).indexBytesRead, 0);
    const partial = message("verification appended sample");
    await appendFile(path, partial.slice(0, 30));
    assert.equal((await searchSessionContent(root, "verification", options)).results.length, 0);
    await appendFile(path, partial.slice(30) + "\n");
    const appended = await searchSessionContent(root, "verification", options);
    assert.equal(appended.results[0]?.id, id);
    assert.ok(appended.indexBytesRead < Buffer.byteLength(partial) + 10);
    await writeFile(path, message("replacement message") + "\n");
    assert.equal((await searchSessionContent(root, "verification", options)).results.length, 0);
    assert.equal((await searchSessionContent(root, "replacement", options)).results[0]?.id, id);
    await rm(path);
    assert.equal((await searchSessionContent(root, "replacement", options)).results.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("index excludes tool output, injected context and internal agents", async () => {
  const { searchSessionContent } = await import("../scripts/agenttempo-core/session-search.mjs");
  const root = await mkdtemp(join(tmpdir(), "agenttempo-index-filter-"));
  const id = "12345678-1234-1234-1234-123456789abc";
  try {
    const path = join(root, `rollout-${id}.jsonl`);
    await writeFile(path, [
      { type: "session_meta", payload: { id, source: "vscode" } },
      { type: "response_item", payload: { type: "function_call_output", output: "verification sample" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ text: "# AGENTS.md instructions\nverification sample" }] } },
      { type: "response_item", payload: { type: "message", role: "assistant", channel: "analysis", content: [{ text: "verification sample" }] } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    const options = { indexDirectory: join(root, "index"), refreshIntervalMs: 0 };
    assert.equal((await searchSessionContent(root, "verification", options)).results.length, 0);
    await writeFile(path, [
      { type: "session_meta", payload: { id, source: { subagent: { other: "guardian" } } } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ text: "verification sample" }] } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    assert.equal((await searchSessionContent(root, "verification", options)).results.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("mixed English/Chinese queries keep distinctive acronym evidence beside frequent Chinese matches", async () => {
  const { searchSessionContent } = await import("../scripts/agenttempo-core/session-search.mjs");
  const root = await mkdtemp(join(tmpdir(), "agenttempo-evidence-coverage-"));
  const id = "12345678-1234-1234-1234-123456789abc";
  const message = (body) => JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ text: body }] } });
  try {
    await writeFile(join(root, `rollout-${id}.jsonl`), [
      ...Array.from({ length: 12 }, (_, n) => message(`微信公众号 generic layout question ${n}`)),
      message("微信公众号 " + "old unrelated layout details ".repeat(50) + "ICMC 2026 new task for posting in WeChat official account"),
    ].join("\n") + "\n");
    const result = await searchSessionContent(root, "icmc 微信公众号", { indexDirectory: join(root, "index") });
    assert.equal(result.results[0]?.id, id);
    assert.ok(result.results[0].passages.some((passage) => passage.text.includes("ICMC 2026")));
    assert.ok(result.results[0].passages.some((passage) => passage.text.includes("微信公众号")));
    assert.ok(result.results[0].passages.length <= 3);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("local preview returns chronological neighbours around the actual evidence and excludes internal/tool content", async () => {
  const { previewSessionArchive } = await import("../scripts/agenttempo-core/session-search-service.mjs");
  const root = await mkdtemp(join(tmpdir(), "agenttempo-preview-"));
  const id = "12345678-1234-1234-1234-123456789abc";
  const internalId = "87654321-1234-1234-1234-123456789abc";
  const message = (role,text) => ({type:"response_item",payload:{type:"message",role,...(role==='assistant'?{channel:'final'}:{}),content:[{type:"text",text}]}});
  try {
    const entries=[{type:"session_meta",payload:{id,source:"vscode"}},message('user','Unrelated old title'),message('assistant','Earlier answer'),message('user','Before the review'),message('assistant','Please send the material'),message('user','2026/10/30 BTRi materials received. WHS report draft needed.'),message('assistant','Use the old report format. '+ 'context '.repeat(1000)),message('user','Draft by Monday'),{type:'response_item',payload:{type:'function_call_output',output:'PRIVATE TOOL OUTPUT'}}];
    await writeFile(join(root,`rollout-${id}.jsonl`),entries.map(JSON.stringify).join('\n')+'\n');
    await writeFile(join(root,`rollout-${internalId}.jsonl`),[{type:'session_meta',payload:{id:internalId,source:{subagent:{other:'guardian'}}}},message('user','WHS internal content')].map(JSON.stringify).join('\n')+'\n');
    const options={indexDirectory:join(root,'index'),refreshIntervalMs:0,query:'a semantically related query',anchor:'2026/10/30 BTRi materials received.'};
    const result=await previewSessionArchive(root,id,options);
    assert.equal(result.totalMessages,7);
    assert.equal(result.messages.length,5);
    assert.equal(result.messages[2].isMatch,true);
    assert.match(result.messages[2].text,/WHS report draft/);
    assert.equal(result.messages[0].text,'Before the review');
    assert.equal(result.messages[4].text,'Draft by Monday');
    assert.ok(result.messages[3].truncated);
    assert.ok(result.messages[3].text.length<=1601);
    assert.ok(!JSON.stringify(result).includes('PRIVATE TOOL OUTPUT'));
    assert.equal(await previewSessionArchive(root,internalId,options),null);
    await assert.rejects(previewSessionArchive(root,'../../outside',options),/Invalid session ID/);
  } finally { await rm(root,{recursive:true,force:true}); }
});
