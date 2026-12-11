import { remoteCodexSnapshot } from "./remote-codex.mjs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { inspectRolloutCached, isInternalAgentSession, mapWithConcurrency } from "../codex-session-adapter.mjs";

/** Read the native project catalogue without changing Codex or AgentTempo state. */
export async function codexProjectSessions(projectId, {
  statePath = join(homedir(), ".codex", ".codex-global-state.json"),
  databasePath = join(homedir(), ".codex", "state_5.sqlite"),
} = {}) {
  const state = JSON.parse(await readFile(statePath, "utf8"));
  if (state["remote-projects"]?.some((project) => project.id === projectId)) {
    const snapshot = await remoteCodexSnapshot({ state });
    const project = snapshot.projects.find((p) => p.id === projectId);
    const source = snapshot.sources.find((s) => s.hostId === project.hostId);
    if (!source?.ok) throw new Error(source?.error ?? "Remote host unavailable");
    return snapshot.threads.filter((thread) => thread.projectId === projectId);
  }
  const project = state["local-projects"]?.[projectId];
  if (!project) throw new Error("Codex project is unavailable");
  const roots = (project.rootPaths ?? []).map((root) => root.replace(/\/+$/, "")).filter(Boolean);
  const assignments = state["thread-project-assignments"] ?? {};
  const assignedIds = Object.entries(assignments).flatMap(([id, assignment]) =>
    assignment?.projectKind === "local" && assignment.projectId === projectId ? [id] : []);
  const placeholders = assignedIds.map(() => "?").join(",") || "NULL";
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    // SQLite can use a different ID for the same local project. Require both
    // the project name and its workspace root before accepting an alias.
    const rows = database.prepare(`SELECT t.id, t.name, t.title, t.preview, t.cwd, t.project_id, t.source,
      t.recency_at, t.attached_thread_parent_id, t.rollout_path FROM threads AS t
      WHERE t.archived = 0 AND (t.project_id = ? OR t.id IN (${placeholders})
        OR t.project_id IN (SELECT id FROM projects WHERE name = ?))`).all(projectId, ...assignedIds, project.name ?? null);
    const visibleRows = rows.filter((row) => {
      const assignment = assignments[row.id];
      if (assignment && (assignment.projectKind !== "local" || assignment.projectId !== projectId)) return false;
      if (!assignment && row.project_id !== projectId
          && (state["local-projects"][row.project_id] || !roots.some((root) => row.cwd === root || row.cwd?.startsWith(`${root}/`)))) return false;
      if (row.attached_thread_parent_id) return false;
      let source = row.source;
      try { source = JSON.parse(source); } catch { /* Older records use a plain source string. */ }
      return !isInternalAgentSession({ source });
    });
    return mapWithConcurrency(visibleRows, 4, async (row) => {
      let latestMessageAt = 0;
      if (row.rollout_path) {
        try {
          const { mtimeMs, size } = await stat(row.rollout_path);
          ({ latestMessageAt } = await inspectRolloutCached({ path: row.rollout_path, mtimeMs, size }));
        } catch {
          // Codex recency remains available when the rollout cannot be read.
        }
      }
      return {
        id: row.id,
        name: row.name || row.title || row.preview || "Untitled Codex thread",
        currentTask: row.preview || null,
        cwd: row.cwd || null,
        projectId,
        latestMessageAt,
        recencyAt: row.recency_at || 0,
        state: "stale",
        reason: "Thread is stored but not loaded in this App Server",
      };
    });
  } finally {
    database.close();
  }
}
