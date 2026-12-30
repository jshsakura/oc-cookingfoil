/**
 * The merged titledb records kept on disk, one JSON record per line, so a start reads one finished file
 * instead of parsing and merging every region again. The first line says which region files (name, size, time)
 * and which language order it was made from; when any of them differs it is made again.
 */
import { createReadStream, createWriteStream } from "node:fs";
import { rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import { setImmediate as breathe } from "node:timers/promises";
import debug from "../debug.js";
import { REGION_FILE_RE, REGION_SLIM_RE, mergeRegions } from "./titledb-merge.js";
import { SLIM_SCHEMA_VERSION } from "./titledb-slim.js";

export const MERGED_FILE = "merged.ndjson";
// Raise it when the merge rules or the fields of a record change.
const MERGED_VERSION = 1;
const WRITE_CHUNK = 1024 * 1024;

/** { key, bytes } of the region files among `entries`. */
async function sourceOf(dir, entries, langPriority) {
  const files = [];
  let bytes = 0;
  for (const name of [...entries].sort()) {
    if (!REGION_FILE_RE.test(name) && !REGION_SLIM_RE.test(name)) continue;
    const s = await stat(path.join(dir, name)).catch(() => null);
    if (!s) continue;
    files.push([name, s.size, s.mtimeMs]);
    bytes += s.size;
  }
  return { key: JSON.stringify([MERGED_VERSION, SLIM_SCHEMA_VERSION, langPriority, files]), bytes };
}

/** Merges the region files and writes the result. For titledb-worker.js. */
export async function writeMerged({ dir, entries, langPriority, key }) {
  const { db, regions } = await mergeRegions(dir, entries, langPriority);
  const file = path.join(dir, MERGED_FILE);
  const tmp = `${file}.${randomUUID()}.tmp`;
  const out = createWriteStream(tmp);
  const done = finished(out);
  done.catch(() => {});
  try {
    let chunk = `${JSON.stringify({ key, regions, titles: db.size })}\n`;
    for (const rec of db.values()) {
      chunk += `${JSON.stringify(rec)}\n`;
      if (chunk.length < WRITE_CHUNK) continue;
      if (!out.write(chunk)) await Promise.race([once(out, "drain"), done]);
      chunk = "";
    }
    out.end(chunk);
    await done;
    await rename(tmp, file);
  } catch (err) {
    out.destroy();
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

// European region files mostly repeat the English text. JSON gives every repeat a string of its own;
// within a record the equal ones become one again.
function shareStrings(rec) {
  const seen = new Map();
  const one = (v) => {
    if (typeof v !== "string") return v;
    const had = seen.get(v);
    if (had !== undefined) return had;
    seen.set(v, v);
    return v;
  };
  for (const f of ["name", "description", "intro"]) if (rec[f] !== undefined) rec[f] = one(rec[f]);
  rec.aliases = rec.aliases.map(one);
  for (const f of ["names", "descriptions"]) for (const lang in rec[f]) rec[f][lang] = one(rec[f][lang]);
  return rec;
}

/** { db, regions } from the merged file, or null when there is none for this key. */
async function readMerged(dir, key) {
  const input = createReadStream(path.join(dir, MERGED_FILE), { highWaterMark: WRITE_CHUNK });
  const db = new Map();
  let head = null;
  let rest = [];
  const take = (line) => {
    if (!head) head = JSON.parse(line);
    else {
      const rec = shareStrings(JSON.parse(line));
      db.set(rec.id, rec);
    }
  };
  try {
    for await (const chunk of input) {
      let from = 0;
      for (let at; (at = chunk.indexOf(10, from)) !== -1; from = at + 1) {
        const piece = chunk.subarray(from, at);
        take((rest.length ? Buffer.concat([...rest, piece]) : piece).toString("utf8"));
        rest = [];
        if (head.key !== key) return null;
      }
      if (from < chunk.length) rest.push(chunk.subarray(from));
      // Requests go in between the pieces.
      await breathe();
    }
  } catch (err) {
    if (err.code !== "ENOENT") debug.error("titledb store: cannot read %s: %s", MERGED_FILE, err.message);
    return null;
  }
  return head && db.size === head.titles ? { db, regions: head.regions } : null;
}

/** { db, regions } of the region files among `entries`, through the merged file when they are large. */
export async function mergedRecords(dir, entries, langPriority, { mergeFrom } = {}) {
  // Loaded here: the worker's file imports this one.
  const { heavy, THREAD_FROM_BYTES } = await import("./titledb-worker.js");
  const threadFrom = mergeFrom ?? THREAD_FROM_BYTES;
  const { key, bytes } = await sourceOf(dir, entries, langPriority);
  if (bytes < threadFrom) return mergeRegions(dir, entries, langPriority);
  const kept = await readMerged(dir, key);
  if (kept) {
    debug.log("titledb store: %d titles read from %s", kept.db.size, MERGED_FILE);
    return kept;
  }
  try {
    await heavy("writeMerged", { dir, entries, langPriority, key }, bytes, { threadFrom });
    const made = await readMerged(dir, key);
    if (made) return made;
    throw new Error("it does not read back whole");
  } catch (err) {
    // A read-only or full disk: the regions are merged here, as before there was a file.
    debug.error("titledb store: %s not made, merging in place: %s", MERGED_FILE, err.message);
    return mergeRegions(dir, entries, langPriority);
  }
}
