#!/usr/bin/env node

import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const stateDirectory = join(homedir(), "Library", "Application Support", "AgentTempo");
const pidFile = join(stateDirectory, "dev-live.pid");
mkdirSync(stateDirectory, { recursive: true });
writeFileSync(pidFile, `${process.pid}\n`);

process.env.AGENTTEMPO_DATA_DIR = join(stateDirectory, "state");
process.env.HWM_ADAPTER_PORT = "4319";

const children = [
  spawn(process.execPath, ["--watch", "scripts/codex-session-server.mjs"], { stdio: "inherit" }),
  spawn("npm", ["run", "dev"], { stdio: "inherit" }),
];

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  rmSync(pidFile, { force: true });
  setTimeout(() => process.exit(code), 250).unref();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stop(0));
}

for (const child of children) {
  child.on("exit", (code, signal) => {
    if (stopping) return;
    if (code !== 0) process.stderr.write(`Local live process exited unexpectedly (${signal ?? code}).\n`);
    stop(code ?? 0);
  });
}

process.on("exit", () => rmSync(pidFile, { force: true }));
