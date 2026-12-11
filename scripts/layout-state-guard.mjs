import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { assertCoreDocument } from "./agenttempo-core/schema.mjs";

const stateDir = process.env.AGENTTEMPO_DATA_DIR?.trim()
  || join(homedir(), "Library", "Application Support", "AgentTempo", "state");
const corePath = join(stateDir, "core-v1.json");

// Live completion/read markers can change while code is being edited. These
// fields describe the user's project and session organization instead.
export function layoutState(core) {
  assertCoreDocument(core);
  return {
    workstreams: core.workstreams,
    timeline: core.timeline,
    memberships: core.memberships,
    hiddenThreads: core.attention.hiddenThreads,
    archivedThreads: core.attention.archivedThreads ?? {},
    overview: core.overview,
  };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

export function changedLayoutFields(before, after) {
  const left = layoutState(before);
  const right = layoutState(after);
  const changed = [];
  const visit = (path, a, b) => {
    if (JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))) return;
    if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) visit(`${path}.${key}`, a[key], b[key]);
      return;
    }
    changed.push(path);
  };
  visit("layout", left, right);
  return changed;
}

async function readCore(path = corePath) {
  return assertCoreDocument(JSON.parse(await readFile(path, "utf8")));
}

async function main() {
  const [action, checkpointPath] = process.argv.slice(2);
  if (action === "snapshot") {
    const core = await readCore();
    const directory = join(stateDir, "guard-snapshots");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, `layout-${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}.json`);
    await writeFile(path, `${JSON.stringify(core, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    console.log(`Saved revision ${core.revision}: ${path}`);
    return;
  }
  if (action === "verify" && checkpointPath) {
    const before = await readCore(checkpointPath);
    const after = await readCore();
    const changed = changedLayoutFields(before, after);
    if (changed.length > 0) {
      console.error(`Layout changed since revision ${before.revision} (current ${after.revision}):\n${changed.join("\n")}`);
      process.exitCode = 1;
    } else {
      console.log(`Layout unchanged since revision ${before.revision} (current ${after.revision}).`);
    }
    return;
  }
  throw new Error("Usage: node scripts/layout-state-guard.mjs snapshot | verify <checkpoint-path>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
