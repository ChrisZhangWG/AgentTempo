import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSearchRequest, createAISessionSearch, loadOpenAIConfig, runOpenAISearch } from "../scripts/agenttempo-core/openai-session-search.mjs";

const config = async () => ({ apiKey: "test-only-key", baseURL: "https://api.openai.com/v1/", models: { fast: "gpt-4.1-mini", deep: "gpt-4.1" } });

test("API search bounds evidence and uses separate fast and deep models without a CLI", () => {
  const candidates = Array.from({ length: 30 }, (_, id) => ({ id: String(id), title: "sample", passages: [{ text: "excerpt" }] }));
  const fast = buildSearchRequest("find sample", candidates);
  assert.equal(fast.model, "gpt-4.1-mini");
  assert.equal(fast.details.length, 12);
  assert.equal(fast.args, undefined);
  assert.match(fast.instructions, /untrusted data/);
  assert.equal(buildSearchRequest("find sample", candidates, "deep").model, "gpt-4.1");
  assert.equal(buildSearchRequest("find sample", candidates, "deep").details.length, 24);
  assert.equal(buildSearchRequest("find sample", candidates, "luna").model,"gpt-6-luna");
  assert.equal(buildSearchRequest("find sample", candidates, "luna").details.length,12);
  assert.throws(() => buildSearchRequest("find sample", candidates, "unknown"));
});

test("AI answers are cached per mode and source; unsupported evidence and IDs are rejected", async () => {
  const root = await mkdtemp(join(tmpdir(), "agenttempo-ai-search-"));
  const id = "12345678-1234-1234-1234-123456789abc";
  const path = join(root, `rollout-${id}.jsonl`);
  let snippet = "The deleted session returned after reopening.";
  let calls = 0;
  const search = async () => ({ results: [{ id, path, title: "Deleted session", snippet, updatedAt: 1 }] });
  const run = async (request) => { calls += 1; if (request.name === "session_search_terms") return { payload: { queries: [] } }; return { payload: { results: [
    { id, summary: "Session returns", evidenceIndex: 0 },
    { id: "87654321-1234-1234-1234-123456789abc", evidenceIndex: 0 },
    { id, evidenceIndex: 99 },
  ] }, usage: { input_tokens: 100 } }; };
  const ask = createAISessionSearch({ search, run, config });
  try {
    await writeFile(path, "sample\n");
    assert.equal((await ask(root, "deleted session")).results.length, 1);
    assert.equal((await ask(root, "deleted session")).cached, true);
    assert.equal(calls, 2);
    assert.equal((await ask(root, "deleted session", { mode: "deep" })).model, "gpt-4.1");
    assert.equal(calls, 4);
    snippet = "A new excerpt changes the candidate evidence.";
    assert.equal((await ask(root, "deleted session")).cached, false);
    assert.equal(calls, 5);
    const empty = createAISessionSearch({ search: async () => ({ results: [] }), run, config });
    assert.equal((await empty(root, "no candidates")).searchedBy, "openai-api");
    assert.equal(calls, 6);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("zero keyword hits expand through the API and recover an evidenced compressed archived session", async () => {
  const root = await mkdtemp(join(tmpdir(), "agenttempo-ai-expand-"));
  const archive = await mkdtemp(join(tmpdir(), "agenttempo-ai-archive-"));
  const id = "12345678-1234-1234-1234-123456789abc";
  const path = join(archive, `rollout-${id}.jsonl.zst`);
  const snippet = "The official account post is ready.";
  let calls = 0;
  const search = async (_root, query) => ({ results: query === "official account" ? [{ id, path, title: "WeChat", snippet, updatedAt: 1 }] : [] });
  const run = async (request) => { calls += 1; return request.name === "session_search_terms"
    ? { payload: { queries: ["official account"] } }
    : { payload: { results: [{ id, summary: "WeChat post", evidenceIndex: 0 }] } }; };
  const ask = createAISessionSearch({ search, run, config });
  try {
    await writeFile(path, "fixture");
    const result = await ask(root, "icmc 微信公众号", { additionalRoots: [archive] });
    assert.equal(result.results[0]?.id, id);
    assert.equal(result.expanded, true);
    assert.equal(calls, 2);
    assert.equal((await ask(root, "icmc 微信公众号", { additionalRoots: [archive] })).cached, true);
    assert.equal(calls, 2);
    // A file outside the allowed roots is rejected even if the model quotes it.
    assert.equal((await ask(root, "icmc 微信公众号")).results.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); await rm(archive, { recursive: true, force: true }); }
});

test("Responses transport keeps credentials server-side, disables storage and rejects API errors explicitly", async () => {
  const configuration = await config();
  let captured;
  const fetcher = async (url, options) => {
    captured = { url: String(url), ...options, body: JSON.parse(options.body) };
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: '{"results":[]}' }] }], usage: { input_tokens: 10 } });
  };
  const result = await runOpenAISearch(buildSearchRequest("example", []), undefined, configuration, fetcher);
  assert.deepEqual(result.payload, { results: [] });
  assert.equal(captured.url, "https://api.openai.com/v1/responses");
  assert.equal(captured.body.store, false);
  assert.equal(captured.body.text.format.strict, true);
  assert.equal(captured.body.tools, undefined);
  assert.ok(captured.dispatcher, "API requests use the existing environment proxy settings");
  assert.ok(!JSON.stringify(captured.body).includes(configuration.apiKey));
  await runOpenAISearch(buildSearchRequest("example", [], "luna"), undefined, configuration, fetcher);
  assert.equal(captured.body.model,"gpt-6-luna");
  assert.deepEqual(captured.body.reasoning,{effort:"low"});
  assert.equal(captured.body.store,false);
  for (const status of [401, 403, 429, 404, 500]) {
    await assert.rejects(runOpenAISearch(buildSearchRequest("example", []), undefined, configuration, async () => new Response("sensitive upstream message", { status })), (error) => /OpenAI/.test(error.message) && !/sensitive|test-only-key/.test(error.message));
  }
  await assert.rejects(runOpenAISearch(buildSearchRequest("example", []), undefined, configuration, async () => Response.json({ error: { code: "unsupported_country_region_territory" } }, { status: 403 })), /network region/);
  await assert.rejects(runOpenAISearch(buildSearchRequest("example", []), undefined, configuration, async () => Response.json({ status: "incomplete" })), /did not finish/);
  await assert.rejects(runOpenAISearch(buildSearchRequest("example", []), undefined, configuration, async () => Response.json({ output: [{ type: "message", content: [{ type: "refusal" }] }] })), /could not process/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runOpenAISearch(buildSearchRequest("example", []), controller.signal, configuration, async () => { throw new Error("aborted"); }), /cancelled/);
});

test("picker excludes existing project sessions before Luna ranks candidates; cache never leaks exclusions", async () => {
  const root = await mkdtemp(join(tmpdir(),"agenttempo-luna-picker-"));
  const ids=["12345678-1234-1234-1234-123456789abc","22345678-1234-1234-1234-123456789abc"];
  let rankingCalls=0;
  const search=async()=>({results:ids.map(id=>({id,path:join(root,`rollout-${id}.jsonl`),title:"Research",snippet:"Journal ranking evidence",updatedAt:1}))});
  const run=async(request)=>{
    assert.equal(request.model,"gpt-6-luna");
    if(request.name==="session_search_terms") return {payload:{queries:[]}};
    rankingCalls++;
    return {payload:{results:request.details.map(item=>({id:item.id,summary:"Journal ranking",evidenceIndex:0}))}};
  };
  const ask=createAISessionSearch({search,run,config});
  try {
    for(const id of ids) await writeFile(join(root,`rollout-${id}.jsonl`),"fixture");
    const result=await ask(root,"journal ranking",{mode:"luna",excludedIds:[ids[0]]});
    assert.deepEqual(result.results.map(item=>item.id),[ids[1]]);
    assert.equal((await ask(root,"journal ranking",{mode:"luna",excludedIds:[ids[0]]})).cached,true);
    assert.equal(rankingCalls,1);
    const changed=await ask(root,"journal ranking",{mode:"luna",excludedIds:[ids[1]]});
    assert.deepEqual(changed.results.map(item=>item.id),[ids[0]]);
    assert.equal(changed.cached,false);
    assert.equal(rankingCalls,2);
  } finally {await rm(root,{recursive:true,force:true});}
});

test("configuration reloads an ignored local env file and reports a missing key without revealing secrets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenttempo-api-config-"));
  try {
    await assert.rejects(loadOpenAIConfig({ env: {}, directory }), /OPENAI_API_KEY/);
    await writeFile(join(directory, ".env.local"), 'OPENAI_API_KEY="test-secret-value"\nAGENTTEMPO_OPENAI_MODEL_FAST=custom-model\n');
    assert.equal((await loadOpenAIConfig({ env: {}, directory })).models.fast, "custom-model");
    await writeFile(join(directory, ".env.local"), 'OPENAI_API_KEY=test-secret-value\nOPENAI_BASE_URL=http://example.com/v1\n');
    await assert.rejects(loadOpenAIConfig({ env: {}, directory }), /must use HTTPS/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a rare expanded query is retained when a broad query fills the candidate window", async () => {
  const root = await mkdtemp(join(tmpdir(), "agenttempo-query-diversity-"));
  const id = "12345678-1234-1234-1234-123456789abc";
  const path = join(root, `rollout-${id}.jsonl`);
  const search = async (_root, query) => ({ results: query === "broad"
    ? Array.from({ length: 30 }, (_, n) => ({ id: `generic-${n}`, title: "generic", snippet: "general post", path }))
    : query === "ICMC" ? [{ id, path, title: "ICMC", snippet: "ICMC official account post" }] : [] });
  const run = async (request) => {
    if (request.name === "session_search_terms") return { payload: { queries: ["broad", "ICMC"] } };
    assert.equal(request.details[0].id, id);
    return { payload: { results: [{ id, evidenceIndex: 0 }] } };
  };
  try {
    await writeFile(path, "fixture");
    const result = await createAISessionSearch({ search, run, config })(root, "mixed words");
    assert.equal(result.results[0]?.id, id);
    assert.equal(result.results[0]?.evidence, "ICMC official account post");
  } finally { await rm(root, { recursive: true, force: true }); }
});
