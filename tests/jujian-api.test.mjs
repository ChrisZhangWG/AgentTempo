import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";

// Stub only the service controller in an isolated adapter process. This test must
// never launch, probe, stop or otherwise touch the user's real service on 4318.
const stub = `
  export async function jujianStatus() { return { running: false }; }
  export async function startJujian() { return { running: true, url: 'http://127.0.0.1:4318' }; }
`;
const stubUrl = `data:text/javascript,${encodeURIComponent(stub)}`;
const loaderUrl = `data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, nextResolve) {
    if (specifier === './jujian-service.mjs') return { url: ${JSON.stringify(stubUrl)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`;

test("Jujian API requires the existing local-origin capability and exposes no stop endpoint", async () => {
  const directory = await mkdtemp(join(tmpdir(), "at-jujian-api-"));
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const child = spawn(process.execPath, ["--experimental-loader", loaderUrl, "scripts/codex-session-server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, AGENTTEMPO_DATA_DIR: directory, HWM_ADAPTER_PORT: String(port) },
    stdio: "ignore",
  });
  const base = `http://127.0.0.1:${port}`;
  const origin = "http://127.0.0.1:4319";
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { ready = (await fetch(`${base}/health`)).ok; } catch {}
      if (ready) break;
      if (child.exitCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(ready, "Temporary adapter is reachable");
    assert.equal((await fetch(`${base}/api/jujian/status`, {
      headers: { Origin: "https://untrusted.example" },
    })).status, 403);
    const response = await fetch(`${base}/api/jujian/status`, { headers: { Origin: origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    const status = await response.json();
    assert.equal(status.running, false);
    assert.equal(typeof status.writeToken, "string");
    assert.equal(Object.keys(status).sort().join(","), "running,writeToken");
    const post = (headers = {}) => fetch(`${base}/api/jujian/start`, { method: "POST", headers });
    assert.equal((await post()).status, 403);
    assert.equal((await post({ Origin: origin })).status, 403);
    assert.equal((await post({ "X-AgentTempo-Core-Token": status.writeToken })).status, 403);
    assert.equal((await post({ Origin: origin, "X-AgentTempo-Core-Token": "invalid" })).status, 403);
    assert.equal((await post({ Origin: "https://untrusted.example", "X-AgentTempo-Core-Token": status.writeToken })).status, 403);
    const started = await post({ Origin: origin, "X-AgentTempo-Core-Token": status.writeToken });
    assert.equal(started.status, 200);
    assert.deepEqual(await started.json(), { running: true, url: "http://127.0.0.1:4318" });
    assert.equal((await fetch(`${base}/api/jujian/stop`, {
      method: "POST", headers: { Origin: origin, "X-AgentTempo-Core-Token": status.writeToken },
    })).status, 405);
    assert.equal((await fetch(`${base}/api/jujian/start`)).status, 404);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
