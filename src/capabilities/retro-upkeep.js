/**
 * One retro game's upkeep as tools: the name and details consoles show, its removal, and the
 * versions of one game (which file represents a group, the arcade sets, the retro trash).
 * The rules are those of routes/admin/retro-art-api.js and retro-variants-api.js.
 *
 * Removing a game's ROM from the library refuses tokens (retro-art/games/remove); MCP serves
 * retro_game_remove alone, behind its preview. Its files go to the retro trash.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, obj, str } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const GAME = { type: "string", description: "The game's id from retro_games_search, such as gba-0123456789" };
const actor = (ctx) => ctx?.by ?? { type: "token", name: "mcp" };
const artApi = () => import("../routes/admin/retro-art-api.js");
const variantsApi = () => import("../routes/admin/retro-variants-api.js");

async function catalogNow() {
  const [retroCatalog, { retroDir }] = await Promise.all([import("../retro/catalog.js"), import("../helpers/envs.js")]);
  return { catalog: await retroCatalog.current(retroDir), retroCatalog, retroDir };
}
async function gameOf(id) {
  const at = await catalogNow();
  const g = at.catalog.byId.get(String(id ?? ""));
  if (!g) throw fail(404, `no retro game ${id}; retro_games_search finds them`);
  return { ...at, g };
}
/** Runs a retro trash call; its refusal keeps its status and its English words. */
async function trashing(run) {
  const { TrashError } = await import("../retro/trash.js");
  try {
    return await run();
  } catch (err) {
    if (err instanceof TrashError) throw fail(err.status ?? 409, err.message);
    throw err;
  }
}
/** A stored edit as the fields an edit is given in. */
const formOf = (edit) => ({
  description: edit?.description ?? {}, publisher: edit?.publisher ?? "", developer: edit?.developer ?? "",
  year: edit?.releaseDate ? Math.floor(edit.releaseDate / 10000) : "", players: edit?.numberOfPlayers ?? "", genres: edit?.genres ?? [],
});
const DETAIL_FIELDS = ["publisher", "developer", "year", "players", "genres"];
function formWith(edit, input) {
  const form = formOf(edit);
  for (const k of DETAIL_FIELDS) if (input[k] !== undefined) form[k] = input[k] ?? "";
  if (input.description !== undefined) form.description = { ...form.description, ...(input.description ?? {}) };
  return form;
}
async function detailsOf(id) {
  const { catalog, g } = await gameOf(id);
  const [{ retroMetaKey }, metaStore, metaEdits] = await Promise.all([import("../retro/game-view.js"), import("../retro/meta/store.js"), import("../retro/meta/edits.js")]);
  const key = retroMetaKey(catalog, g);
  const collected = metaStore.get(key);
  return { key, collected: collected && !collected.miss ? collected : null, edit: metaEdits.get(key), metaEdits };
}
async function checkedForm(id, input) {
  const at = await detailsOf(id);
  const form = formWith(at.edit, input);
  const bad = (await artApi()).metaEditProblem(form);
  if (bad) throw fail(400, bad === "game.badYear" ? "year is a year from 1950 to 2100" : "players is a number from 1 to 64");
  return { ...at, form };
}
const EDIT = nullable({ type: "object", description: "the admin's edit: description ({ ko, en }), publisher, developer, releaseDate (YYYY0000), numberOfPlayers and genres" });
const GROUP = { type: "object", description: "one group: id, system, systemName, kind, reason, picked, listed and members ([{ id, name, file, variant, region, size, representative, missing, hidden }])" };

export const retroUpkeepCapabilities = [
  defineCapability({
    id: "retro_game_name_set",
    area: "retro",
    title: "Name a retro game",
    description: "Sets the name consoles show for one retro game, in Korean and English, over the name its file gives. Both left empty shows the file's own name again.",
    input: {
      type: "object",
      properties: {
        game: GAME,
        ko: { type: "string", maxLength: 200, description: "The name in Korean; empty or left out for none in this language" },
        en: { type: "string", maxLength: 200, description: "The name in English; empty or left out for none in this language" },
      },
      required: ["game"],
    },
    output: obj({ ok: bool(), title: nullable({ type: "object", description: "the names set now: ko and en" }) }),
    preview: async (_ctx, { game, ko, en }) => {
      const { g } = await gameOf(game);
      const title = (await import("../retro/names.js")).get(g.id) ?? null;
      return { game: g.id, file: g.name, title, changes: ko || en ? "Replaces the names set for it with ko and en as given." : "Drops the names set for it; consoles show the file's own name again." };
    },
    previewOutput: obj({ game: str(), file: str("the name its file gives"), title: nullable({ type: "object", description: "the names set now: ko and en" }), changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-art/games/name" },
    handler: async (_ctx, { game, ko, en }) => {
      const { g } = await gameOf(game);
      const names = await import("../retro/names.js");
      names.set(g.id, { ko, en });
      return { ok: true, title: names.get(g.id) ?? null };
    },
  }),
  defineCapability({
    id: "retro_game_details",
    area: "retro",
    title: "Show a retro game's details",
    description: "The details consoles show for one retro game: what was collected for it (description, maker, year, players, genres), the admin's edit over that, and the genre keys.",
    input: { type: "object", properties: { game: GAME }, required: ["game"] },
    output: obj({
      key: str("the key every version of the game shares"),
      collected: nullable({ type: "object", description: "what the metadata sources gave" }),
      edit: EDIT,
      genres: arr(obj({ key: str(), name: str() }), "the genre keys an edit may use"),
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/retro-art/games/meta" },
    handler: async (_ctx, { game }) => {
      const { key, collected, edit } = await detailsOf(game);
      const { GENRE_LABELS } = await import("../meta/categories.js");
      return { key, collected, edit, genres: Object.entries(GENRE_LABELS).map(([k, l]) => ({ key: k, name: l.en ?? l.ko })) };
    },
  }),
  defineCapability({
    id: "retro_game_details_set",
    area: "retro",
    title: "Edit a retro game's details",
    description: "Changes the fields given of the admin's edit over one retro game's details and keeps the rest. A field given empty falls back to what was collected.",
    input: {
      type: "object",
      properties: {
        game: GAME,
        description: { type: "object", description: "The description to change, as { ko?, en? }; a language given empty falls back to what was collected" },
        publisher: { type: "string", maxLength: 120, description: "The game's publisher; empty falls back to what was collected" },
        developer: { type: "string", maxLength: 120, description: "The game's developer; empty falls back to what was collected" },
        year: { type: ["integer", "string", "null"], description: "The year it came out, 1950 to 2100; empty or null falls back to what was collected" },
        players: { type: ["integer", "string", "null"], description: "How many can play, 1 to 64; empty or null falls back to what was collected" },
        genres: { type: "array", items: { type: "string" }, maxItems: 4, description: "Up to four genre keys from retro_game_details; an empty list falls back to what was collected" },
      },
      required: ["game"],
    },
    output: obj({ key: str(), edit: EDIT }),
    preview: async (_ctx, { game, ...input }) => {
      const { key, edit, form, metaEdits } = await checkedForm(game, input);
      const after = metaEdits.cleanEdit(form);
      return { key, before: edit, after: Object.keys(after).length ? after : null, changes: JSON.stringify(edit ?? {}) === JSON.stringify(after) ? "The edit is this already; nothing changes." : "Stores this edit over the collected details; every version of the game shows it." };
    },
    previewOutput: obj({ key: str(), before: EDIT, after: EDIT, changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-art/games/meta" },
    handler: async (_ctx, { game, ...input }) => {
      const { key, form, metaEdits } = await checkedForm(game, input);
      return { key, edit: metaEdits.set(key, form) };
    },
  }),
  defineCapability({
    id: "retro_game_remove",
    area: "retro",
    title: "Trash a retro game",
    description: "Moves one retro game's ROM, and the files that belong to it, to the retro trash. retro_trash_list shows it and retro_trash_restore puts it back.",
    input: { type: "object", properties: { game: GAME }, required: ["game"] },
    output: obj({ ok: bool(), files: int("files moved"), trash: str("the trash entry's id") }),
    preview: async (_ctx, { game }) => {
      const { g } = await gameOf(game);
      const files = (await artApi()).gameFiles(g);
      return { game: g.id, name: g.name, system: g.system, files, changes: `Moves these ${files.length} files to the retro trash; retro_trash_restore puts them back.` };
    },
    previewOutput: obj({ game: str(), name: str(), system: str(), files: arr(str("a path under the retro folder")), changes: str() }),
    safety: "write",
    mcp: true,
    http: { method: "POST", path: "/admin/api/retro-art/games/remove" },
    handler: async (ctx, { game }) => {
      const { g } = await gameOf(game);
      return { ok: true, ...(await trashing(async () => (await artApi()).removeGame(g, actor(ctx)))) };
    },
  }),
  defineCapability({
    id: "retro_ratings_refresh",
    area: "retro",
    title: "Refresh the retro ratings",
    description: "Fetches the community ratings for the retro games again, in the background. They refresh on their own when old; this asks for it now.",
    input: { type: "object", properties: {} },
    output: obj({ started: bool(), startedAt: int("epoch ms") }),
    preview: async () => ({ changes: "Downloads the ratings data again and reads the retro folder afterwards. A refresh already running is not started twice." }),
    previewOutput: obj({ changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-art/ratings" },
    handler: async () => {
      const job = (await artApi()).startRatings();
      return { started: true, startedAt: job.startedAt };
    },
  }),
  defineCapability({
    id: "retro_variants",
    area: "retro",
    title: "List a game's versions",
    description: "The retro games that have several files: each group's versions, which one consoles list and why. arcade lists every arcade game with its sets instead.",
    input: {
      type: "object",
      properties: {
        arcade: { type: "boolean", description: "true for every arcade game with its sets; left out for the groups with more than one file" },
        q: { type: "string", description: "Part of a version's name or file name, any letter case; leave it out for every group" },
        offset: { type: "integer", minimum: 0, description: "How many groups to skip, for the next page of a long list" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "How many groups to return at most; 15 when left out" },
      },
    },
    output: obj({ groups: arr(GROUP), total: int("groups that match, before offset and limit") }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/retro-variants" },
    also: ["GET /admin/api/retro-variants/sets"],
    handler: async (_ctx, input = {}) => {
      const { catalog } = await catalogNow();
      const { publicGroup } = await variantsApi();
      const q = String(input.q ?? "").trim().toLowerCase();
      const hits = [...catalog.groups.values()]
        .filter((g) => (input.arcade === true ? g.kind === "arcade" : g.members.length > 1))
        .filter((g) => !q || g.members.some((m) => `${m.name} ${m.file}`.toLowerCase().includes(q)));
      const offset = input.offset ?? 0;
      return { groups: hits.slice(offset, offset + (input.limit ?? 15)).map((g) => publicGroup(g, catalog.systems, "en")), total: hits.length };
    },
  }),
  defineCapability({
    id: "retro_variant_pick",
    area: "retro",
    title: "Pick the version consoles list",
    description: "Makes one file of a group the one consoles list for that game, or with game null goes back to the server's own choice. A set that cannot run is refused.",
    input: {
      type: "object",
      properties: {
        group: { type: "string", description: "The group's id from retro_variants, the game all its versions share" },
        game: { type: ["string", "null"], description: "The version's id from that group's members; null for the server's own choice" },
      },
      required: ["group", "game"],
    },
    output: obj({ ok: bool(), group: GROUP }),
    preview: async (_ctx, { group: id, game }) => {
      const { group, catalog } = await pickable(id, game);
      const now = (await variantsApi()).publicGroup(group, catalog.systems, "en");
      return { group: now, changes: game === null ? "Goes back to the server's own choice for this group." : `Lists ${game} for this group in place of its other versions.` };
    },
    previewOutput: obj({ group: GROUP, changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-variants/pick" },
    handler: async (_ctx, { group: id, game }) => {
      const { group, catalog } = await pickable(id, game);
      (await import("../retro/variant-picks.js")).set(group.id, game === group.members[0].id ? null : game);
      return { ok: true, group: (await variantsApi()).publicGroup(group, catalog.systems, "en") };
    },
  }),
  defineCapability({
    id: "retro_variant_trash",
    area: "retro",
    title: "Trash one version of a game",
    description: "Moves one file of a retro game and its own art to the retro trash. An arcade set other sets load is refused unless force is true. retro_trash_restore undoes it.",
    input: {
      type: "object",
      properties: { game: GAME, force: { type: "boolean", description: "true to move an arcade set even though other sets load it; they then stop running" } },
      required: ["game"],
    },
    output: obj({ ok: bool(), entry: str("the trash entry, for retro_trash_restore"), files: arr(str()) }, { optional: ["entry"], description: "also what the retro trash recorded for it" }),
    preview: async (_ctx, { game, force }) => {
      const { catalog, g } = await gameOf(game);
      const dependents = (await variantsApi()).dependentsOf(catalog, g);
      const says = dependents.length ? (force === true ? `Moves it although ${dependents.length} other sets load it; they stop running.` : "Refused as asked: other sets load it. Pass force true to move it anyway.") : "Moves this file and its own art to the retro trash; retro_trash_restore puts it back.";
      return { game: g.id, name: g.name, file: g.file, dependents, changes: says };
    },
    previewOutput: obj({ game: str(), name: str(), file: str(), dependents: arr(str("an arcade set that loads this one")), changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-variants/trash" },
    handler: async (ctx, { game, force }) => {
      const { catalog, g, retroCatalog, retroDir } = await gameOf(game);
      const dependents = (await variantsApi()).dependentsOf(catalog, g);
      if (dependents.length && force !== true) throw fail(409, `${dependents.length} other arcade sets load this one (${dependents.slice(0, 5).join(", ")}); pass force true to move it anyway`);
      const { trashGame, stillUsed } = await import("../retro/trash.js");
      try {
        const result = await trashing(() => trashGame(retroDir, g, catalog.systems[g.system], { keep: stillUsed(g, catalog.games), by: actor(ctx) }));
        return { ok: true, ...result };
      } finally {
        await retroCatalog.rescan(retroDir).catch(() => {});
      }
    },
  }),
  defineCapability({
    id: "retro_trash_list",
    area: "retro",
    title: "List the retro trash",
    description: "What was moved to the retro trash, games and cores, newest first, each with the entry id that retro_trash_restore takes, its name, size and when it went.",
    input: { type: "object", properties: {} },
    output: obj({ items: arr({ type: "object", description: "one entry: entry, id, system, name, file, size, trashedAt and files" }) }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/retro-variants/trash" },
    handler: async () => {
      const { retroDir } = await import("../helpers/envs.js");
      const items = await (await import("../retro/trash.js")).listTrash(retroDir);
      return { items: items.slice(0, 100).map(({ home: _home, ...item }) => item) };
    },
  }),
  defineCapability({
    id: "retro_trash_restore",
    area: "retro",
    title: "Restore from the retro trash",
    description: "Puts one entry of the retro trash, a game or a core, back where it was. A file whose place was taken meanwhile comes back beside it under a numbered name.",
    input: { type: "object", properties: { entry: { type: "string", description: "The entry's id from retro_trash_list, as its entry field gives it" } }, required: ["entry"] },
    output: obj({ ok: bool(), id: str("the game's id") }, { optional: ["id"], description: "also renamed, when a file came back under another name" }),
    preview: async (_ctx, { entry }) => {
      const { retroDir } = await import("../helpers/envs.js");
      const item = (await (await import("../retro/trash.js")).listTrash(retroDir)).find((i) => i.entry === String(entry));
      if (!item) throw fail(404, `no entry ${entry} in the retro trash; retro_trash_list shows them`);
      return { entry: item.entry, name: item.name ?? null, system: item.system ?? null, changes: "Moves its files back where they were and reads the retro folder again." };
    },
    previewOutput: obj({ entry: str(), name: nullable(str()), system: nullable(str()), changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-variants/restore" },
    handler: async (_ctx, { entry }) => {
      const [{ retroDir }, retroCatalog, { restoreEntry }] = await Promise.all([import("../helpers/envs.js"), import("../retro/catalog.js"), import("../retro/trash.js")]);
      try {
        return { ok: true, ...(await trashing(() => restoreEntry(retroDir, String(entry), null))) };
      } finally {
        await retroCatalog.rescan(retroDir).catch(() => {});
      }
    },
  }),
];

/** The group and whether `game` may represent it: a member that can run, or null for the rule's pick. */
async function pickable(id, game) {
  const { catalog } = await catalogNow();
  const group = catalog.groups.get(String(id ?? ""));
  if (!group) throw fail(404, `no group ${id}; retro_variants lists them`);
  if (game !== null) {
    const member = group.members.find((g) => g.id === game);
    if (!member) throw fail(400, `${game} is not a version of this group; retro_variants lists its members`);
    if (member.missing?.length) throw fail(400, "that set cannot run (files it needs are missing), so it cannot be the one listed");
  }
  return { group, catalog };
}
