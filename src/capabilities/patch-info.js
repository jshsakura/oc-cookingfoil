/**
 * Game patches as tools: the list, one patch's information and what its folder's patch.json says,
 * a game's updates to pin a patch to, and the edit. A patch's information lives in the server's
 * store (meta/patch-info.js), `required` with it.
 *
 * Editing a patch's information and marking it required change what consoles install with a game,
 * so those routes refuse tokens; MCP serves patch_set alone, behind its preview.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, obj, str, titleId } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const api = () => import("../routes/admin/patches-api.js");
const PATCH_ID = { type: "string", description: "The patch's id from patches_list, such as 0100000000010000-0123456789ab" };
const INFO = { type: "object", description: "the patch's information: name, version, game_version, update_version, author, description, required and ko ({ name, description })" };
const TEXT = ["name", "version", "game_version", "author", "description"];

const brief = ({ id, title_id, game, name, ko, version, size, files, required, update_version, update_in_library, verified }) =>
  ({ id, title_id, game: game ?? null, name, ko_name: ko?.name ?? null, version: version ?? null, size, files, required: required === true, update_version: update_version ?? null, update_in_library, verified });

async function located(id) {
  const userPatches = await import("../meta/user-patches.js");
  const where = userPatches.locate(String(id ?? ""));
  if (!where?.key) throw fail(404, `no patch ${id}; patches_list shows them`);
  return { key: where.key, info: userPatches.infoOf(String(id)) ?? {}, homebrew: where.dir.startsWith("homebrew/") };
}

/** The stored information with the call's fields laid over it; `required` is not a text field and goes apart. */
function merged(info, input) {
  const out = { ...info };
  for (const k of [...TEXT, "update_version"]) if (input[k] !== undefined) out[k] = input[k];
  if (input.ko !== undefined) out.ko = { ...(info.ko ?? {}), ...input.ko };
  if (input.required !== undefined) out.required = input.required;
  return out;
}

async function checked(id, input) {
  const [{ editedInfo }, patchInfo, at] = await Promise.all([api(), import("../meta/patch-info.js"), located(id)]);
  if (input.required !== undefined && at.homebrew) throw fail(400, "a homebrew app's patch cannot be required; only a game's patch can");
  try {
    return { ...at, after: editedInfo(at.info, merged(at.info, input)) };
  } catch (err) {
    if (err instanceof patchInfo.InfoError) throw fail(400, err.message);
    throw err;
  }
}

export const patchInfoCapabilities = [
  defineCapability({
    id: "patches_list",
    area: "games",
    title: "List the game patches",
    description: "Every game patch the server holds, with its game, version, size, whether the game needs it to start, and whether the library has the update it was made for.",
    input: {
      type: "object",
      properties: {
        q: { type: "string", description: "Part of the patch's or the game's name, any letter case; leave it out for every patch" },
        titleId: { type: "string", description: "Only one game's patches: its base title id, 16 hex digits, from games_search" },
        offset: { type: "integer", minimum: 0, description: "How many patches to skip, for the next page of a long list" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many patches to return at most; 40 when left out" },
      },
    },
    output: obj({
      patches: arr(obj({
        id: str(), title_id: titleId(), game: nullable(str("the game's name")), name: str(), ko_name: nullable(str()), version: nullable(str()), size: int("bytes"), files: int(),
        required: bool("the game does not start without it"), update_version: nullable(int("the update it was made for")),
        update_in_library: nullable(bool("the library has that update; null when none is set")), verified: bool(),
      })),
      total: int("patches that match, before offset and limit"),
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/patches" },
    handler: async (_ctx, input = {}) => {
      const q = String(input.q ?? "").trim().toLowerCase();
      const tid = input.titleId ? String(input.titleId).toUpperCase() : null;
      const hits = (await (await api()).patchesView()).filter((p) => (!tid || p.title_id === tid)
        && (!q || [p.name, p.ko?.name, p.game].some((n) => String(n ?? "").toLowerCase().includes(q))));
      const offset = input.offset ?? 0;
      return { patches: hits.slice(offset, offset + (input.limit ?? 40)).map(brief), total: hits.length };
    },
  }),
  defineCapability({
    id: "patch_get",
    area: "games",
    title: "Show one patch's information",
    description: "One patch's stored information in full, a game's or a homebrew app's, and what the patch.json in its folder says now, to compare before an edit.",
    input: { type: "object", properties: { id: PATCH_ID }, required: ["id"] },
    output: obj({
      id: str(), key: str("its key in the store: <title id>/<folder> or homebrew/<app>/<folder>"), info: INFO,
      file: obj({ found: bool("the folder has a patch.json"), bad: bool("it does not parse"), info: INFO, differs: bool("it differs from what is stored") }, { optional: ["bad", "info", "differs"] }),
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/patches/:id/patch-json" },
    also: ["GET /admin/api/patches/info"],
    handler: async (_ctx, { id }) => {
      const at = await located(id);
      return { id: String(id), key: at.key, info: at.info, file: await (await api()).patchJsonView(String(id)) };
    },
  }),
  defineCapability({
    id: "patch_updates",
    area: "games",
    title: "List a game's updates",
    description: "One game's updates, newest first: those the eShop published and those in the library. Pick the version a patch was made for from here, for patch_set.",
    input: { type: "object", properties: { titleId: { type: "string", description: "The game's base title id, 16 hex digits ending in 000, from games_search" } }, required: ["titleId"] },
    output: obj({ updates: arr(obj({ version: int(), date: nullable(str()), display: nullable(str("the version as the game shows it")), in_library: bool() })) }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/patches/updates" },
    handler: async (_ctx, { titleId: raw }) => {
      const base = String(raw ?? "").toUpperCase();
      if (!/^[0-9A-F]{16}$/.test(base)) throw fail(400, "titleId is 16 hex digits, a game's base title id from games_search");
      return { updates: await (await api()).updatesView(base) };
    },
  }),
  defineCapability({
    id: "patch_set",
    area: "games",
    title: "Edit a patch's information",
    description: "Changes the fields given of one patch's information and keeps the rest: its names, versions, author, description, the update it was made for, and whether the game needs it.",
    input: {
      type: "object",
      properties: {
        id: PATCH_ID,
        name: { type: "string", maxLength: 120, description: "The patch's name as consoles show it; it cannot be empty" },
        version: { type: "string", maxLength: 40, description: "The patch's own version, as its maker writes it; empty for none" },
        game_version: { type: "string", maxLength: 40, description: "The game version it was made for, as text such as 1.0.3; empty for none" },
        update_version: { type: ["integer", "null"], description: "The update it was made for, a version from patch_updates; null for none" },
        author: { type: "string", maxLength: 120, description: "Who made the patch, as its maker signs it; empty for none" },
        description: { type: "string", maxLength: 2000, description: "What the patch does, in English; empty for none" },
        ko: { type: "object", description: "The Korean texts to change, as { name?, description? }; a field left out stays as it is" },
        required: { type: "boolean", description: "true when the game does not start without this patch; only on a game's patch" },
      },
      required: ["id"],
    },
    output: obj({ id: str(), info: INFO }),
    preview: async (_ctx, { id, ...input }) => {
      const { info, after } = await checked(id, input);
      const changed = Object.keys(input).filter((k) => JSON.stringify(info[k] ?? null) !== JSON.stringify(after[k] ?? null));
      return { id: String(id), before: info, after, changes: changed.length ? `Changes ${changed.join(", ")}; consoles show it at once.` : "Every field given has this value already; nothing changes." };
    },
    previewOutput: obj({ id: str(), before: INFO, after: INFO, changes: str() }),
    safety: "write",
    mcp: true,
    http: { method: "PUT", path: "/admin/api/patches/:id/info" },
    also: ["POST /admin/api/patches/required"],
    handler: async (_ctx, { id, ...input }) => {
      const { info } = await checked(id, input);
      const { editInfo } = await api();
      const out = editInfo(String(id), merged(info, input));
      if (input.required !== undefined) (await import("../meta/library-cache.js")).invalidate();
      return { id: String(id), info: out };
    },
  }),
];
