import { request } from "node:http";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const serviceUrl = "http://127.0.0.1:8766";
const projectRoot = resolve(process.env.AGENTTEMPO_REPLYLOOP_ROOT
  || join(homedir(), "Documents", "codex projects", "New project", "english-practice"));
let operation = Promise.resolve();
const wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

function serviceRequest(path, method = "GET") {
  return new Promise((resolveRequest, reject) => {
    const pending = request(`${serviceUrl}${path}`, {
      method, agent: false, headers: { "X-Practice": "1", Connection: "close" },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (part) => {
        body += part;
        if (body.length > 100_000) pending.destroy(new Error("Unexpected ReplyLoop response."));
      });
      response.once("error", reject);
      response.once("end", () => {
        try { resolveRequest({ status: response.statusCode, data: JSON.parse(body) }); }
        catch { reject(new Error("ReplyLoop returned an invalid response.")); }
      });
    });
    pending.setTimeout(1500, () => pending.destroy(new Error("ReplyLoop is not responding.")));
    pending.once("error", reject);
    pending.end();
  });
}

export async function replyLoopStatus() {
  let response;
  try {
    response = await serviceRequest("/api/service");
  } catch (error) {
    if (error.code === "ECONNREFUSED") return { running: false };
    throw error;
  }
  const status = response.data;
  if (response.status !== 200 || status?.service !== "replyloop"
      || typeof status.root !== "string" || resolve(status.root) !== projectRoot) {
    throw new Error("Port 8766 is used by another service or an older ReplyLoop. Close that service first.");
  }
  return { running: true, busy: status.busy, stopping: status.stopping, url: serviceUrl };
}

export function changeReplyLoop(action) {
  const next = operation.catch(() => {}).then(() => applyAction(action));
  operation = next;
  return next;
}

async function applyAction(action) {
  let status = await replyLoopStatus();
  if (action === "start") {
    if (status.running && !status.stopping) return status;
    if (status.stopping) throw new Error("ReplyLoop is still stopping. Please retry shortly.");
    const logDirectory = join(homedir(), "Library", "Logs");
    mkdirSync(logDirectory, { recursive: true });
    const log = openSync(join(logDirectory, "ReplyLoop.log"), "a", 0o600);
    let failure = null;
    const child = spawn(process.env.AGENTTEMPO_REPLYLOOP_PYTHON || "/usr/bin/python3",
      [join(projectRoot, "server.py")], {
        cwd: projectRoot, detached: true, stdio: ["ignore", log, log],
      });
    child.once("error", (error) => { failure = error; });
    child.once("exit", (code) => { failure = new Error(`ReplyLoop exited (${code}). Check ~/Library/Logs/ReplyLoop.log.`); });
    child.unref();
    closeSync(log);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (failure) throw failure;
      status = await replyLoopStatus();
      if (status.running) return status;
      await wait(250);
    }
    throw new Error("ReplyLoop did not start. Check ~/Library/Logs/ReplyLoop.log.");
  }
  if (action !== "stop") throw new Error("Unknown ReplyLoop action.");
  if (!status.running) return status;
  const response = await serviceRequest("/api/service/stop", "POST");
  if (response.status !== 200) throw new Error(response.data.error || "ReplyLoop could not stop.");
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await wait(250);
    try { status = await replyLoopStatus(); }
    catch (error) {
      if (["ECONNRESET", "EPIPE"].includes(error.code)) continue;
      throw error;
    }
    if (!status.running) return status;
  }
  throw new Error("ReplyLoop is still stopping. Please retry shortly.");
}
