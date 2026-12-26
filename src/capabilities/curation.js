/**
 * What the admin curates by hand: the rows of picked games on the consoles' home screen
 * (meta/featured.js), the library's file browser, and setting a tidy-up suggestion aside.
 */
import { defineCapability } from "./define.js";
import { fitRows, lean } from "./page.js";
import { arr, bool, int, nullable, obj, str, titleId } from "./shape.js";

const KINDS = ["base", "update", "dlc", "patch", "save", "homebrew", "other"];
// The icon address is for the page; an agent names a file by rel and an item by id.
const SHOWN = ["name", "kind", "rel", "size", "mtime", "ext", "titleId", "game", "version", "integrity", "id", "source", "repo"];
const ROUTE_PAGE = 500;
const REL_NOTE = "A base, update or dlc file's rel is its path in the games folder, as library_files_remove, nsz_run_files and library_verify_run take it. A patch, save or homebrew item is named by its id to its own actions.";
const fail = (status, message) => Object.assign(new Error(message), { status });
const ROW = obj({ id: str(), title: str(), bannerTitleId: nullable(titleId()), titleIds: arr(titleId()) });
const ROW_IN = { type: "object", description: "one row: title (40 characters at most), titleIds (base title ids, 40 at most), and optionally id and bannerTitleId" };

async function normalized(collections) {
  const featured = await import("../meta/featured.js");
  try {
    return featured.normalize(collections);
  } catch (err) {
    if (err.code === "invalid-featured") throw fail(400, `${err.message}; featured_get shows the rows as they are`);
    throw err;
  }
}

export const curationCapabilities = [
  defineCapability({
    id: "featured_get",
    area: "games",
    title: "Show the home screen's picked rows",
    description: "The rows of hand-picked games on the consoles' home screen, such as this week's picks: each row's title, its games in order and the game whose banner leads it.",
    input: { type: "object", properties: {} },
    output: obj({ collections: arr(ROW), names: { type: "object", description: "each game in a row by its title id: its name, or null when the library lacks it" } }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/featured" },
    handler: async () => {
      const [featured, { libraryGames }] = await Promise.all([import("../meta/featured.js"), import("../meta/library-games.js")]);
      const collections = featured.list();
      const games = new Map((await libraryGames().catch(() => [])).map((g) => [g.titleId, g.name]));
      return { collections, names: Object.fromEntries(collections.flatMap((c) => c.titleIds).map((id) => [id, games.get(id) ?? null])) };
    },
  }),
  defineCapability({
    id: "featured_set",
    area: "games",
    title: "Replace the home screen's picked rows",
    description: "Replaces every picked row at once: send the whole list as it should be, the rows to keep included. Read featured_get first; a row left out is gone.",
    input: {
      type: "object",
      properties: { collections: { type: "array", items: ROW_IN, maxItems: 12, description: "Every row in the order the home screen shows them, 12 at most; an empty list removes them all" } },
      required: ["collections"],
    },
    output: obj({ collections: arr(ROW) }),
    preview: async (_ctx, { collections }) => {
      const before = (await import("../meta/featured.js")).list();
      const after = await normalized(collections);
      const kept = new Set(after.map((c) => c.id));
      const dropped = before.filter((c) => !kept.has(c.id)).map((c) => c.title);
      return { before, after, dropped, changes: `Replaces the ${before.length} rows with these ${after.length}${dropped.length ? `; ${dropped.length} rows go` : ""}. Consoles show it on their next refresh.` };
    },
    previewOutput: obj({ before: arr(ROW), after: arr(ROW), dropped: arr(str("the title of a row that goes")), changes: str() }),
    safety: "write",
    http: { method: "PUT", path: "/admin/api/featured" },
    handler: async (_ctx, { collections }) => {
      await normalized(collections);
      return { collections: (await import("../meta/featured.js")).replace(collections) };
    },
  }),
  defineCapability({
    id: "library_browse",
    area: "library",
    title: "Find files the server hands out",
    description: "Finds Switch files by name, game, size, date or file-check result, with counts per kind. To find a game use games_search; PS Vita games are not here, vita_library_list has them.",
    input: {
      type: "object",
      properties: {
        kind: { type: "array", items: { type: "string", enum: KINDS }, description: "Which kinds to list; base games when left out. other is stray files in the games folder" },
        q: { type: "string", maxLength: 200, description: "Part of a file's name or path, a game's name or a title id, any letter case" },
        game: { type: "string", description: "A title id: only that game's base, updates, DLC, patches and saves" },
        integrity: { type: "array", items: { type: "string", enum: ["ok", "modified", "damaged", "unchecked"] }, description: "Only game files with one of these file-check results" },
        ext: { type: "array", items: { type: "string" }, description: "Only files with one of these extensions, such as nsp or xci" },
        minSize: { type: "integer", minimum: 0, description: "Only files of at least this many bytes in size" },
        maxSize: { type: "integer", minimum: 0, description: "Only files of at most this many bytes in size" },
        modifiedSince: { type: "string", description: "Only files changed since this time: a full ISO date such as 2026-12-01, or epoch seconds" },
        sort: { type: "string", enum: ["name", "size", "mtime"], description: "What to order the files by; name when left out" },
        order: { type: "string", enum: ["asc", "desc"], description: "Ascending or descending; asc when left out" },
        offset: { type: "integer", minimum: 0, description: "How many files to skip; pass the last answer's next to go on from where it stopped" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "How many files to return at most; 20 when left out, fewer when they would not fit" },
        countsOnly: { type: "boolean", description: "true for the counts per kind and the total alone, without the files" },
      },
    },
    output: obj({
      items: arr({ type: "object", description: "one file, unknown fields left out: name, kind, rel, size, mtime (epoch seconds), ext, titleId, game, version, integrity, id, source, repo, why (a code), finding (label and body, when the words are about this file alone)" }),
      total: int("files that match"),
      offset: int("how many were skipped"),
      next: nullable(int("the offset to ask for next; null when these were the last")),
      relNote: str("which actions take a file's rel"),
      reasons: { type: "object", description: "what a why code means, label and body, for the files that carry no finding of their own" },
      counts: { type: "object", description: "matches per kind: base, update, dlc, patch, save, homebrew, other" },
      pending: bool("the stray-file scan has not finished its first pass; ask again shortly"),
    }, { optional: ["items", "offset", "next", "relNote", "reasons", "pending"] }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/library/browse" },
    also: ["GET /admin/api/library/files"],
    handler: async (_ctx, input = {}) => {
      const { browseView } = await import("../routes/admin/library-browse-api.js");
      const { BadParam } = await import("../meta/library-browse.js");
      const { namesTheFile } = await import("../meta/integrity-help.js");
      const { kind, integrity, ext, countsOnly, offset = 0, limit = 20, ...rest } = input;
      const joined = Object.fromEntries(Object.entries({ kind, integrity, ext }).filter(([, v]) => Array.isArray(v) && v.length).map(([k, v]) => [k, v.join(",")]));
      const ask = (extra) => browseView({ ...rest, ...joined, ...extra }, "en");
      try {
        if (countsOnly === true) {
          const { counts, total, pending } = await ask({ counts_only: "1" });
          return { counts, total, ...(pending ? { pending: true } : {}) };
        }
        // The route pages by number; an offset may sit anywhere, so the one or two route pages it spans are read.
        const first = Math.floor(offset / ROUTE_PAGE) + 1;
        const got = await ask({ page: first, perPage: ROUTE_PAGE, fields: SHOWN.join(",") });
        let rows = got.items.slice(offset % ROUTE_PAGE);
        if (rows.length < limit && first < got.pages) rows = [...rows, ...(await ask({ page: first + 1, perPage: ROUTE_PAGE, fields: SHOWN.join(",") })).items];
        const reasons = {};
        const lines = rows.slice(0, limit).map((row) => {
          if (!row.why) return lean(row);
          const { reason, label, help } = row.why;
          const words = { label, body: help?.body ?? null };
          if (namesTheFile(reason)) return lean({ ...row, why: reason, finding: words });
          reasons[reason] = words;
          return lean({ ...row, why: reason });
        });
        const { items, next } = fitRows(lines, { offset, limit, total: got.total });
        const told = Object.fromEntries(Object.entries(reasons).filter(([code]) => items.some((i) => i.why === code)));
        return { items, total: got.total, offset, next, counts: got.counts, relNote: REL_NOTE, ...(Object.keys(told).length ? { reasons: told } : {}), ...(got.pending ? { pending: true } : {}) };
      } catch (err) {
        if (err instanceof BadParam) throw fail(400, `${err.message}; help library_browse lists each argument`);
        throw err;
      }
    },
  }),
  defineCapability({
    id: "library_suggestion_keep",
    area: "library",
    title: "Set a suggestion aside",
    description: "Leaves the files of one tidy-up suggestion as they are: it stays off library_suggestions until those files change. Nothing is moved or deleted.",
    input: { type: "object", properties: { id: { type: "string", description: "The suggestion's id from library_suggestions, as its id field gives it" } }, required: ["id"] },
    output: obj({ ok: bool() }),
    preview: async (_ctx, { id }) => {
      const found = await (await import("../library/suggestion-service.js")).byId(String(id));
      if (!found) throw fail(404, `no suggestion ${id}; library_suggestions lists them`);
      return { id: found.id, code: found.code ?? null, files: (found.files ?? []).slice(0, 20), changes: "Hides this suggestion until its files change; the files stay as they are." };
    },
    previewOutput: obj({ id: str(), code: nullable(str("what kind of suggestion it is")), files: arr({ type: ["string", "object"], description: "a file the suggestion is about" }), changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/library/suggestions/keep" },
    handler: async (_ctx, { id }) => {
      if (!(await (await import("../library/suggestion-service.js")).keep(String(id)))) throw fail(404, `no suggestion ${id}; library_suggestions lists them`);
      return { ok: true };
    },
  }),
];
