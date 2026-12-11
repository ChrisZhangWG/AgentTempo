import { existsSync } from "node:fs";
import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { normalizeCoreState } from "./normalize.mjs";
import { assertCoreDocument, CORE_FILE_NAME, createCoreState } from "./schema.mjs";

const dataRoot = process.env.AGENTTEMPO_DATA_DIR?.trim()
  || join(homedir(), "Library", "Application Support", "AgentTempo", "state");

async function fsyncDirectory(path) {
  let handle;
  try {
    handle = await open(path, "r");
    await handle.sync();
  } catch (error) {
    if (error?.code !== "EINVAL" && error?.code !== "EPERM") throw error;
  } finally {
    await handle?.close();
  }
}

async function writeAtomic(path, body) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, "w", 0o600);
    await handle.writeFile(body, "utf8");
    await handle.sync();
  } finally {
    await handle?.close();
  }
  try {
    await rename(temporary, path);
    await fsyncDirectory(dirname(path));
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalValue(value[key])]));
}

function durableCoreContent(state) {
  return {
    schemaVersion: state.schemaVersion,
    workstreams: state.workstreams,
    timeline: state.timeline,
    memberships: state.memberships,
    attention: state.attention,
    overview: state.overview,
    notifications: state.notifications,
    pendingSessionIntent: state.pendingSessionIntent,
  };
}

function hasSameCoreContent(left, right) {
  return JSON.stringify(canonicalValue(durableCoreContent(left)))
    === JSON.stringify(canonicalValue(durableCoreContent(right)));
}

function unlinkOverviewSession(state, workstreamId, threadId) {
  const pins = state.overview.pinnedSessionKeys;
  if (pins) {
    delete pins[`${workstreamId}:${threadId}`];
    if (!Object.keys(pins).length) delete state.overview.pinnedSessionKeys;
  }
  if (state.memberships.primaryAssignments[threadId] === workstreamId) delete state.memberships.primaryAssignments[threadId];
  const retained = (state.memberships.manual[threadId] ?? []).filter((id) => id !== workstreamId);
  if (retained.length) state.memberships.manual[threadId] = retained;
  else delete state.memberships.manual[threadId];
  state.timeline.tasks = state.timeline.tasks.map((task) => task.workstreamId === workstreamId
    ? { ...task, sessionIds: task.sessionIds.filter((id) => id !== threadId) }
    : task);
  const order = (state.overview.sessionOrderByWorkstream[workstreamId] ?? []).filter((id) => id !== threadId);
  if (order.length) state.overview.sessionOrderByWorkstream[workstreamId] = order;
  else delete state.overview.sessionOrderByWorkstream[workstreamId];
}

function hasProjectMembership(state, workstreamId, threadId) {
  return state.memberships.primaryAssignments[threadId] === workstreamId
    || (state.memberships.manual[threadId] ?? []).includes(workstreamId)
    || state.timeline.tasks.some((task) => task.workstreamId === workstreamId && task.sessionIds.includes(threadId));
}

function applyOverviewDismissals(state) {
  for (const [workstreamId, threadIds] of Object.entries(state.overview.dismissedThreads)) {
    const dismissed = new Set(threadIds);
    const retained = (state.overview.selectedThreads[workstreamId] ?? []).filter((id) => !dismissed.has(id));
    if (retained.length) state.overview.selectedThreads[workstreamId] = retained;
    else delete state.overview.selectedThreads[workstreamId];
  }
  return state;
}

export class CoreStore {
  #state = null;
  #loaded = false;
  #loading = null;
  #writeQueue = Promise.resolve();
  #backupLimit;
  #checkpointBuckets = new Set();
  #degraded = null;

  constructor({ rootDir = dataRoot, fileName = CORE_FILE_NAME, backupLimit = 10, now = () => new Date().toISOString() } = {}) {
    this.rootDir = rootDir;
    this.path = join(rootDir, fileName);
    this.backupDir = join(rootDir, "backups");
    this.checkpointDir = join(rootDir, "checkpoints");
    this.backupLimit = backupLimit;
    this.now = now;
  }

  async read() {
    await this.#load();
    return structuredClone(this.#state);
  }

  get degraded() {
    return this.#degraded && structuredClone(this.#degraded);
  }

  async replace(candidate, { expectedRevision, mutationId } = {}) {
    if (!mutationId || typeof mutationId !== "string" || mutationId.length > 160) {
      const error = new Error("A mutationId is required");
      error.code = "INVALID_MUTATION";
      throw error;
    }
    return this.#enqueue(async () => {
      await this.#load();
      if (!Number.isInteger(expectedRevision) || expectedRevision !== this.#state.revision) {
        const error = new Error("Core state has changed");
        error.code = "REVISION_CONFLICT";
        error.current = structuredClone(this.#state);
        throw error;
      }
      assertCoreDocument(candidate);
      const next = normalizeCoreState(candidate, { now: this.now() });
      // Pages loaded before the cabinet existed cannot express a cabinet edit.
      // New pages send an explicit array (including [] when returning the last folder).
      if (!Array.isArray(candidate.overview.cabinetWorkstreamIds) && this.#state.overview.cabinetWorkstreamIds) {
        next.overview.cabinetWorkstreamIds = [...this.#state.overview.cabinetWorkstreamIds];
      }
      if (!Object.hasOwn(candidate.overview, "pinnedSessionKeys") && this.#state.overview.pinnedSessionKeys) {
        next.overview.pinnedSessionKeys = { ...this.#state.overview.pinnedSessionKeys };
      }
      if (!Object.hasOwn(candidate.attention, "archivedThreads") && this.#state.attention.archivedThreads) {
        next.attention.archivedThreads = { ...this.#state.attention.archivedThreads };
      }
      // A background snapshot (including one from an older browser page) must
      // never clear a manual removal. Only the explicit dismissal route can.
      for (const [workstreamId, threadIds] of Object.entries(this.#state.overview.dismissedThreads)) {
        next.overview.dismissedThreads[workstreamId] = [...new Set([
          ...(next.overview.dismissedThreads[workstreamId] ?? []), ...threadIds,
        ])];
        for (const threadId of threadIds) {
          // Preserve older display-only dismissals, but never resurrect a
          // membership which the user's newer Unlink action already removed.
          if (!hasProjectMembership(this.#state, workstreamId, threadId)) unlinkOverviewSession(next, workstreamId, threadId);
        }
      }
      applyOverviewDismissals(next);
      next.createdAt = this.#state.createdAt;
      if (hasSameCoreContent(this.#state, next)) return structuredClone(this.#state);
      next.revision = this.#state.revision + 1;
      next.updatedAt = this.now();
      await this.#persist(next, { backup: true });
      this.#state = next;
      return structuredClone(next);
    });
  }

  /**
   * Persist one Overview-card dismissal as a small, atomic mutation. This is
   * deliberately server-side so a browser closing immediately after a click
   * does not have to upload the entire Core document first.
   */
  async setOverviewDismissal(workstreamId, threadId, { dismissed, showOnBoard = false, mutationId } = {}) {
    if (!mutationId || typeof mutationId !== "string" || mutationId.length > 160) {
      const error = new Error("A mutationId is required");
      error.code = "INVALID_MUTATION";
      throw error;
    }
    if (typeof workstreamId !== "string" || !workstreamId.trim() || typeof threadId !== "string" || !threadId.trim()) {
      const error = new Error("A workstreamId and threadId are required");
      error.code = "INVALID_MUTATION";
      throw error;
    }
    return this.#enqueue(async () => {
      await this.#load();
      if (showOnBoard && (dismissed || !this.#state.workstreams.items.some((project) => project.id === workstreamId))) {
        throw Object.assign(new Error("Project is unavailable"), { code: "INVALID_MUTATION" });
      }
      const next = structuredClone(this.#state);
      const current = next.overview.dismissedThreads[workstreamId] ?? [];
      const withoutThread = current.filter((id) => id !== threadId);
      const replacement = dismissed ? [...withoutThread, threadId] : withoutThread;
      if (replacement.length > 0) next.overview.dismissedThreads[workstreamId] = replacement;
      else delete next.overview.dismissedThreads[workstreamId];
      if (dismissed) {
        unlinkOverviewSession(next, workstreamId, threadId);
        applyOverviewDismissals(next);
      }
      if (showOnBoard) {
        next.memberships.manual[threadId] = [...new Set([...(next.memberships.manual[threadId] ?? []), workstreamId])];
        next.overview.selectedThreads[workstreamId] = [...new Set([...(next.overview.selectedThreads[workstreamId] ?? []), threadId])];
        next.overview.sessionOrderByWorkstream[workstreamId] = [...new Set([...(next.overview.sessionOrderByWorkstream[workstreamId] ?? []), threadId])];
        delete next.attention.hiddenThreads[threadId];
      }
      if (hasSameCoreContent(this.#state, next)) return structuredClone(this.#state);
      next.revision = this.#state.revision + 1;
      next.updatedAt = this.now();
      await this.#persist(next, { backup: true });
      this.#state = next;
      return structuredClone(next);
    });
  }

  /** Move one project placement atomically; a reload cannot leave two copies. */
  async moveSession(threadId, sourceId, targetId, { mutationId } = {}) {
    if (!mutationId || typeof mutationId !== "string" || mutationId.length > 160
      || ![threadId, sourceId, targetId].every((id) => typeof id === "string" && id.trim())) {
      throw Object.assign(new Error("Invalid session move"), { code: "INVALID_MUTATION" });
    }
    return this.#enqueue(async () => {
      await this.#load();
      if (sourceId === targetId) return structuredClone(this.#state);
      if (![sourceId, targetId].every((id) => this.#state.workstreams.items.some((p) => p.id === id))) {
        throw Object.assign(new Error("Project no longer available"), { code: "INVALID_MUTATION" });
      }
      // Retrying an already committed move is harmless. A stale drag cannot
      // resurrect a session which has since moved somewhere else.
      if (!hasProjectMembership(this.#state, sourceId, threadId)) {
        if (hasProjectMembership(this.#state, targetId, threadId)) return structuredClone(this.#state);
        throw Object.assign(new Error("Session placement changed; please try again"), { code: "INVALID_MUTATION" });
      }
      const next = structuredClone(this.#state);
      unlinkOverviewSession(next, sourceId, threadId);
      next.overview.dismissedThreads[sourceId] = [...new Set([...(next.overview.dismissedThreads[sourceId] ?? []), threadId])];
      next.memberships.primaryAssignments[threadId] = targetId;
      next.memberships.manual[threadId] = [...new Set([...(next.memberships.manual[threadId] ?? []), targetId])];
      next.overview.dismissedThreads[targetId] = (next.overview.dismissedThreads[targetId] ?? []).filter((id) => id !== threadId);
      if (!next.overview.dismissedThreads[targetId].length) delete next.overview.dismissedThreads[targetId];
      next.overview.selectedThreads[targetId] = [...new Set([...(next.overview.selectedThreads[targetId] ?? []), threadId])];
      next.overview.sessionOrderByWorkstream[targetId] = [...new Set([...(next.overview.sessionOrderByWorkstream[targetId] ?? []), threadId])];
      applyOverviewDismissals(next);
      next.revision++;
      next.updatedAt = this.now();
      await this.#persist(next, { backup: true });
      this.#state = next;
      return structuredClone(next);
    });
  }

  /**
   * Persist one Session read marker independently from the rest of the UI.
   * When a completed Session is marked read, advance its completion cursor too
   * so the same completed turn cannot be announced again after a reload.
   */
  async setThreadUnread(threadId, { unread, unreadSince, completedAt, mutationId } = {}) {
    if (!mutationId || typeof mutationId !== "string" || mutationId.length > 160) {
      const error = new Error("A mutationId is required");
      error.code = "INVALID_MUTATION";
      throw error;
    }
    if (typeof threadId !== "string" || !threadId.trim()) {
      const error = new Error("A threadId is required");
      error.code = "INVALID_MUTATION";
      throw error;
    }
    return this.#enqueue(async () => {
      await this.#load();
      const next = structuredClone(this.#state);
      if (unread) {
        const timestamp = Number.isFinite(unreadSince) && unreadSince > 0 ? unreadSince : Date.now();
        next.attention.unreadSince[threadId] = timestamp;
      } else {
        delete next.attention.unreadSince[threadId];
        if (Number.isFinite(completedAt) && completedAt > (next.attention.completionCursors[threadId] ?? 0)) {
          next.attention.completionCursors[threadId] = completedAt;
        }
      }
      if (hasSameCoreContent(this.#state, next)) return structuredClone(this.#state);
      next.revision = this.#state.revision + 1;
      next.updatedAt = this.now();
      await this.#persist(next, { backup: true });
      this.#state = next;
      return structuredClone(next);
    });
  }

  /** Link the exact native creation result in the same serialized write queue. */
  async attachCreatedSession(workstreamId, threadId, { taskId = null, projectRoot } = {}) {
    return this.#enqueue(async () => {
      await this.#load();
      if (!this.#state.workstreams.items.some((p) => p.id === workstreamId)
        || this.#state.workstreams.projectRoots[workstreamId] !== projectRoot) {
        throw new Error("Project changed during session creation");
      }
      if (taskId && !this.#state.timeline.tasks.some((t) => t.id === taskId && t.workstreamId === workstreamId)) {
        throw new Error("Task changed during session creation");
      }
      const next = structuredClone(this.#state);
      next.memberships.primaryAssignments[threadId] = workstreamId;
      next.memberships.manual[threadId] = [...new Set([...(next.memberships.manual[threadId] ?? []), workstreamId])];
      next.overview.selectedThreads[workstreamId] = [...new Set([...(next.overview.selectedThreads[workstreamId] ?? []), threadId])];
      next.overview.sessionOrderByWorkstream[workstreamId] = [...new Set([...(next.overview.sessionOrderByWorkstream[workstreamId] ?? []), threadId])];
      next.overview.dismissedThreads[workstreamId] = (next.overview.dismissedThreads[workstreamId] ?? []).filter((id) => id !== threadId);
      delete next.attention.hiddenThreads[threadId];
      if (taskId) {
        const task = next.timeline.tasks.find((t) => t.id === taskId);
        task.sessionIds = [...new Set([...task.sessionIds, threadId])];
      }
      if (hasSameCoreContent(this.#state, next)) return structuredClone(this.#state);
      next.revision = this.#state.revision + 1;
      next.updatedAt = this.now();
      await this.#persist(next, { backup: true });
      this.#state = next;
      return structuredClone(next);
    });
  }

  async migrate(payload, { sourceHash } = {}) {
    return this.#enqueue(async () => {
      await this.#load();
      if (this.#state.migration?.sourceHash === sourceHash) return { state: structuredClone(this.#state), imported: false, reason: "already-migrated" };
      if (this.#state.migration || this.#state.revision > 0) return { state: structuredClone(this.#state), imported: false, reason: "core-exists" };
      assertCoreDocument(payload);
      const next = normalizeCoreState(payload, { now: this.now(), preserveRevision: false });
      next.createdAt = this.#state.createdAt;
      next.updatedAt = this.now();
      next.revision = 1;
      await this.#persist(next, { backup: true });
      this.#state = next;
      return { state: structuredClone(next), imported: true, reason: "imported" };
    });
  }

  async archiveMigrationSource(sourceHash, source) {
    if (!sourceHash || typeof source !== "string") return;
    const sourceDir = join(this.rootDir, "migration-sources");
    await mkdir(sourceDir, { recursive: true, mode: 0o700 });
    const path = join(sourceDir, `local-storage-v1.${sourceHash}.json`);
    if (!existsSync(path)) await writeAtomic(path, source);
  }

  async #load() {
    if (this.#loaded) return;
    if (!this.#loading) this.#loading = this.#loadOnce().finally(() => { this.#loading = null; });
    return this.#loading;
  }

  async #loadOnce() {
    await mkdir(this.rootDir, { recursive: true, mode: 0o700 });
    if (!existsSync(this.path)) {
      this.#state = createCoreState(this.now());
      await this.#persist(this.#state, { backup: false });
      this.#loaded = true;
      return;
    }
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8"));
      assertCoreDocument(parsed);
      this.#state = normalizeCoreState(parsed, { now: this.now() });
      this.#loaded = true;
    } catch (error) {
      const recovered = await this.#recoverFromBackup();
      if (recovered) {
        // Keep the unreadable file for inspection before repairing the active
        // document. Recovery never erases the only evidence of a failure.
        await writeAtomic(join(this.rootDir, `unreadable-core-v1.${Date.now()}.json`), await readFile(this.path, "utf8"));
        this.#state = recovered.state;
        this.#degraded = {
          mode: "recovered-from-backup",
          backup: recovered.path,
          reason: error instanceof Error ? error.message : String(error),
        };
        await this.#persist(this.#state, { backup: true });
        this.#loaded = true;
        return;
      }
      const corruption = new Error(`Core state could not be read and no valid backup is available: ${error instanceof Error ? error.message : String(error)}`);
      corruption.code = "CORE_CORRUPT";
      corruption.readOnly = true;
      throw corruption;
    }
  }

  async #recoverFromBackup() {
    const candidates = [];
    for (const directory of [this.backupDir, this.checkpointDir]) {
      if (!existsSync(directory)) continue;
      for (const entry of await readdir(directory)) {
        if (!entry.endsWith(".json") || !(entry.startsWith("core-v1.") || /^(hourly|daily)-/.test(entry))) continue;
        const backupPath = join(directory, entry);
        try {
          const parsed = JSON.parse(await readFile(backupPath, "utf8"));
          assertCoreDocument(parsed);
          candidates.push({ path: backupPath, state: normalizeCoreState(parsed, { now: this.now() }) });
        } catch {
          // Invalid files stay untouched for inspection; try older history.
        }
      }
    }
    candidates.sort((a, b) => b.state.updatedAt.localeCompare(a.state.updatedAt) || b.state.revision - a.state.revision);
    return candidates[0] ?? null;
  }

  async #persist(next, { backup }) {
    if (backup && existsSync(this.path)) await this.#backupCurrent();
    await writeAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`);
  }

  async #backupCurrent() {
    const source = await readFile(this.path, "utf8");
    try { assertCoreDocument(JSON.parse(source)); } catch { return; }
    await this.#checkpoint(source);
    await mkdir(this.backupDir, { recursive: true, mode: 0o700 });
    const target = join(this.backupDir, `core-v1.${String(Date.now())}.${this.#state?.revision ?? 0}.json`);
    await writeAtomic(target, source);
    const paths = (await readdir(this.backupDir)).filter((entry) => entry.startsWith("core-v1.")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    await Promise.all(paths.slice(0, Math.max(0, paths.length - this.backupLimit)).map((entry) => unlink(join(this.backupDir, entry))));
  }

  async #checkpoint(source) {
    // Rapid changes must not consume every recovery point. Keep the first
    // valid state before an edit in each hour/day as well as recent revisions.
    const timestamp = this.now();
    await mkdir(this.checkpointDir, { recursive: true, mode: 0o700 });
    for (const [prefix, bucket, limit] of [
      ["hourly", timestamp.slice(0, 13).replace(/:/g, "-"), 24],
      ["daily", timestamp.slice(0, 10), 14],
    ]) {
      const name = `${prefix}-${bucket}.json`;
      if (this.#checkpointBuckets.has(name)) continue;
      const target = join(this.checkpointDir, name);
      if (!existsSync(target)) await writeAtomic(target, source);
      const entries = (await readdir(this.checkpointDir)).filter((name) => name.startsWith(`${prefix}-`) && name.endsWith(".json")).sort();
      await Promise.all(entries.slice(0, Math.max(0, entries.length - limit)).map((name) => unlink(join(this.checkpointDir, name))));
      this.#checkpointBuckets.add(name);
    }
  }

  #enqueue(operation) {
    const result = this.#writeQueue.then(operation, operation);
    this.#writeQueue = result.catch(() => {});
    return result;
  }
}
