/**
 * The switches of one item (meta/item-fields.js): a homebrew app's shown, verified, kind and
 * shortcut cores, and the verified mark of a game, retro game, patch or save. The admin page's
 * homebrew switches and an admin console write the same store, and every change lands in the
 * edit history (admin_edits_list).
 */
import { defineCapability } from "./define.js";
import { arr, obj, str } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const KINDS = ["homebrew", "retro", "game", "patch", "save"];
const KIND = { type: "string", enum: KINDS, description: "What the item is: a homebrew app, a retro game, a Switch game, a patch or a save" };
const ID = { type: "string", description: "The item's id as its own list gives it: homebrew_list, retro_games_search, a base title id, or a patch or save id" };
const FIELD = { type: "object", description: "one field: key, type (toggle or choice), label in four languages, value, and options for a choice" };

async function fields(run) {
  const { FieldError } = await import("../meta/item-fields.js");
  try {
    return await run();
  } catch (err) {
    if (err instanceof FieldError) throw fail(err.status, `${err.message}; item_fields lists an item's keys and the values each takes`);
    throw err;
  }
}

export const itemCapabilities = [
  defineCapability({
    id: "item_fields",
    area: "library",
    title: "Show an item's switches",
    description: "The switches one item has and their values: a homebrew app's shown, verified, kind and shortcut cores; the verified mark of a game, retro game, patch or save.",
    input: { type: "object", properties: { kind: KIND, id: ID }, required: ["kind", "id"] },
    output: obj({ fields: arr(FIELD) }),
    safety: "read",
    mcp: true,
    http: { method: "GET", path: "/api/admin/items/:kind/:id/fields" },
    handler: async (_ctx, { kind, id }) => fields(async () => ({ fields: await (await import("../meta/item-fields.js")).listFields(kind, id) })),
  }),
  defineCapability({
    id: "item_field_set",
    area: "library",
    title: "Set one of an item's switches",
    description: "Sets one switch of an item: show or hide a homebrew app, mark an item verified, make an app a tool or a port, or give its shortcut 3 or 4 cores. The change is logged.",
    input: {
      type: "object",
      properties: {
        kind: KIND,
        id: ID,
        key: { type: "string", description: "The field's key from item_fields: verified, enabled, kind or cores (the last three on homebrew only)" },
        value: { type: ["boolean", "string"], description: "true or false for a toggle; for a choice one of its option values, such as port or \"4\"" },
      },
      required: ["kind", "id", "key", "value"],
    },
    output: obj({ fields: arr(FIELD, "every field after the change") }),
    preview: async (_ctx, { kind, id, key, value }) => fields(async () => {
      const now = await (await import("../meta/item-fields.js")).listFields(kind, id);
      const field = now.find((f) => f.key === key);
      if (!field) throw fail(400, `${kind} has no field ${String(key).slice(0, 40)}; item_fields lists them`);
      const fits = field.type === "toggle" ? typeof value === "boolean" : (field.options ?? []).some((o) => o.value === value);
      if (!fits) throw fail(400, field.type === "toggle" ? `${key} takes true or false` : `${key} takes one of ${(field.options ?? []).map((o) => o.value).join(", ")}`);
      return { kind, id: String(id), key, before: field.value, after: value, changes: field.value === value ? "It has this value already; nothing changes." : `Sets ${key} from ${field.value} to ${value} and writes the change to the edit history.` };
    }),
    previewOutput: obj({ kind: str(), id: str(), key: str(), before: { type: ["boolean", "string"], description: "the value now" }, after: { type: ["boolean", "string"], description: "the value asked for" }, changes: str() }),
    safety: "write",
    mcp: true,
    http: { method: "PATCH", path: "/api/admin/items/:kind/:id/fields" },
    also: ["POST /admin/api/content/:kind/verified", "POST /admin/api/homebrew/verified", "POST /admin/api/homebrew/kind", "POST /admin/api/homebrew/enabled", "POST /admin/api/homebrew/cores"],
    handler: async (_ctx, { kind, id, key, value }) =>
      fields(async () => ({ fields: await (await import("../meta/item-fields.js")).setField(kind, id, key, value, { via: "mcp", device: null, deviceName: null }) })),
  }),
];
