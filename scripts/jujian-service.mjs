import { request } from "node:http";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const serviceUrl = "http://127.0.0.1:4318";
const defaultRoot = resolve(process.env.JUJIAN_ROOT
  || join(homedir(), "Documents", "DSH", "New projects", "typing-flow"));
const delay = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const conflictMessage = "Port 4318 is used by an unrecognized service. Nothing was stopped.";

function probeService() {
  return new Promise((resolveRequest, reject) => {
    const pending = request(`${serviceUrl}/api/health`, {
      method: "GET", agent: false, headers: { Connection: "close" },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (part) => {
        body += part;
        if (body.length > 8_000) pending.destroy(new Error(conflictMessage));
      });
      response.once("error", reject);
      response.once("end", () => {
        try { resolveRequest({ status: response.statusCode, data: JSON.parse(body) }); }
        catch { reject(new Error(conflictMessage)); }
      });
    });
    const deadline = setTimeout(() => pending.destroy(new Error("Jujian is not responding.")), 1500);
    pending.once("close", () => clearTimeout(deadline));
    pending.once("error", reject);
    pending.end();
  });
}

function launchService(projectRoot) {
  let failed = false;
  try {
    const child = spawn(process.execPath, [join(projectRoot, "server.mjs")], {
      cwd: projectRoot,
      detached: true,
      // Keep the existing first-party storage origin; never inherit another PORT.
      env: { ...process.env, PORT: "4318" },
      // No user data, local paths or credentials are copied to service logs.
      stdio: "ignore",
    });
    child.once("error", () => { failed = true; });
    child.once("exit", () => { failed = true; });
    child.unref();
  } catch {
    failed = true;
  }
  return { hasFailed: () => failed };
}

// Dependencies are injectable for isolated tests; production callers cannot supply
// commands, ports or filesystem paths over HTTP.
export function createJujianService({
  projectRoot = defaultRoot, probe = probeService, launch = launchService,
  wait = delay, attempts = 40,
} = {}) {
  let operation = Promise.resolve();

  async function status() {
    let response;
    try { response = await probe(); }
    catch (error) {
      if (error.code === "ECONNREFUSED") return { running: false };
      // Do not forward native errors: they may contain private paths or details.
      throw new Error("Jujian could not be verified on port 4318. Nothing was stopped.");
    }
    if (response.status !== 200 || response.data?.app !== "jujian") {
      throw new Error(conflictMessage);
    }
    return { running: true, url: serviceUrl };
  }

  async function applyStart() {
    let current = await status();
    if (current.running) return current;
    let child;
    try { child = launch(resolve(projectRoot)); }
    catch { throw new Error("Jujian could not start. Check that its local app is available."); }
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      current = await status();
      // If another verified instance won a bind race, reuse it rather than kill it.
      if (current.running) return current;
      if (child.hasFailed()) throw new Error("Jujian could not start. Check that its local app is available.");
      await wait(250);
    }
    throw new Error("Jujian did not become ready. Please retry shortly.");
  }

  function start() {
    const next = operation.catch(() => {}).then(applyStart);
    operation = next;
    return next;
  }

  return { status, start };
}

const service = createJujianService();
export const jujianStatus = service.status;
export const startJujian = service.start;
