import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const statePath = join(homedir(), ".codex", ".codex-global-state.json");
const hosts = new Map();
export function normalizeRemotePath(value = "") {
  return value.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
}
export function remoteProjectRoot(hostId, path) {
  return `ssh://${encodeURIComponent(hostId)}/${normalizeRemotePath(path).toLowerCase()}`;
}
export function remoteProjectsFromState(state) {
  return (Array.isArray(state["remote-projects"]) ? state["remote-projects"] : [])
    .filter((p) => p.id && p.hostId && p.remotePath)
    .map((p) => ({ id: p.id, name: p.label || p.remotePath, hostId: p.hostId,
      remotePath: normalizeRemotePath(p.remotePath), root: remoteProjectRoot(p.hostId, p.remotePath),
      roots: [remoteProjectRoot(p.hostId, p.remotePath)] }));
}

// Runs via stdin on the SSH host. No installation, transcript copy, or database writes.
async function readRemoteMetadata() {
  const fs = await import("node:fs"), path = await import("node:path"), os = await import("node:os");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path.join(os.homedir(), ".codex", "state_5.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare(`SELECT id, name, title, preview, cwd, project_id, source, recency_at,
      rollout_path, attached_thread_parent_id FROM threads WHERE archived = 0 ORDER BY recency_at DESC`).all();
    for (const row of rows) {
      const events = [];
      try {
        const fd = fs.openSync(row.rollout_path, "r");
        try {
          const info = fs.fstatSync(fd), size = Math.min(info.size, 512 * 1024);
          const buffer = Buffer.alloc(size); fs.readSync(fd, buffer, 0, size, info.size - size);
          row.mtimeMs = info.mtimeMs;
          const lines = buffer.toString("utf8").split("\n");
          if (info.size > size) lines.shift();
          for (const line of lines) {
            let e; try { e = JSON.parse(line); } catch { continue; }
            const p = e.payload ?? {};
            if (e.type === "event_msg" && ["task_started", "task_complete"].includes(p.type)) events.push({ type: p.type, at: Date.parse(e.timestamp) });
            if (e.type === "response_item" && p.type === "message" && p.role === "user") events.push({ type: "user", at: Date.parse(e.timestamp) });
          }
        } finally { fs.closeSync(fd); }
      } catch { /* An unavailable transcript cannot establish a live status. */ }
      row.events = events; delete row.rollout_path;
    }
    process.stdout.write(JSON.stringify(rows));
  } finally { db.close(); }
}

export function readSSHMetadata(hostId) {
  const alias = hostId.startsWith("remote-ssh-discovered:") ? hostId.slice("remote-ssh-discovered:".length) : "";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(alias)) return Promise.reject(new Error("Unsupported SSH host configuration"));
  return new Promise((resolve, reject) => {
    const child = execFile("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "--", alias, "node", "-"],
      { timeout: 12_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(new Error(`SSH ${alias} unavailable (${error.killed ? "timeout" : error.code ?? "connection failed"})`));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`SSH ${alias} returned invalid metadata`)); }
      });
    child.stdin.on("error", () => {});
    child.stdin.end(`(${readRemoteMetadata.toString()})()`);
  });
}

export function remoteThreadsForProjects(rows, projects, state) {
  const assignments = state["thread-project-assignments"] ?? {};
  return rows.flatMap((row) => {
    if (row.attached_thread_parent_id) return [];
    let source = row.source; try { source = JSON.parse(source); } catch { /* Older plain source. */ }
    const sub = source?.subagent ?? source?.subAgent;
    if (sub?.other === "guardian" || sub?.thread_spawn || sub?.threadSpawn) return [];
    const assignment = assignments[row.id];
    const cwd = normalizeRemotePath(row.cwd ?? "").toLowerCase();
    const project = assignment
      ? projects.find((p) => assignment.projectKind === "remote" && assignment.projectId === p.id && (!assignment.hostId || assignment.hostId === p.hostId))
      : [...projects].sort((a, b) => b.remotePath.length - a.remotePath.length).find((p) => {
        const root = p.remotePath.toLowerCase(); return row.project_id === p.id || cwd === root || cwd.startsWith(`${root}/`);
      });
    if (!project) return [];
    const latest = (type) => Math.max(0, ...(row.events ?? []).filter((e) => e.type === type && Number.isFinite(e.at)).map((e) => e.at));
    const started = latest("task_started"), completed = latest("task_complete"), userAt = latest("user");
    const status = completed && completed >= Math.max(started, userAt) ? "completed"
      : started > completed && Date.now() - row.mtimeMs < 600_000 ? "running" : "stale";
    return [{ id: row.id, name: row.name || row.title || row.preview || "Untitled Codex thread",
      currentTask: row.preview || null, cwd: project.root, remoteCwd: normalizeRemotePath(row.cwd ?? ""),
      hostId: project.hostId, projectId: project.id, source, recencyAt: row.recency_at || 0,
      state: status, reason: status === "stale" ? "No recent remote lifecycle evidence" : `Remote rollout: ${status}`,
      latestTaskStartedAt: started, latestTaskCompletedAt: completed, latestUserMessageAt: latest("user"), evidence: ["ssh", "sqlite", "jsonl-tail"] }];
  });
}

export async function remoteCodexSnapshot({ state, readHost = readSSHMetadata, cache = hosts, now = Date.now() } = {}) {
  state ??= JSON.parse(await readFile(statePath, "utf8"));
  const projects = remoteProjectsFromState(state);
  const results = await Promise.all([...new Set(projects.map((p) => p.hostId))].map(async (hostId) => {
    let entry = cache.get(hostId);
    if (!entry || now - entry.at > 15_000) {
      if (!entry?.pending) {
        const previous = entry;
        entry = { ...entry, pending: readHost(hostId).then((rows) => ({ rows, at: now, ok: true }))
          .catch((error) => ({ rows: previous?.rows ?? [], at: now, ok: false, error: error.message })) };
        cache.set(hostId, entry);
      }
      entry = await entry.pending; cache.set(hostId, entry);
    }
    const threads = remoteThreadsForProjects(entry.rows, projects.filter((p) => p.hostId === hostId), state);
    return { hostId, ok: entry.ok, error: entry.error, threads: entry.ok ? threads : threads.map((t) => ({ ...t, state: "stale", reason: entry.error, remoteOffline: true })) };
  }));
  return { projects, threads: results.flatMap((r) => r.threads), sources: results.map(({ threads, ...r }) => ({ ...r, count: threads.length })) };
}
