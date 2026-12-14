// The Mac installation can serve its production board on the existing loopback
// origin without keeping a bundler, file watcher or worker emulator in memory.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";

const types = { ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain" };
export function serveBoard(documentPath, port = 3000) {
  const assets = resolve("public");
  const server = createServer(async (req, res) => {
    if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(405).end();
    if (!["localhost", "127.0.0.1"].includes(req.headers.host?.split(":")[0])) return res.writeHead(403).end();
    try {
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      const home = path === "/" || path === "/index.html";
      const file = home ? documentPath : resolve(assets, "." + path);
      if (!home && (!file.startsWith(assets + sep) || !Object.hasOwn(types, extname(file)))) {
        return res.writeHead(404).end();
      }
      const body = await readFile(file);
      res.writeHead(200, {
        "Content-Type": home ? "text/html; charset=utf-8" : types[extname(file)],
        "Content-Length": body.length, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.on("upgrade", (_request, socket) => socket.destroy());
  return server.listen(port, "127.0.0.1");
}
