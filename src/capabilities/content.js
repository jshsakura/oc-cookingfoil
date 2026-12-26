/**
 * A game's saves, and moving a patch or save to another game. The routes are those of the admin
 * page's library tab (routes/admin/content-api.js), which hold the rules.
 *
 * Moving or removing a patch changes what consoles install with a game, so those routes refuse
 * tokens; MCP serves content_move and save_remove alone, behind their preview. A game's patch is
 * removed with patches_remove.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, obj, str, titleId } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const api = () => import("../routes/admin/content-api.js");
const actor = (ctx) => ctx?.by ?? { type: "token", name: "mcp" };
const SAVE_ID = { type: "string", description: "The save's id from saves_list, such as 0100000000010000-0123456789ab" };
const META = { type: "object", description: "the save's meta.json: name, description, gameVersion, saveType, source ({ name, url }) and ko ({ name, description })" };

/** Runs a content call; its refusals keep their status and gain where to look. */
async function content(run, hint) {
  const { ContentError } = await api();
  try {
    return await run();
  } catch (err) {
    if (err instanceof ContentError) throw fail(err.status, `${err.message}; ${hint}`);
    throw err;
  }
}

/** The dialog's fields as a save's meta.json holds them now. */
const fieldsOf = (meta) => ({
  name: meta.name ?? "", description: meta.description ?? "", gameVersion: meta.gameVersion ?? "", saveType: meta.saveType ?? null,
  sourceName: meta.source?.name ?? "", sourceUrl: meta.source?.url ?? "", nameKo: meta.ko?.name ?? "", descriptionKo: meta.ko?.description ?? "",
});
const FIELDS = ["name", "description", "gameVersion", "saveType", "sourceName", "sourceUrl", "nameKo", "descriptionKo"];
const given = (input) => Object.fromEntries(FIELDS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));

async function edited(id, input) {
  const { findContent, readSaveMeta, saveMeta } = await api();
  const { dir } = await findContent("save", String(id));
  const before = await readSaveMeta(dir);
  const fields = { ...fieldsOf(before), ...given(input) };
  return { before, fields, after: saveMeta(before, fields) };
}

export const contentCapabilities = [
  defineCapability({
    id: "saves_list",
    area: "games",
    title: "List the game saves",
    description: "Every save file set the server offers for a game, with its game, name, the game version it is from, its kind, where it came from, its size and its verified mark.",
    input: {
      type: "object",
      properties: {
        q: { type: "string", description: "Part of the save's or the game's name, any letter case; leave it out for every save" },
        titleId: { type: "string", description: "Only one game's saves: its base title id, 16 hex digits, from games_search" },
        offset: { type: "integer", minimum: 0, description: "How many saves to skip, for the next page of a long list" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many saves to return at most; 40 when left out" },
      },
    },
    output: obj({
      saves: arr({ type: "object", description: "one save: id, titleId, game, name, ko, description, gameVersion, saveType, source, size, files and verified" }),
      total: int("saves that match, before offset and limit"),
      enabled: bool("the server offers saves at all"),
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/saves" },
    handler: async (_ctx, input = {}) => {
      const q = String(input.q ?? "").trim().toLowerCase();
      const tid = input.titleId ? String(input.titleId).toUpperCase() : null;
      const hits = (await (await api()).savesView()).filter((s) => (!tid || s.titleId === tid)
        && (!q || [s.name, s.ko?.name, s.game].some((n) => String(n ?? "").toLowerCase().includes(q))));
      const offset = input.offset ?? 0;
      return { saves: hits.slice(offset, offset + (input.limit ?? 40)), total: hits.length, enabled: (await import("../routes/saves.js")).savesEnabled() };
    },
  }),
  defineCapability({
    id: "save_set",
    area: "games",
    title: "Edit a save's information",
    description: "Changes the fields given of one save's information and keeps the rest: its names and descriptions, the game version it is from, its kind and where it came from.",
    input: {
      type: "object",
      properties: {
        id: SAVE_ID,
        name: { type: "string", maxLength: 120, description: "The save's name as consoles show it; it cannot be empty" },
        nameKo: { type: "string", maxLength: 120, description: "The save's name in Korean; empty for none" },
        description: { type: "string", maxLength: 2000, description: "What the save holds, such as how far the game is; empty for none" },
        descriptionKo: { type: "string", maxLength: 2000, description: "The description in Korean; empty for none" },
        gameVersion: { type: "string", maxLength: 40, description: "The game version the save is from, as text such as 1.0.3; empty for none" },
        saveType: { type: ["string", "null"], enum: ["device", "account", null], description: "The save's kind: device for a console's save, account for one user's; null for none" },
        sourceName: { type: "string", maxLength: 120, description: "Who or where the save came from; empty drops the source and its address" },
        sourceUrl: { type: "string", maxLength: 300, description: "The source's web address, starting with http:// or https://; empty for none" },
      },
      required: ["id"],
    },
    output: obj({ id: str(), meta: META }),
    preview: async (_ctx, { id, ...input }) => content(async () => {
      const { before, after } = await edited(id, input);
      return { id: String(id), before, after, changes: JSON.stringify(before) === JSON.stringify(after) ? "Every field given has this value already; nothing changes." : "Rewrites the save's meta.json with these fields; consoles show it at once." };
    }, "saves_list shows the saves and their fields"),
    previewOutput: obj({ id: str(), before: META, after: META, changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/content/:kind/meta" },
    handler: async (_ctx, { id, ...input }) => content(async () => {
      const { fields } = await edited(id, input);
      return { id: String(id), meta: await (await api()).editSaveMeta(String(id), fields) };
    }, "saves_list shows the saves and their fields"),
  }),
  defineCapability({
    id: "content_move",
    area: "games",
    title: "Move a patch or save to another game",
    description: "Moves one game's patch or save to another game, for one filed under the wrong title. A patch's own paths follow the game. trash_undo puts it back.",
    input: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["patch", "save"], description: "Whether the id names a game's patch (patches_list) or a game's save (saves_list)" },
        id: { type: "string", description: "The patch's or save's id from its list, such as 0100000000010000-0123456789ab" },
        titleId: { type: "string", description: "The game it belongs to: a base title id, 16 hex digits ending in 000, from games_search" },
      },
      required: ["kind", "id", "titleId"],
    },
    output: obj({ ok: bool(), from: titleId(), to: titleId(), folder: str("the folder's name, which stays the same") }),
    preview: async (_ctx, { kind, id, titleId: to }) => content(async () => {
      const found = await (await api()).checkMove(kind, String(id), to);
      const target = found.to;
      const game = (await import("../meta/game-info.js")).gameOf(target);
      return {
        kind, id: String(id), from: found.titleId, to: target, folder: found.folder, game: game ? game.names?.ko ?? game.name ?? null : null,
        changes: `Moves the ${kind} folder ${found.folder} from ${found.titleId} to ${target}; its verified mark and votes go, and trash_undo puts it all back.`,
      };
    }, "patches_list and saves_list show the ids, and the target is a base title id from games_search whose game holds no folder of that name"),
    previewOutput: obj({ kind: str(), id: str(), from: titleId(), to: str("the game it would move to"), folder: str(), game: nullable(str("that game's name, when the server knows it")), changes: str() }),
    safety: "write",
    mcp: true,
    http: { method: "POST", path: "/admin/api/content/:kind/move" },
    handler: async (ctx, { kind, id, titleId: to }) => content(async () => ({ ok: true, ...(await (await api()).moveContent(kind, String(id), to, actor(ctx))) }), "the target is a base title id from games_search, and the game must not hold a folder of that name"),
  }),
  defineCapability({
    id: "save_remove",
    area: "games",
    title: "Trash a game's save",
    description: "Moves one save of a game to the trash, its verified mark and votes with it. trash_restore brings it back. A game's patch goes with patches_remove.",
    input: { type: "object", properties: { id: SAVE_ID }, required: ["id"] },
    output: obj({ ok: bool(), trash: str("trash entry id, for trash_restore") }),
    preview: async (_ctx, { id }) => content(async () => {
      const found = await (await api()).findContent("save", String(id));
      return { id: String(id), titleId: found.titleId, folder: found.folder, changes: "Moves the save's folder to the trash; trash_restore brings it back." };
    }, "saves_list shows the saves"),
    previewOutput: obj({ id: str(), titleId: titleId(), folder: str(), changes: str() }),
    safety: "write",
    mcp: true,
    http: { method: "POST", path: "/admin/api/content/:kind/remove" },
    handler: async (ctx, { id }) => content(async () => ({ ok: true, trash: await (await api()).removeContent("save", String(id), actor(ctx)) }), "saves_list shows the saves"),
  }),
];
