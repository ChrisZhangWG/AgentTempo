export type CoreState = {
  schemaVersion: 1;
  revision: number;
  createdAt: string;
  updatedAt: string;
  migration: { source: string; sourceHash: string; completedAt: string } | null;
  workstreams: { items: Array<{ id: string; title: string; subtitle: string }>; hiddenIds: string[]; projectRoots: Record<string, string> };
  timeline: { tasks: Array<{ id: string; workstreamId: string; title: string; completed: boolean; sessionIds: string[] }> };
  memberships: { primaryAssignments: Record<string, string>; manual: Record<string, string[]> };
  attention: { unreadSince: Record<string, number>; completionCursors: Record<string, number>; hiddenThreads: Record<string, boolean>; archivedThreads?: Record<string, true>; autoRouteKnownThreadIds: string[] };
  overview: {
    pinnedWorkstreamIds: string[];
    selectedThreads: Record<string, string[]>;
    dismissedThreads: Record<string, string[]>;
    projectOrderIds: string[];
    shelfPinnedWorkstreamIds?: string[];
    cabinetWorkstreamIds?: string[];
    hiddenWorkstreamIds: string[];
    projectLanes: Record<string, "focus" | "on-deck">;
    pinnedSessionKeys?: Record<string, true>;
    sessionOrderByWorkstream: Record<string, string[]>; sessionSortByWorkstream?: Record<string, "custom">;
    projectRailHidden: boolean;
    sessionRailHidden: boolean;
  };
  notifications: { mode: "quiet" | "balanced" | "immediate"; volume: number; sentMessageSound: boolean };
  pendingSessionIntent: unknown | null;
};

export class CoreConflictError extends Error {
  current: CoreState;

  constructor(current: CoreState) {
    super("AgentTempo data changed in another window");
    this.name = "CoreConflictError";
    this.current = current;
  }
}

export class SessionCreationNeedsNewRequest extends Error {}

export class AgentTempoCoreClient {
  private writeToken = "";
  recoveredFromBackup = false;
  private readonly baseUrl: string;

  constructor(baseUrl = "http://127.0.0.1:4319/api/v1/core") {
    this.baseUrl = baseUrl;
  }

  async getState(signal?: AbortSignal) {
    const response = await fetch(`${this.baseUrl}/state`, { cache: "no-store", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Core returned ${response.status}`);
    const payload = await response.json() as { state: CoreState; writeToken?: string; degraded?: { mode?: string } };
    this.writeToken = payload.writeToken ?? "";
    this.recoveredFromBackup = payload.degraded?.mode === "recovered-from-backup";
    return payload.state;
  }

  async importLegacy(legacy: Record<string, string | null>, signal?: AbortSignal) {
    const response = await fetch(`${this.baseUrl}/migrations/local-storage`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AgentTempo-Core-Token": this.writeToken },
      body: JSON.stringify({ legacy }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Core migration returned ${response.status}`);
    return response.json() as Promise<{ state: CoreState; imported: boolean; reason: string }>;
  }

  async replace(state: CoreState, mutationId: string, signal?: AbortSignal) {
    const response = await fetch(`${this.baseUrl}/state`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Match": `"core-${state.revision}"`,
        "X-AgentTempo-Core-Token": this.writeToken,
      },
      body: JSON.stringify({ state, mutationId }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    });
    // The local adapter rotates its capability on restart. Refresh it once;
    // the next attempt still uses revision checking, never a blind overwrite.
    if (response.status === 403) await this.getState(signal);
    const payload = await response.json() as { state?: CoreState; error?: string };
    if (response.status === 409 && payload.state) throw new CoreConflictError(payload.state);
    if (!response.ok || !payload.state) throw new Error(payload.error ?? `Core returned ${response.status}`);
    return payload.state;
  }

  async setOverviewDismissal(workstreamId: string, threadId: string, dismissed: boolean, showOnBoard = false) {
    const mutationId = crypto.randomUUID();
    const send = () => fetch(`${this.baseUrl}/overview-dismissals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AgentTempo-Core-Token": this.writeToken },
      // This compact mutation continues during page shutdown. A full Core
      // document is currently larger than the browser keepalive limit.
      keepalive: true,
      body: JSON.stringify({ workstreamId, threadId, dismissed, showOnBoard, mutationId }),
    });
    let response = await send();
    if (response.status === 403) { await this.getState(); response = await send(); }
    const payload = await response.json() as { state?: CoreState; error?: string };
    if (!response.ok || !payload.state) throw new Error(payload.error ?? `Core returned ${response.status}`);
    return payload.state;
  }

  async moveSession(threadId: string, sourceId: string, targetId: string) {
    const send = () => fetch(`${this.baseUrl}/session-moves`, {
      method: "POST", keepalive: true,
      headers: { "Content-Type": "application/json", "X-AgentTempo-Core-Token": this.writeToken },
      body: JSON.stringify({ threadId, sourceId, targetId, mutationId: crypto.randomUUID() }),
    });
    let response = await send();
    if (response.status === 403) { await this.getState(); response = await send(); }
    const payload = await response.json() as { state?: CoreState; error?: string };
    if (!response.ok || !payload.state) throw new Error(payload.error ?? "Could not move the session");
    return payload.state;
  }

  async setThreadUnread(threadId: string, unread: boolean, unreadSince?: number, completedAt?: number) {
    const response = await fetch(`${this.baseUrl}/thread-read-state`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AgentTempo-Core-Token": this.writeToken },
      keepalive: true,
      body: JSON.stringify({ threadId, unread, unreadSince, completedAt, mutationId: crypto.randomUUID() }),
    });
    const payload = await response.json() as { state?: CoreState; error?: string };
    if (!response.ok || !payload.state) throw new Error(payload.error ?? `Core returned ${response.status}`);
    return payload.state;
  }

  async projectAvailability() {
    const response = await fetch(`${this.baseUrl}/project-availability`, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error("Project availability unavailable");
    return (await response.json()).projects as Record<string, { available: boolean; label: string }>;
  }

  async createSession(workstreamId: string, taskId: string | null, requestId: string) {
    const send = () => fetch(`${this.baseUrl}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AgentTempo-Core-Token": this.writeToken },
      body: JSON.stringify({ workstreamId, taskId, requestId }),
      signal: AbortSignal.timeout(90_000),
    });
    let response = await send();
    if (response.status === 403) { await this.getState(); response = await send(); }
    const payload = await response.json();
    if (!response.ok) {
      const message = payload.error ?? "Could not create the session";
      if (payload.code === "session_creation_needs_new_request") throw new SessionCreationNeedsNewRequest(message);
      throw new Error(message);
    }
    return payload as { state: CoreState; threadId: string; projectId: string; url: string; opened: boolean };
  }
}

type PendingWrite = { base: CoreState; desired: CoreState };
type PendingMutation = {
  run: () => Promise<CoreState>;
  resolve: (state: CoreState) => void;
  reject: (error: unknown) => void;
};

// Core snapshots are plain JSON. Compare them in place, short-circuiting
// shared branches instead of sorting, cloning and serializing two whole boards.
// Object properties with undefined values are omitted on the wire.
export function sameJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length
      && a.every((entry, index) => sameJSON(entry ?? null, b[index] ?? null));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  for (const key in a) {
    if (Object.hasOwn(a, key) && !sameJSON(a[key], Object.hasOwn(b, key) ? b[key] : undefined)) return false;
  }
  for (const key in b) {
    if (Object.hasOwn(b, key) && !Object.hasOwn(a, key) && b[key] !== undefined) return false;
  }
  return true;
}

function durableCoreContent(state: CoreState) {
  const overview = {...state.overview};
  // The server omits an empty optional list; explicit [] still expresses a clear on write.
  if (!overview.cabinetWorkstreamIds?.length) delete overview.cabinetWorkstreamIds;
  if (!Object.keys(overview.pinnedSessionKeys ?? {}).length) delete overview.pinnedSessionKeys;
  const attention = { ...state.attention };
  if (!Object.keys(attention.archivedThreads ?? {}).length) delete attention.archivedThreads;
  return {
    schemaVersion: state.schemaVersion,
    workstreams: state.workstreams,
    timeline: state.timeline,
    memberships: state.memberships,
    attention,
    overview,
    notifications: state.notifications,
    pendingSessionIntent: state.pendingSessionIntent,
  };
}

export function hasSameCoreContent(left: CoreState, right: CoreState) {
  return left === right || sameJSON(durableCoreContent(left), durableCoreContent(right));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Apply only this tab's changes to a newer server document. */
export function rebaseCoreSnapshot(base: CoreState, desired: CoreState, server: CoreState): CoreState {
  const merge = (baseValue: unknown, desiredValue: unknown, serverValue: unknown): unknown => {
    if (sameJSON(baseValue, desiredValue)) return structuredClone(serverValue);
    if (isRecord(baseValue) && isRecord(desiredValue) && isRecord(serverValue)) {
      const output: Record<string, unknown> = { ...serverValue };
      for (const key of new Set([...Object.keys(baseValue), ...Object.keys(desiredValue)])) {
        // Optional cabinet membership needs the same per-item merge as existing arrays,
        // including its first insertion and removal of the last local member.
        if (key === "cabinetWorkstreamIds") {
          if (!(key in desiredValue)) continue;
          const merged = merge(baseValue[key] ?? [], desiredValue[key] ?? [], serverValue[key] ?? []) as string[];
          output[key] = merged;
          continue;
        }
        if (key === "pinnedSessionKeys" || key === "archivedThreads") {
          if (!(key in desiredValue)) continue;
          output[key] = merge(baseValue[key] ?? {}, desiredValue[key] ?? {}, serverValue[key] ?? {});
          continue;
        }
        // An omitted map entry is a deletion, not an unchanged server value.
        if (!(key in desiredValue)) delete output[key];
        else output[key] = merge(baseValue[key], desiredValue[key], serverValue[key]);
      }
      return output;
    }
    if (Array.isArray(baseValue) && Array.isArray(desiredValue) && Array.isArray(serverValue)) {
      const keyOf = (value: unknown): string | null => typeof value === "string" ? value
        : isRecord(value) && typeof value.id === "string" ? value.id : null;
      if ([...baseValue, ...desiredValue, ...serverValue].every((value) => keyOf(value) !== null)) {
        const baseById = new Map(baseValue.map((value) => [keyOf(value), value]));
        const desiredById = new Map(desiredValue.map((value) => [keyOf(value), value]));
        const serverById = new Map(serverValue.map((value) => [keyOf(value), value]));
        // Preserve remote insertions. Respect remote deletions when the local
        // item was unchanged. A deliberate local reorder wins order conflicts.
        const order = [...desiredValue.map(keyOf), ...serverValue.map(keyOf).filter((id) => !baseById.has(id) && !desiredById.has(id))];
        return order.filter((id) => !(baseById.has(id) && !serverById.has(id)
          && sameJSON(baseById.get(id), desiredById.get(id))))
          .map((id) => desiredById.has(id) ? merge(baseById.get(id), desiredById.get(id), serverById.get(id)) : structuredClone(serverById.get(id)));
      }
    }
    return structuredClone(desiredValue);
  };
  const rebased = merge(base, desired, server) as CoreState;
  return {
    ...rebased,
    schemaVersion: 1,
    revision: server.revision,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
    migration: server.migration,
  };
}

/** Ordered writes with field-level rebasing and bounded, observable retries. */
export type SaveStatus = "saved" | "saving" | "error";

export class CoreStateWriter {
  private pending: PendingWrite | null = null;
  private inFlight: PendingWrite | null = null;
  private mutations: PendingMutation[] = [];
  private flushing = false;
  private latest: CoreState | null = null;
  private rendered: CoreState | null = null;
  private running: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private disposed = false;
  private readonly client: AgentTempoCoreClient;
  private readonly onSaved: (state: CoreState) => void;
  private readonly onConflict: (serverState: CoreState, pendingState: CoreState) => void;
  private readonly onError: (error: unknown) => void;
  private readonly onStatus: (status: SaveStatus) => void;

  constructor(client: AgentTempoCoreClient, onSaved: (state: CoreState) => void, onConflict: (serverState: CoreState, pendingState: CoreState) => void, onError: (error: unknown) => void, initialState: CoreState | null = null, onStatus: (status: SaveStatus) => void = () => {}) {
    this.client = client;
    this.onSaved = onSaved;
    this.onConflict = onConflict;
    this.onError = onError;
    this.onStatus = onStatus;
    this.latest = initialState;
    this.rendered = initialState;
  }

  get hasUnsavedChanges() { return this.pending !== null || this.mutations.length > 0 || this.flushing; }

  // Compact, keepalive mutations and full snapshots share one transport queue.
  // Otherwise a tab can race its own removal/read-state request and report a
  // misleading "another window" conflict.
  mutate(run: () => Promise<CoreState>): Promise<CoreState> {
    if (this.disposed) return Promise.reject(new Error("Core writer is closed"));
    return new Promise((resolve, reject) => {
      this.mutations.push({ run, resolve, reject });
      // An explicit action must not sit behind a background snapshot's retry
      // delay (up to 30 seconds). Keep transport serialization and rebasing,
      // but let the user's action wake the queue immediately.
      if (!this.flushing) {
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
        this.running = this.flush();
      }
    });
  }

  queue(state: CoreState) {
    if (this.disposed) return;
    const previous = this.rendered ?? this.latest;
    if (previous && hasSameCoreContent(previous, state)) return;
    const base = this.pending?.base ?? this.inFlight?.base ?? this.latest ?? state;
    const desired = previous
      ? rebaseCoreSnapshot(previous, state, this.pending?.desired ?? this.inFlight?.desired ?? this.latest ?? state)
      : state;
    this.rendered = structuredClone(state);
    this.pending = { base, desired };
    if (!this.flushing && !this.retryTimer) this.running = this.flush();
  }

  async whenIdle() { await this.running; }

  // Advance both baselines together. A remote render must not enqueue an
  // echo write or displace edits that have not finished saving locally.
  acceptRemote(state: CoreState) {
    if (this.disposed || this.hasUnsavedChanges || state.revision <= (this.latest?.revision ?? -1)) return false;
    this.latest = state;
    this.rendered = state;
    return true;
  }

  adopt(state: CoreState) {
    if (!this.latest || state.revision >= this.latest.revision) this.latest = state;
  }

  retry() {
    if (this.disposed || this.flushing || (!this.pending && this.mutations.length === 0)) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.running = this.flush();
  }

  dispose() {
    this.disposed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    for (const mutation of this.mutations.splice(0)) mutation.reject(new Error("Core writer is closed"));
  }

  private async flush() {
    this.flushing = true;
    this.onStatus("saving");
    let conflicts = 0;
    try {
      while ((this.pending || this.mutations.length > 0) && !this.disposed) {
        const mutation = this.mutations.shift();
        if (mutation) {
          try {
            const saved = await mutation.run();
            this.adopt(saved);
            // React may have queued more edits while this request was in flight.
            // Keep those edits, but advance them onto the saved revision.
            const queued = this.pending;
            if (queued) this.pending = {
              base: saved,
              desired: rebaseCoreSnapshot(queued.base, queued.desired, saved),
            };
            if (!this.disposed) this.onSaved(saved);
            mutation.resolve(saved);
          } catch (error) {
            // Callers show their action-specific error. The full snapshot still
            // carries optimistic local edits and retains its normal retries.
            mutation.reject(error);
          }
          continue;
        }
        if (!this.pending) continue;
        const next = this.pending;
        this.pending = null;
        this.inFlight = next;
        try {
          const saved = await this.client.replace(next.desired, crypto.randomUUID());
          this.adopt(saved);
          const queued = this.pending as PendingWrite | null;
          if (queued) this.pending = {
            base: saved,
            desired: rebaseCoreSnapshot(next.desired, queued.desired, saved),
          };
          this.failures = 0;
          if (!this.disposed) this.onSaved(saved);
        } catch (error) {
          if (error instanceof CoreConflictError) {
            this.adopt(error.current);
            const queued = this.pending as PendingWrite | null;
            const desired = queued?.desired ?? next.desired;
            const merged = rebaseCoreSnapshot(next.base, desired, error.current);
            // A newer revision can contain the same effective content (for
            // example, another tab saved the same removal). No reload is needed.
            if (!hasSameCoreContent(desired, merged)) this.onConflict(error.current, desired);
            this.pending = {
              base: error.current,
              desired: merged,
            };
            if (++conflicts <= 3) continue;
          } else {
            // Preserve the original baseline even if another edit arrived
            // during the failed request. It is needed for the eventual rebase.
            const queued = this.pending as PendingWrite | null;
            this.pending = { base: next.base, desired: queued?.desired ?? next.desired };
          }
          if (!this.disposed) {
            this.onError(error);
            this.onStatus("error");
            const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.failures++, 5));
            this.retryTimer = setTimeout(() => { this.retryTimer = null; this.retry(); }, delay);
          }
          break;
        } finally {
          this.inFlight = null;
        }
      }
    } finally {
      this.flushing = false;
      if (!this.pending && this.mutations.length === 0 && !this.disposed) this.onStatus("saved");
    }
  }
}
