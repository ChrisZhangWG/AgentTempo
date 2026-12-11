import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolveCodexExecutable } from "./codex-session-adapter.mjs";

/** A short-lived native protocol connection. No turns or model requests are sent. */
export async function withCodexAppServer(run, { executable = resolveCodexExecutable(), env = process.env, timeout = 30_000 } = {}) {
  const child = spawn(executable, ["app-server", "--listen", "stdio://"], { env, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const pending = new Map();
  let sequence = 0;
  const fail = (error) => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(error); }
    pending.clear();
  };
  child.on("error", fail);
  child.on("exit", () => fail(new Error("Codex connection closed")));
  child.stdin.on("error", fail);
  lines.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(message.error.message ?? "Codex request failed"));
    else waiter.resolve(message.result);
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Codex ${method} timed out`)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
  try {
    await request("initialize", {
      clientInfo: { name: "agenttempo", title: "AgentTempo", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(`${JSON.stringify({ method: "initialized", params: {} })}\n`);
    return await run(request);
  } finally {
    fail(new Error("Codex connection finished"));
    // EOF lets native rollout writers flush. Killing immediately after a reply
    // can discard a newly named chat whose file is still queued for creation.
    child.stdin.end();
    let timer;
    const graceful = await Promise.race([
      closed.then(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), 3_000); }),
    ]);
    clearTimeout(timer);
    if (!graceful) {
      child.kill("SIGTERM");
      await Promise.race([closed, new Promise((resolve) => { timer = setTimeout(resolve, 1_000); })]);
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
    }
    lines.close();
  }
}
