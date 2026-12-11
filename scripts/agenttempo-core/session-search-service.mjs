import { Worker } from "node:worker_threads";

let worker;
let sequence = 0;
const pending = new Map();

// History can be many gigabytes. Parsing and SQLite indexing must not block
// the adapter's board saves, status polling or health endpoint.
export function searchSessionArchive(root, query, options = {}) {
  return requestSearchWorker("search", root, query, options);
}
export function previewSessionArchive(root, id, options = {}) {
  return requestSearchWorker("preview", root, id, options);
}
function requestSearchWorker(kind, root, query, { signal, ...options } = {}) {
  if (signal?.aborted) return Promise.reject(new Error("Search cancelled"));
  if (!worker) {
    worker = new Worker(new URL("./session-search-worker.mjs", import.meta.url));
    const current = worker;
    current.on("message", ({ id, result, error }) => {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      request.cleanup();
      if (error) request.reject(new Error(error)); else request.resolve(result);
      if (!pending.size) current.unref();
    });
    const failed = () => {
      if (worker !== current) return;
      worker = undefined;
      for (const request of pending.values()) {
        request.cleanup();
        request.reject(new Error("Session index stopped. Please try the search again."));
      }
      pending.clear();
    };
    current.on("error", failed);
    current.on("exit", failed);
  }
  worker.ref();
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const abort = () => {
      pending.delete(id);
      signal.removeEventListener("abort", abort);
      if (!pending.size) worker?.unref();
      reject(new Error("Search cancelled"));
    };
    pending.set(id, { resolve, reject, cleanup: () => signal?.removeEventListener("abort", abort) });
    signal?.addEventListener("abort", abort, { once: true });
    worker.postMessage({ id, root, query, options, kind });
  });
}
