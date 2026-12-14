import { watch } from "node:fs";
import { basename, join } from "node:path";

// One coalescing queue for every open tab. A continuous stream must not
// postpone a completion indefinitely, or start concurrent scans.
export function watchSessions(root, refresh, { delay = 120, maxWait = 500 } = {}) {
  let watcher, timer, firstAt, busy = false, closed = false;
  const paths = new Set();
  let retryTimer;
  // Directory FSEvents can arrive only on close. On macOS, watch the file
  // itself for writes while Codex keeps an open descriptor for the whole turn.
  const direct = new Map();
  function track(files) {
    if (closed || process.platform !== "darwin") return;
    const wanted = new Set(files.slice(0, 128));
    for (const [path, handle] of direct) {
      if (wanted.has(path)) continue;
      direct.delete(path);
      handle.close();
    }
    for (const path of wanted) {
      if (direct.has(path)) continue;
      try {
        const handle = watch(path, { persistent: false }, (kind) => {
          if (kind === "rename") detach();
          enqueue(path);
        });
        function detach() {
          if (direct.get(path) === handle) direct.delete(path);
          handle.close();
        }
        handle.on("error", detach);
        direct.set(path, handle);
      } catch { /* A missing file remains covered by the directory and minute sweep. */ }
    }
  }
  function schedule() {
    if (closed || busy || !paths.size) return;
    clearTimeout(timer);
    const remaining = maxWait - (Date.now() - firstAt);
    timer = setTimeout(flush, Math.min(delay, Math.max(0, remaining)));
  }
  function enqueue(path) {
    if (closed) return;
    if (!paths.size) firstAt = Date.now();
    paths.add(path);
    schedule();
  }
  async function flush() {
    if (closed) return;
    busy = true;
    const batch = new Set(paths);
    paths.clear();
    try {
      await refresh(batch);
      if (batch.has(null)) { clearTimeout(retryTimer); retryTimer = undefined; }
    } catch (error) {
      console.warn("Session update failed, retrying", error.message);
      if (!closed) retryTimer ??= setTimeout(() => {
        retryTimer = undefined;
        enqueue(null);
      }, 2000);
    } finally {
      busy = false;
      schedule();
    }
  }
  function connect() {
    if (closed || watcher) return;
    try {
      watcher = watch(root, { recursive: true, persistent: false }, (_, name) => {
        if (!name) return enqueue(null);
        if (/^rollout-.*\.jsonl$/.test(basename(name))) enqueue(join(root, name));
      });
      watcher.on("error", (error) => {
        console.warn("Session watcher disconnected", error.message);
        watcher.close();
        watcher = undefined;
      });
    } catch (error) {
      console.warn("Session watcher unavailable", error.message);
    }
  }
  connect();
  const fallback = setInterval(() => {
    connect();
    enqueue(null);
  }, 60_000);
  return {
    enqueue,
    track,
    close() {
      closed = true;
      watcher?.close();
      for (const handle of direct.values()) handle.close();
      direct.clear();
      clearInterval(fallback);
      clearTimeout(retryTimer);
      clearTimeout(timer);
    },
  };
}
