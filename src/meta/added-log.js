/**
 * What was added to the library, newest first: the bell on the web page reads it
 * (GET /api/library/added). The "new game" watch (added-service.js) writes one entry for each game
 * whose files arrived together, the same games its alert tells, whether or not an alert goes out.
 *
 * Kept in <data>/added-log.json, the newest KEEP entries. A server that has no log yet starts with
 * the games whose files are newest, so the bell is not empty on its first day.
 */
import path from "path";
import * as contentMeta from "./content-meta.js";
import * as env from "../helpers/envs.js";
import * as libraryCache from "./library-cache.js";
import debug from "../debug.js";
import { jsonFile } from "../helpers/json-file.js";

export const KEEP = 100;
export const LIST_MAX = 50;
const SEED_GAMES = 30;
// Files of one game this close together arrived together.
const SEED_WINDOW_MS = 24 * 60 * 60 * 1000;

const slim = (f) => ({ kind: f.kind ?? "base", titleId: f.titleId ?? null, version: f.version ?? 0, name: f.name, size: f.size ?? 0 });
const entryOf = (files, at) => {
  const game = files.find((f) => f.baseTitleId)?.baseTitleId ?? null;
  const named = files.find((f) => f.titleId === game) ?? files.find((f) => f.kind !== "dlc") ?? files[0];
  return { id: `${game ?? named.name}:${at}`, at, titleId: game, name: named.name, files: files.map(slim) };
};

/** `catalog()` lists the library's files (library-cache files()). */
export function createAddedLog({ file, catalog }) {
  const store = jsonFile(file, { indent: 0 });
  const read = () => {
    const { entries } = store.read();
    return Array.isArray(entries) ? entries : null;
  };
  const save = (entries) => store.write({ entries: entries.slice(0, KEEP) });

  /** Starts the log from the files' own dates. Does nothing once there is one, or while the library is empty. */
  function seed(now = Date.now()) {
    if (read()) return;
    // The library keeps a file's date in seconds.
    const dated = catalog().map((f) => ({ ...f, at: (f.mtime ?? 0) * 1000 }));
    const files = dated.filter((f) => f.baseTitleId && f.at > 0 && f.at <= now);
    if (!files.length) return;
    const entries = [...Map.groupBy(files, (f) => f.baseTitleId).values()].map((group) => {
      const at = Math.max(...group.map((f) => f.at));
      return entryOf(group.filter((f) => at - f.at <= SEED_WINDOW_MS), at);
    });
    save(entries.sort((a, b) => b.at - a.at).slice(0, SEED_GAMES));
  }

  /** One entry for each group of files, `groups` being games. */
  function add(groups, at = Date.now()) {
    const fresh = groups.filter((files) => files.length).map((files) => entryOf(files, at));
    if (fresh.length) save([...fresh, ...(read() ?? [])]);
  }

  /** The newest entries whose files are still in the library, with the update's shown version. */
  function list(limit = LIST_MAX) {
    const here = new Set(catalog().map((f) => f.titleId ?? f.name));
    return (read() ?? [])
      .map((e) => ({ ...e, files: e.files.filter((f) => here.has(f.titleId ?? f.name)) }))
      .filter((e) => e.files.length)
      .slice(0, Math.min(Math.max(1, Math.trunc(limit) || LIST_MAX), LIST_MAX))
      .map((e) => ({
        ...e,
        files: e.files.map((f) => ({ ...f, displayVersion: f.kind === "update" ? contentMeta.get(f.titleId, f.version)?.displayVersion ?? null : null })),
      }));
  }

  return { seed, add, list };
}

let log = null;
/** The server's own log. */
export const addedLog = () => (log ??= createAddedLog({
  file: path.join(env.dataDir, "added-log.json"),
  catalog: () => libraryCache.files(),
}));

/** GET /api/library/added → { items: [{ id, at, titleId, name, files: [{ kind, titleId, version, displayVersion, name, size }] }] } */
export function addedRoute(_req, res) {
  res.set("Cache-Control", "no-store").json({ items: addedLog().list() });
}

/** Never lets the log stop what called it: an alert is still told when the disk is full. */
export function safely(what, run) {
  try {
    run();
  } catch (err) {
    debug.error("added log: %s: %s", what, err.message);
  }
}
