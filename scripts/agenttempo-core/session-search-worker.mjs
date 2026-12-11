import { parentPort } from "node:worker_threads";
import { previewIndexedSession } from "./session-index.mjs";
import { searchSessionContent } from "./session-search.mjs";

let queue = Promise.resolve();
parentPort.on("message", ({ id, root, query, options, kind }) => {
  queue = queue.then(async () => {
    try { parentPort.postMessage({ id, result: await (kind === "preview" ? previewIndexedSession(root, query, options) : searchSessionContent(root, query, options)) }); }
    catch (error) { parentPort.postMessage({ id, error: error instanceof Error ? error.message : "Session index failed." }); }
  });
});
