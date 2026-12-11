import { access, mkdir, open, readFile, readdir, realpath, rename, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";
import { withCodexAppServer } from "../codex-app-client.mjs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const normalized = (value) => typeof value === "string" ? value.replace(/\/+$/, "") : "";
function creationError(message, status = 409) { return Object.assign(new Error(message), { status }); }

export async function workspaceAvailability(root) {
  if (root?.startsWith("ssh://")) return { available: false, label: "Create remote sessions in Codex" };
  if (!root || !isAbsolute(root)) return { available: false, label: "Project not connected" };
  try {
    if (!(await stat(root)).isDirectory()) return { available: false, label: "Folder unavailable" };
    await access(root, constants.R_OK | constants.X_OK);
    return { available: true, label: "Ready" };
  } catch {
    return { available: false, label: root.startsWith("/Volumes/") ? "Drive disconnected" : "Folder unavailable" };
  }
}

async function validateDirectory(root) {
  const status = await workspaceAvailability(root);
  if (!status.available) throw creationError(status.label, 422);
  return realpath(root);
}

/** A native metadata reply can precede asynchronous rollout creation. */
export async function waitForSessionFile(path, { inspect = stat, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeout = 15_000 } = {}) {
  if (!path) throw creationError("Codex has not saved the new session yet. Please retry.");
  const deadline = Date.now() + timeout;
  do {
    try { const file = await inspect(path); if (file.isFile() && file.size > 0) return; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (Date.now() >= deadline) break;
    await pause(100);
  } while (Date.now() <= deadline);
  throw creationError("Codex is still saving the new session. Please retry.", 503);
}

async function verifySavedSession(receipt, connect, { resume = false, history = false } = {}) {
  // A fresh process reads the actual saved rollout, not just its SQLite row.
  // Normal creation must not boot a second runtime (tools, skills, hooks) just
  // to prove an empty legacy history was saved. Resume is for crash recovery.
  return connect(async (request) => {
    const { thread } = await request(resume ? "thread/resume" : "thread/read", {
      threadId: receipt.threadId, ...(resume ? { excludeTurns: true } : history ? { includeTurns: true } : {}),
    });
    if (thread?.id !== receipt.threadId || thread.projectId !== receipt.projectId
      || await realpath(thread.cwd) !== await validateDirectory(receipt.root)) {
      throw creationError("Codex could not verify the saved session's project.");
    }
    return thread;
  });
}

/** Create a durable empty chat, without sending a message or choosing a model. */
export async function createNativeSession(target, remember, connect = withCodexAppServer) {
  const saved = await connect(async (request) => {
    const projects = [];
    let cursor;
    do {
      const page = await request("project/list", { ...(cursor ? { cursor } : {}) });
      projects.push(...(page.data ?? []));
      cursor = page.nextCursor;
    } while (cursor);
    const matching = projects.filter((p) => p.roots?.some((r) => normalized(r.path) === normalized(target.root)));
    const named = matching.filter((p) => p.name === target.title);
    const candidates = named.length ? named : matching;
    if (candidates.length !== 1) throw creationError("The Codex project is unavailable. No session was created.");
    const project = candidates[0];
    const root = await validateDirectory(target.root);
    // Recheck immediately before creation. Never send a fallback cwd or project.
    await remember({ phase: "starting" });
    // Blank drafts need a native rollout before their first user turn. Select
    // that supported history contract explicitly rather than inheriting the
    // account's paginated-history bootstrap behaviour.
    const { thread } = await request("thread/start", { cwd: target.root, projectId: project.id, ephemeral: false, historyMode: "legacy" });
    if (!uuid.test(thread?.id ?? "")) throw creationError("Codex did not return a session identity.");
    await remember({ threadId: thread.id, projectId: project.id, phase: "created" });
    if (thread.projectId !== project.id || await realpath(thread.cwd) !== root) {
      throw creationError("Codex did not keep the requested project. The session was not opened.");
    }
    // Native empty chats are otherwise only in memory. Naming materializes the
    // native rollout without injecting a fake message or starting a model turn.
    await request("thread/name/set", { threadId: thread.id, name: target.provisionalName });
    const verified = (await request("thread/read", { threadId: thread.id })).thread;
    if (verified?.id !== thread.id || verified.projectId !== project.id || await realpath(verified.cwd) !== root) {
      throw creationError("Codex could not verify the new session's project.");
    }
    return verified;
  });
  // Native shutdown drains queued persistence; verify the resulting file only
  // after that drain, then the service verifies it from a separate connection.
  await waitForSessionFile(saved.path);
  return saved;
}

/** Durable launch receipts make lost HTTP replies and double clicks safe. */
export class SessionCreationService {
  constructor({ store, rootDir = store.rootDir, create = createNativeSession, connect = withCodexAppServer }) {
    this.store = store;
    this.directory = join(rootDir, "session-launches");
    this.create = create;
    this.connect = connect;
    this.inflight = new Map();
    this.projectsInFlight = new Set();
    this.naming = false;
    this.unpublishedThreadIds = new Set();
    this.hiddenReceiptsLoaded = false;
  }
  trackUnpublished(receipt) {
    for (const id of receipt.supersededThreadIds ?? []) this.unpublishedThreadIds.add(id);
    if (receipt.threadId) {
      if (receipt.phase === "ready") this.unpublishedThreadIds.delete(receipt.threadId);
      else if (!receipt.linked) this.unpublishedThreadIds.add(receipt.threadId);
    }
  }
  async filterSnapshot(snapshot) {
    if (!this.hiddenReceiptsLoaded) {
      for (const file of await readdir(this.directory).catch(() => [])) {
        const id = file.endsWith(".json") ? file.slice(0, -5) : "";
        if (!uuid.test(id)) continue;
        const receipt = await this.read(id).catch(() => null);
        if (receipt) this.trackUnpublished(receipt);
      }
      this.hiddenReceiptsLoaded = true;
    }
    // Keep failed, never-published empty drafts out of the picker. Their native
    // metadata and the repair receipt remain intact for diagnosis; no chat is deleted.
    const threads = (snapshot.threads ?? []).filter((thread) => !this.unpublishedThreadIds.has(thread.id));
    return { ...snapshot, threads, counts: threads.reduce((counts, thread) => {
      counts[thread.state] = (counts[thread.state] ?? 0) + 1;
      return counts;
    }, {}) };
  }
  async save(id, receipt) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, `${id}.json`);
    const temporary = `${path}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "w", 0o600);
    try { await handle.writeFile(JSON.stringify(receipt)); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, path);
    const directory = await open(this.directory, "r");
    try { await directory.sync(); }
    catch (error) { if (!["EINVAL", "EPERM"].includes(error.code)) throw error; }
    finally { await directory.close(); }
    this.trackUnpublished(receipt);
  }
  async read(id) {
    try { return JSON.parse(await readFile(join(this.directory, `${id}.json`), "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  async availability() {
    const state = await this.store.read();
    return Object.fromEntries(await Promise.all(state.workstreams.items.map(async (project) => [
      project.id, await workspaceAvailability(state.workstreams.projectRoots[project.id]),
    ])));
  }
  launch(payload) {
    const { requestId, workstreamId, taskId = null } = payload;
    if (!uuid.test(requestId ?? "") || typeof workstreamId !== "string" || (taskId !== null && typeof taskId !== "string")) {
      return Promise.reject(creationError("Invalid session creation request", 400));
    }
    const fingerprint = JSON.stringify([workstreamId, taskId]);
    const existing = this.inflight.get(requestId);
    if (existing) return existing.fingerprint === fingerprint ? existing.promise : Promise.reject(creationError("Creation request changed"));
    const promise = this.run({ requestId, workstreamId, taskId }).finally(() => {
      this.inflight.delete(requestId);
    });
    this.inflight.set(requestId, { fingerprint, promise });
    return promise;
  }
  async run({ requestId, workstreamId, taskId }) {
    let receipt = await this.read(requestId);
    const state = await this.store.read();
    const workstream = state.workstreams.items.find((p) => p.id === workstreamId);
    const root = state.workstreams.projectRoots[workstreamId];
    if (!workstream || !root) throw creationError("Project not connected", 422);
    if (taskId && !state.timeline.tasks.some((t) => t.id === taskId && t.workstreamId === workstreamId)) {
      throw creationError("The selected task no longer exists");
    }
    if (receipt && (receipt.workstreamId !== workstreamId || receipt.taskId !== taskId || receipt.root !== root)) {
      throw creationError("The project changed during creation. No different project will be opened.");
    }
    if (receipt?.phase === "created" && receipt.threadId && receipt.projectId) {
      // Recover a crash after native persistence using its recorded identity,
      // never by looking for the next newest chat in a directory.
      try {
        await verifySavedSession(receipt, this.connect, { resume: true });
        receipt.phase = "ready";
      } catch (error) {
        // Prior versions could kill the writer before its first rollout. Only
        // replace this owned, unpublished, empty launch after native resume
        // explicitly confirms that there is no stored rollout to reopen.
        const missing = error.message === `no rollout found for thread id ${receipt.threadId}`;
        if (!missing || receipt.linked) throw creationError("Could not reopen the saved session. Please retry.", 503);
        const { thread } = await this.connect((request) => request("thread/read", { threadId: receipt.threadId }));
        if (thread.preview || thread.status?.type === "active" || thread.projectId !== receipt.projectId) {
          throw creationError("The session needs to finish saving. Please retry.", 503);
        }
        receipt.supersededThreadIds = [...(receipt.supersededThreadIds ?? []), receipt.threadId];
        delete receipt.threadId;
        delete receipt.projectId;
        receipt.phase = "preparing";
      }
      await this.save(requestId, receipt);
    }
    if (receipt && receipt.phase !== "ready" && receipt.phase !== "preparing") {
      const error = creationError("The previous creation could not be confirmed.");
      // An ambiguous start may never be replayed with this request ID.
      if (receipt.phase === "starting" && !receipt.threadId) error.code = "session_creation_needs_new_request";
      throw error;
    }
    if (!receipt || receipt.phase === "preparing") {
      await validateDirectory(root);
      if (this.projectsInFlight.has(workstreamId)) throw creationError("A session is already being created for this project.");
      this.projectsInFlight.add(workstreamId);
      try {
        receipt = { ...receipt, requestId, workstreamId, taskId, root, title: workstream.title, provisionalName: "New session", phase: "preparing", createdAt: receipt?.createdAt ?? Date.now() };
        await this.save(requestId, receipt);
        const started = performance.now();
        const thread = await this.create(receipt, async (patch) => {
          Object.assign(receipt, patch);
          await this.save(requestId, receipt);
        });
        const persisted = performance.now();
        await verifySavedSession({ ...receipt, threadId: thread.id, projectId: thread.projectId }, this.connect, { history: true });
        Object.assign(receipt, {
          threadId: thread.id, projectId: thread.projectId, phase: "ready",
          timingsMs: { nativeCreate: Math.round(persisted - started), savedHistoryCheck: Math.round(performance.now() - persisted) },
        });
        await this.save(requestId, receipt);
      } finally { this.projectsInFlight.delete(workstreamId); }
    }
    const canonicalRoot = await validateDirectory(root);
    // A retry reopens the same verified chat, never creates a replacement.
    if (receipt.linked) {
      const thread = await verifySavedSession(receipt, this.connect);
      if (thread?.projectId !== receipt.projectId || await realpath(thread.cwd) !== canonicalRoot) {
        throw creationError("The session's project has changed. No different session was opened.");
      }
    }
    const saved = receipt.linked ? await this.store.read()
      : await this.store.attachCreatedSession(workstreamId, receipt.threadId, { taskId, projectRoot: root });
    if (!receipt.linked) { receipt.linked = true; await this.save(requestId, receipt); }
    return { state: saved, threadId: receipt.threadId, projectId: receipt.projectId, url: `codex://threads/${receipt.threadId}` };
  }
  // Preserve normal readable titles after the first real message. If Codex or
  // the user already renamed it, leave that title alone. No generation is used.
  async refreshTitles(threads) {
    if (this.naming) return;
    this.naming = true;
    try {
      const files = await readdir(this.directory).catch(() => []);
      for (const file of files.filter((name) => name.endsWith(".json"))) {
        const id = file.slice(0, -5);
        if (!uuid.test(id)) continue;
        const receipt = await this.read(id);
        if (receipt.phase !== "ready" || receipt.titled) continue;
        const thread = threads.find((t) => t.id === receipt.threadId);
        const text = thread?.preview?.trim();
        if (!text) continue;
        if (thread.name === receipt.provisionalName) {
          const name = text.replace(/\s+/g, " ").slice(0, 72);
          await this.connect((request) => request("thread/name/set", { threadId: thread.id, name }));
        }
        receipt.titled = true;
        await this.save(id, receipt);
      }
    } finally { this.naming = false; }
  }
}
