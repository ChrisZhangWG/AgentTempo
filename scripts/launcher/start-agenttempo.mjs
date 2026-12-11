#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const stateDirectory = join(homedir(), "Library", "Application Support", "AgentTempo");
const pidFile = join(stateDirectory, "dev-live.pid");
const logDirectory = join(homedir(), "Library", "Logs");
const logFile = join(logDirectory, "AgentTempo.log");
const webUrl = "http://127.0.0.1:3000/";
const adapterUrl = "http://127.0.0.1:4319/health";
const npmPath = join(dirname(process.execPath), "npm");
const loginService = `gui/${process.getuid()}/local.agenttempo`;
const codexExecutable = [
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
  "/Applications/ChatGPT.app/Contents/Resources/codex",
  "/Applications/Codex.app/Contents/Resources/codex",
  "/opt/homebrew/bin/codex",
  "/usr/local/bin/codex",
].find((candidate) => existsSync(candidate));

mkdirSync(stateDirectory, { recursive: true });
mkdirSync(logDirectory, { recursive: true });

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function isReachable(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function stopIncompleteInstance() {
  try {
    const pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
    if (Number.isInteger(pid) && pid > 1) process.kill(pid, "SIGTERM");
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (!(await isReachable(webUrl)) && !(await isReachable(adapterUrl))) break;
      await wait(150);
    }
  } catch {
    // A missing or stale PID file is safe to ignore.
  }
  rmSync(pidFile, { force: true });
}

async function startServices() {
  if (!codexExecutable) throw new Error("The Codex runtime could not be found in ChatGPT.app or Codex.app.");
  const logDescriptor = openSync(logFile, "a");
  const child = spawn(npmPath, ["run", "dev:live"], {
    cwd: projectRoot,
    detached: true,
    env: {
      ...process.env,
      CODEX_EXECUTABLE: codexExecutable,
      PATH: `${dirname(process.execPath)}:${dirname(codexExecutable)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    },
    stdio: ["ignore", logDescriptor, logDescriptor],
  });
  child.unref();
  closeSync(logDescriptor);
}

async function waitForServices() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await isReachable(webUrl) && await isReachable(adapterUrl)) return;
    await wait(500);
  }
  throw new Error(`AgentTempo did not start. Check ${logFile}`);
}

async function openAgentTempo() {
  const webReady = await isReachable(webUrl);
  const adapterReady = await isReachable(adapterUrl);
  if (!webReady || !adapterReady) {
    const managed = spawnSync("/bin/launchctl", ["print", loginService], { stdio: "ignore" }).status === 0;
    if (managed) {
      const started = spawnSync("/bin/launchctl", ["kickstart", loginService], { encoding: "utf8" });
      if (started.status !== 0) throw new Error(started.stderr?.trim() || "Unable to start AgentTempo.");
    } else {
      if (webReady !== adapterReady) await stopIncompleteInstance();
      await startServices();
    }
    await waitForServices();
  }

  if (process.argv.includes("--no-open")) return;
  // Open the ready service directly: the separate focus helper can fail when
  // Chrome's window or tab indexes change while it is searching them.
  const opener = spawn("/usr/bin/open", ["-a", "/Applications/Google Chrome.app", webUrl], { detached: true, stdio: "ignore" });
  opener.unref();
}

openAgentTempo().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
