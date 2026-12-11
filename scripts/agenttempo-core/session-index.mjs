import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as zlib from "node:zlib";
import { isInternalAgentSession, rolloutThreadId } from "../codex-session-adapter.mjs";

const indexes = new Map();

function messageText(item) {
  if (item?.type !== "message" || !["user", "assistant"].includes(item.role)) return "";
  if (item.role === "assistant" && item.channel !== "final" && item.phase !== "final_answer") return "";
  const kinds = item.internal_chat_message_metadata_passthrough?.content_item_kinds;
  if (item.role === "user" && Array.isArray(kinds) && !kinds.some((kind) => typeof kind === "string" && kind.startsWith("user."))) return "";
  let text = Array.isArray(item.content) ? item.content.map((part) => typeof part?.text === "string" ? part.text : "").join(" ") : "";
  if (item.role === "user") {
    const marker = text.match(/## My request(?: for Codex)?:/gi)?.at(-1);
    if (marker) text = text.slice(text.lastIndexOf(marker) + marker.length);
    else if (/^\s*<(?:recommended_plugins|environment_context|external_codex_apps_open_page)/.test(text) || /^\s*# AGENTS\.md instructions/.test(text)) return "";
    text = text.replace(/<image\b[\s\S]*?<\/image>/gi, " ");
  }
  return text.replace(/\s+/g, " ").trim();
}

async function getIndex(root, directory) {
  const key = `${resolve(root)}:${directory ?? "default"}`;
  if (indexes.has(key)) return indexes.get(key);
  const opening = (async () => {
    const folder = directory ?? join(process.env.AGENTTEMPO_DATA_DIR?.trim() || join(homedir(), "Library", "Application Support", "AgentTempo", "state"), "search");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, `messages-${createHash("sha256").update(resolve(root)).digest("hex").slice(0, 16)}.sqlite`);
    const db = new DatabaseSync(path);
    await chmod(path, 0o600);
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, size INTEGER, mtime REAL, offset INTEGER, id TEXT, title TEXT, internal INTEGER);
      CREATE TABLE IF NOT EXISTS fingerprints (path TEXT PRIMARY KEY, digest TEXT);
      CREATE TABLE IF NOT EXISTS messages (rowid INTEGER PRIMARY KEY, path TEXT, role TEXT, body TEXT);
      CREATE INDEX IF NOT EXISTS messages_path ON messages(path);
      CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(body, content='messages', content_rowid='rowid', tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS messages_insert AFTER INSERT ON messages BEGIN INSERT INTO message_fts(rowid, body) VALUES (new.rowid, new.body); END;
      CREATE TRIGGER IF NOT EXISTS messages_delete AFTER DELETE ON messages BEGIN INSERT INTO message_fts(message_fts, rowid, body) VALUES ('delete', old.rowid, old.body); END;`);
    return { db, revision: 0, refreshedAt: 0, refreshing: null };
  })();
  indexes.set(key, opening);
  try { return await opening; } catch (error) { indexes.delete(key); throw error; }
}

async function sourceFingerprint(path, length) {
  const file = await open(path, "r");
  try {
    const size = Math.min(length, 256);
    const first = Buffer.alloc(size);
    const last = Buffer.alloc(size);
    await file.read(first, 0, size, 0);
    await file.read(last, 0, size, Math.max(0, length - size));
    return createHash("sha256").update(first).update(last).digest("hex");
  } finally { await file.close(); }
}

async function refresh(root, index, additionalRoots) {
  const files = [];
  for (const folder of new Set([root, ...additionalRoots])) {
    let entries;
    try { entries = await readdir(folder, { recursive: true, withFileTypes: true }); }
    catch (error) { if (folder !== root && error.code === "ENOENT") continue; throw error; }
    files.push(...entries.filter((entry) => entry.isFile() && /\.jsonl(?:\.zst)?$/.test(entry.name)).map((entry) => join(entry.parentPath, entry.name)));
  }
  const present = new Set(files);
  const { db } = index;
  let bytesRead = 0;
  let changedFiles = 0;
  for (const stored of db.prepare("SELECT path FROM files").all()) {
    if (present.has(stored.path)) continue;
    db.prepare("DELETE FROM messages WHERE path=?").run(stored.path);
    db.prepare("DELETE FROM files WHERE path=?").run(stored.path);
    db.prepare("DELETE FROM fingerprints WHERE path=?").run(stored.path);
    changedFiles += 1;
  }
  for (const path of files) {
    let info;
    try { info = await stat(path); } catch { continue; }
    const previous = db.prepare("SELECT * FROM files WHERE path=?").get(path);
    if (previous?.size === info.size && previous.mtime === info.mtimeMs && previous.offset === info.size) continue;
    const fingerprint = previous && db.prepare("SELECT digest FROM fingerprints WHERE path=?").get(path);
    const compressed = path.endsWith(".zst");
    const append = !compressed && previous && info.size > previous.size && previous.offset <= info.size
      && fingerprint?.digest === await sourceFingerprint(path, previous.offset);
    let offset = append ? previous.offset : 0;
    let title = append ? previous.title : "";
    let internal = append ? previous.internal : 0;
    const id = rolloutThreadId(path);
    db.exec("BEGIN");
    try {
      if (!append) db.prepare("DELETE FROM messages WHERE path=?").run(path);
      let pending = Buffer.alloc(0);
      if (info.size > offset) {
        const source = createReadStream(path, { start: offset, end: info.size - 1 });
        if (compressed && !zlib.createZstdDecompress) { source.destroy(); throw new Error("Compressed session search requires Node.js 22.15 or newer."); }
        const stream = compressed ? source.pipe(zlib.createZstdDecompress()) : source;
        source.on("error", (error) => stream.destroy(error));
        try { for await (const chunk of stream) {
          bytesRead += chunk.length;
          const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
          let start = 0;
          let end;
          while ((end = data.indexOf(10, start)) !== -1) {
            const line = data.subarray(start, end).toString("utf8");
            offset += end - start + 1;
            start = end + 1;
            // Ignore tool output and reasoning before JSON parsing the archive.
            if (!line.includes('"session_meta"') && !(line.includes('"response_item"') && line.includes('"message"'))) continue;
            let entry;
            try { entry = JSON.parse(line); } catch { continue; }
            if (entry.type === "session_meta") {
              internal = isInternalAgentSession({ source: entry.payload?.source }) ? 1 : 0;
              continue;
            }
            if (internal || !id || entry.type !== "response_item") continue;
            const body = messageText(entry.payload);
            if (!body) continue;
            if (!title && entry.payload.role === "user") title = body.slice(0, 100);
            db.prepare("INSERT INTO messages(path,role,body) VALUES (?,?,?)").run(path, entry.payload.role, body);
          }
          pending = Buffer.from(data.subarray(start));
        } } finally { source.destroy(); stream.destroy(); }
      }
      // Compressed files are immutable frames, not appendable JSONL byte ranges.
      if (compressed) offset = info.size;
      if (internal) db.prepare("DELETE FROM messages WHERE path=?").run(path);
      db.prepare("INSERT OR REPLACE INTO files VALUES (?,?,?,?,?,?,?)").run(path, info.size, info.mtimeMs, offset, id, title, internal);
      db.prepare("INSERT OR REPLACE INTO fingerprints VALUES (?,?)").run(path, await sourceFingerprint(path, offset));
      db.exec("COMMIT");
      changedFiles += 1;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  if (changedFiles) index.revision += 1;
  index.refreshedAt = Date.now();
  return { bytesRead, changedFiles, indexedFiles: files.length };
}

async function readyIndex(root, { indexDirectory, refreshIntervalMs = 15_000, additionalRoots = [] } = {}) {
  const index = await getIndex(root, indexDirectory);
  let stats = { bytesRead: 0, changedFiles: 0, indexedFiles: index.db.prepare("SELECT count(*) AS count FROM files").get().count };
  if (index.refreshing) stats = await index.refreshing;
  else if (Date.now() - index.refreshedAt >= refreshIntervalMs) {
    index.refreshing = refresh(root, index, additionalRoots);
    try { stats = await index.refreshing; } finally { index.refreshing = null; }
  }
  return { index, stats };
}

export async function searchIndexedMessages(root, patterns, options = {}) {
  const { index, stats } = await readyIndex(root, options);
  const normal = patterns.filter((term) => !/^\d{3,}多$/.test(term));
  const escaped = normal.map((term) => `%${term}%`);
  const where = escaped.length ? `WHERE m.rowid IN (${escaped.map(() => "SELECT rowid FROM message_fts WHERE body LIKE ?").join(" UNION ")})` : "";
  const rows = index.db.prepare(`SELECT m.body,m.role,f.id,f.title,f.path,f.mtime FROM messages m JOIN files f ON f.path=m.path ${where}`).all(...escaped);
  return { rows, revision: index.revision, ...stats };
}

/** Read only indexed user/final-assistant messages, bounded to one nearby context window. */
export async function previewIndexedSession(root, id, { query = "", anchor = "", ...options } = {}) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error("Invalid session ID");
  const { index } = await readyIndex(root, options);
  const { db } = index;
  const file = db.prepare("SELECT path,title FROM files WHERE id=? AND internal=0 ORDER BY mtime DESC LIMIT 1").get(id);
  if (!file) return null;
  const totalMessages = db.prepare("SELECT count(*) AS count FROM messages WHERE path=?").get(file.path).count;
  const literal = String(anchor).replace(/^…|…$/g, "").trim().slice(0,160);
  const terms = [...new Set(String(query).toLowerCase().match(/[a-z0-9][a-z0-9._-]{1,}|[\p{Script=Han}]{2,}/gu) ?? [])].slice(0,12);
  let hit = literal ? db.prepare("SELECT rowid,role,body FROM messages WHERE path=? AND instr(body,?)>0 ORDER BY rowid DESC LIMIT 1").get(file.path,literal) : null;
  if (!hit && terms.length) {
    const candidates = db.prepare(`SELECT rowid,role,body FROM messages WHERE path=? AND (${terms.map(() => "instr(lower(body),?)>0").join(" OR ")}) ORDER BY rowid DESC LIMIT 300`).all(file.path,...terms);
    let bestScore = -1;
    for (const item of candidates) {
      const lower = item.body.toLowerCase();
      const score = terms.filter((term) => lower.includes(term)).length + (item.role === "user" ? .1 : 0);
      if (score > bestScore) { bestScore = score; hit = item; }
    }
  }
  if (!hit) hit = db.prepare("SELECT rowid,role,body FROM messages WHERE path=? ORDER BY rowid DESC LIMIT 1").get(file.path);
  if (!hit) return { title: file.title, totalMessages, messages: [] };
  const before = db.prepare("SELECT rowid,role,body FROM messages WHERE path=? AND rowid<? ORDER BY rowid DESC LIMIT 2").all(file.path,hit.rowid).reverse();
  const after = db.prepare("SELECT rowid,role,body FROM messages WHERE path=? AND rowid>? ORDER BY rowid LIMIT 2").all(file.path,hit.rowid);
  return { title: file.title, totalMessages, messages: [...before,hit,...after].map((message) => {
    const limit = message.rowid === hit.rowid ? 2400 : 1600;
    const lower = message.body.toLowerCase();
    const positions = [literal && lower.indexOf(literal.toLowerCase()), ...terms.map((term) => lower.indexOf(term))].filter((position) => typeof position === "number" && position >= 0);
    const start = message.rowid === hit.rowid && positions.length ? Math.max(0,Math.min(...positions) - 300) : 0;
    const truncated = start > 0 || message.body.length > start + limit;
    return { id: message.rowid, role: message.role, text: `${start ? "…" : ""}${message.body.slice(start,start+limit)}${message.body.length > start+limit ? "…" : ""}`, truncated, isMatch: message.rowid === hit.rowid };
  }) };
}
