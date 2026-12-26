/**
 * What the admin curates by hand: the rows of picked games on the consoles' home screen
 * (meta/featured.js), a file search over the library, and setting a tidy-up suggestion aside.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, obj, str, titleId } from "./shape.js";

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
    id: "library_files_search",
    area: "library",
    title: "Search the library's game files",
    description: "Finds game files in the library by part of their path, file name or title id, for the paths that library_files_remove, nsz_run_files and library_verify_run take.",
    input: {
      type: "object",
      properties: {
        q: { type: "string", minLength: 2, maxLength: 100, description: "Part of a file's path, name or title id, any letter case; at least two characters" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many files to return at most; 40 when left out" },
      },
      required: ["q"],
    },
    output: obj({
      files: arr({ type: "object", description: "one file: rel (its path under the games folder), name, titleId, kind, version and size" }),
      matched: int("files that match"),
      total: int("game files in the library"),
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/library/files" },
    handler: async (_ctx, { q: raw, limit }) => {
      const libraryCache = await import("../meta/library-cache.js");
      await libraryCache.get();
      const q = String(raw ?? "").trim().toLowerCase().slice(0, 100);
      const all = libraryCache.files();
      const hits = q.length < 2 ? [] : all.filter((f) => [f.rel, f.name, f.titleId].some((s) => (s ?? "").toLowerCase().includes(q)));
      hits.sort((a, b) => a.rel.localeCompare(b.rel, "ko"));
      return { files: hits.slice(0, limit ?? 40).map(({ rel, name, titleId: id, kind, version, size }) => ({ rel, name, titleId: id ?? null, kind: kind ?? null, version: version ?? null, size })), matched: hits.length, total: all.length };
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
