/**
 * The PS Vita library (routes/vita-library.js) as a tool: the games in the vita folder and their files.
 * The files themselves and the icons are a console's and the web page's downloads, never a tool.
 */
import { defineCapability } from "./define.js";
import { fitRows, lean } from "./page.js";
import { arr, int, nullable, obj, oneOf, str } from "./shape.js";

const FILE = obj({
  kind: oneOf(["app", "patch", "dlc"], "the .vpk, the patch zip or the DLC zip"),
  name: str("the file's name"),
  size: int("bytes"),
  crc32: nullable(str("the whole file's CRC-32, 8 hex digits; null until the server has read it")),
  license: oneOf(["fake", "free", "none"], "the app's work.bin: NoNpDrm's fake licence, account 0, or none in the file (the console's own licence is needed)"),
  url: str("where a console downloads it"),
}, { optional: ["license"] });

const GAME = obj({
  id: str("the title id, as PCSE00123"),
  name: str("the title from param.sfo"),
  version: nullable(str("the app's APP_VER")),
  patch_version: nullable(str("the patch zip's APP_VER, null without one")),
  region: nullable(str("US, EU, JP, AS or KR, from the content id")),
  size: int("all its files, in bytes"),
  icon_url: nullable(str("its icon0.png, null when the .vpk has none")),
  dlc_count: int("DLC folders in its DLC zip"),
  added_at: nullable(int("unix seconds the app file came to this server")),
  release_date: nullable(int("YYYYMMDD, null when unknown")),
  publisher: nullable(str()),
  developer: nullable(str()),
  genres: nullable(arr(str(), "genre names")),
  score: nullable(int("0 to 100")),
  players: nullable(int("the most players")),
  languages: nullable(arr(str(), "language codes the game supports, such as ko, en, ja")),
  downloads: int("consoles that finished a download of it in the last 30 days"),
  banner_url: nullable(str("a wide picture for the top of a home, null without one")),
  files: arr(FILE, "app first, then patch and DLC"),
  description: nullable({ type: ["string", "object"], description: "the store's words, when known; a long text is cut and ends in …" }),
  screenshots: arr(str(), "their addresses"),
});

const ROW = { type: "object", description: "one game, unknown fields left out: id, name, version, patch_version, dlc_count, region, size, license, added_at, release_date, publisher, genres, score, languages" };
const DEFAULT_LIMIT = 30;
// A description may be 4000 characters, 12 KB in Korean: cut here, so an answer never loses the file list to it.
const DESCRIPTION_CHARS = 2000;
const clipped = (text) => (text?.length > DESCRIPTION_CHARS ? `${text.slice(0, DESCRIPTION_CHARS)}…` : text);
const folded = (x) => String(x ?? "").normalize("NFKC").toLowerCase();

/** A game's line in the list: what tells it apart, without its files, addresses and long facts. Pure. */
const lineOf = (g) => lean({
  id: g.id, name: g.name, version: g.version, patch_version: g.patch_version, dlc_count: g.dlc_count || null, region: g.region, size: g.size,
  license: g.files.find((f) => f.kind === "app")?.license ?? null, added_at: g.added_at, release_date: g.release_date, publisher: g.publisher,
  genres: g.genres, score: g.score, languages: g.languages,
});

/** The games a search keeps: `q` in the title id, the title or a file's path (which may carry the Korean name). Pure. */
export function matching(games, q) {
  const want = folded(q).trim();
  if (!want) return games;
  return games.filter((g) => [g.id, ...Object.values(g.files).flatMap((f) => [f.name, f.rel])].some((v) => folded(v).includes(want)));
}

export const vitaLibraryCapabilities = [
  defineCapability({
    id: "vita_library_list",
    area: "library",
    title: "List the PS Vita library",
    description: "The PS Vita games in the vita folder, by name, a page at a time; next is the offset to go on from. With id: that one game in full, its files, licence and description.",
    input: {
      type: "object",
      properties: {
        q: { type: "string", maxLength: 200, description: "Part of a game's name, title id or file name, any letter case; leave out for all" },
        id: { type: "string", pattern: "^[A-Z]{4}[0-9]{5}$", description: "One game's title id, such as PCSE00123: the answer is then that game in full" },
        offset: { type: "integer", minimum: 0, description: "How many games to skip; pass the last answer's next to go on from where it stopped" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many games to return at most; 30 when left out, fewer when they would not fit" },
      },
    },
    output: obj({
      games: arr(ROW, "by name"),
      total: int("games that match"),
      offset: int("how many were skipped"),
      next: nullable(int("the offset to ask for next; null when these were the last")),
      game: GAME,
    }, { optional: ["games", "total", "offset", "next", "game"] }),
    safety: "read",
    mcp: true,
    http: { method: "GET", path: "/api/vita/library/" },
    also: ["GET /api/vita/library/:id"],
    handler: async (_ctx, { q = "", id, offset = 0, limit = DEFAULT_LIMIT } = {}) => {
      const { vitaLibrary, gameRows, gameDetail } = await import("../routes/vita-library.js");
      if (id) {
        const game = await gameDetail(vitaLibrary(), id, null);
        if (!game) throw Object.assign(new Error(`no PS Vita game ${id}; vita_library_list with q finds one by name`), { status: 404 });
        return { game: { ...game, description: clipped(game.description) } };
      }
      const lib = vitaLibrary();
      const wanted = new Set(matching(await lib.list(), q).map((g) => g.id));
      const rows = (await gameRows(lib, null)).filter((g) => wanted.has(g.id));
      const { items, next } = fitRows(rows.slice(offset).map(lineOf), { offset, limit, total: rows.length });
      return { games: items, total: rows.length, offset, next };
    },
  }),
];
