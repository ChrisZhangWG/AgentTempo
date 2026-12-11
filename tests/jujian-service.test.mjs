import test from "node:test";
import assert from "node:assert/strict";
import { createJujianService } from "../scripts/jujian-service.mjs";

const absent = () => { throw Object.assign(new Error("private native details"), { code: "ECONNREFUSED" }); };
const healthy = () => ({ status: 200, data: { app: "jujian", privateField: "not forwarded" } });
const idleChild = { hasFailed: () => false };

test("Jujian status reports an absent service and only exposes verified public fields", async () => {
  assert.deepEqual(await createJujianService({ probe: absent }).status(), { running: false });
  assert.deepEqual(await createJujianService({ probe: healthy }).status(), {
    running: true, url: "http://127.0.0.1:4318",
  });
});

test("start reuses the existing verified service without spawning", async () => {
  const service = createJujianService({ probe: healthy, launch: () => assert.fail("must not spawn") });
  assert.equal((await service.start()).running, true);
});

test("unknown occupants, redirects and invalid identity never trigger a launch", async () => {
  for (const response of [
    { status: 200, data: { app: "other" } },
    { status: 200, data: null },
    { status: 302, data: { app: "jujian" } },
    { status: 404, data: { app: "jujian" } },
  ]) {
    const service = createJujianService({ probe: () => response, launch: () => assert.fail("must not spawn") });
    await assert.rejects(service.start(), /unrecognized service/);
  }
});

test("native probe errors are sanitized and cannot leak private paths", async () => {
  const service = createJujianService({
    probe: () => { throw new Error("/private/user-data credential-value"); },
    launch: () => assert.fail("must not spawn"),
  });
  await assert.rejects(service.status(), (error) => {
    assert.match(error.message, /could not be verified/);
    assert.doesNotMatch(error.message, /private|credential-value/);
    return true;
  });
});

test("concurrent starts serialize and spawn only one persistent instance", async () => {
  let running = false;
  let launches = 0;
  let waits = 0;
  const service = createJujianService({
    projectRoot: "/test/jujian",
    probe: () => running ? healthy() : absent(),
    launch: (root) => { assert.equal(root, "/test/jujian"); launches++; return idleChild; },
    wait: async () => { waits++; running = true; },
  });
  const results = await Promise.all([service.start(), service.start(), service.start()]);
  assert.equal(launches, 1);
  assert.equal(waits, 1);
  assert.ok(results.every((result) => result.running));
});

test("start retries after a failed launch and never exposes the underlying error", async () => {
  let running = false;
  let launches = 0;
  const service = createJujianService({
    probe: () => running ? healthy() : absent(),
    launch: () => {
      if (++launches === 1) throw new Error("/private/path");
      running = true;
      return idleChild;
    },
  });
  await assert.rejects(service.start(), /could not start/);
  assert.equal((await service.start()).running, true);
  assert.equal(launches, 2);
});

test("early child exit and startup timeout are bounded failures", async () => {
  const exited = createJujianService({ probe: absent, launch: () => ({ hasFailed: () => true }) });
  await assert.rejects(exited.start(), /could not start/);
  let waits = 0;
  const stalled = createJujianService({
    probe: absent, launch: () => idleChild, attempts: 3, wait: async () => { waits++; },
  });
  await assert.rejects(stalled.start(), /did not become ready/);
  assert.equal(waits, 3);
});

test("a verified instance winning a bind race is reused even if the launched child exits", async () => {
  let probes = 0;
  const service = createJujianService({
    probe: () => ++probes === 1 ? absent() : healthy(),
    launch: () => ({ hasFailed: () => true }),
  });
  assert.equal((await service.start()).running, true);
});

test("an unknown service winning a bind race is rejected without stop or kill", async () => {
  let probes = 0;
  const service = createJujianService({
    probe: () => ++probes === 1 ? absent() : { status: 200, data: { app: "other" } },
    launch: () => idleChild,
  });
  await assert.rejects(service.start(), /unrecognized service/);
  assert.deepEqual(Object.keys(service).sort(), ["start", "status"]);
});
