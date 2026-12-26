/**
 * The library's own upkeep as tools: the file check (meta/verify-service.js), which reads each
 * game file's signature and hash, and the drop box (the organizer of routes/admin/library-organize-api.js),
 * which sorts what was put in the incoming folder. Also the text the admin wrote over a game's
 * name and description (meta/game-descriptions.js), and the notes people sent (meta/inbox.js).
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, obj, oneOf, str, titleId } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const CHANGES = str("what approving would do, in one line");
const verify = async () => (await import("../meta/verify-service.js")).default;
const organizer = async () => (await import("../routes/admin/library-organize-api.js")).defaultOrganizer;
const TITLE_ARG = { type: "string", description: "The game's base title id, 16 hex digits ending in 000, from games_search" };
const TITLE_RE = /^[0-9A-F]{16}$/;

const FLAGGED = { type: "object", description: "one file: path, verdict (modified, damaged, misnamed), reason, checks, size, at, and for modified or damaged files what it means and what to do" };

/**
 * The organizer's view without the server's disk: not the folder's place, and not the words of a
 * failure, which quote paths (the error's code stays, and each held file's reason).
 */
const dropBoxView = ({ incoming: _incoming, error, errorCode, errorDetail: _detail, held, ...rest }) => ({
  ...rest,
  error: error ? (errorCode ?? "failed") : null,
  held: (held ?? []).map(({ detail: _d, ...file }) => file),
});

async function verifyView() {
  const [{ explain }, view] = await Promise.all([import("../meta/integrity-help.js"), (await verify()).view()]);
  return { ...view, flagged: (view.flagged ?? []).map((f) => (f.verdict === "modified" || f.verdict === "damaged" ? { ...f, ...explain(f, "en") } : f)) };
}

async function descriptionView(id) {
  const [descriptions, titledb, extracted] = await Promise.all([import("../meta/game-descriptions.js"), import("../meta/titledb-store.js"), import("../meta/extracted-meta-store.js")]);
  return {
    titleId: id,
    own: descriptions.get(id),
    original: titledb.get(id)?.description ?? extracted.get(id)?.description ?? null,
    originalName: titledb.get(id)?.name ?? extracted.get(id)?.name ?? null,
  };
}
const idOf = (input) => {
  const id = String(input?.titleId ?? "").toUpperCase();
  if (!TITLE_RE.test(id)) throw fail(400, "titleId is 16 hex digits, a game's base title id");
  return id;
};
const LANG_TEXT = { type: ["string", "object"], description: "Plain text (Korean when it has Hangul, else English), or { <language code>: text } to write one language" };
const DESCRIPTION = obj({
  titleId: titleId(),
  own: nullable({ type: "object", description: "what the admin wrote: name, description and notes, each null or { <language>: text } with en and ko always there" }),
  original: nullable({ type: ["string", "object"], description: "the description the game's own data gives" }),
  originalName: nullable({ type: ["string", "object"], description: "the name the game's own data gives" }),
}, { optional: ["original", "originalName"] });

export const libraryCheckCapabilities = [
  defineCapability({
    id: "library_verify",
    area: "library",
    title: "Show the file check's findings",
    description: "What the file check found: how many game files are sound, modified, damaged or not read yet, each flagged file with what it means, and whether the check runs now.",
    input: { type: "object", properties: {} },
    output: obj({
      counts: obj({ ok: int(), modified: int(), damaged: int(), suspect: int("damaged by hash alone, which may still install"), unchecked: int(), misnamed: int() }),
      flagged: arr(FLAGGED),
      status: str("idle, running, paused, downloads (it waits while a console downloads) or stopped"),
    }, { optional: ["status"], description: "also the queue's own state: what it reads now and what waits" }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/library/verify" },
    handler: verifyView,
  }),
  defineCapability({
    id: "library_verify_run",
    area: "library",
    title: "Check game files again",
    description: "Reads the named game files again, signature and hash, or with all queues the whole hash of every file that has none yet. It only reads; it runs between downloads.",
    input: {
      type: "object",
      properties: {
        rels: { type: "array", items: { type: "string" }, description: "Paths in the games folder as library_verify or files_list shows them; 1 to 1000" },
        all: { type: "boolean", description: "true queues the whole-file hash of every file that has none; leave rels out with it" },
      },
    },
    output: obj({ ok: bool(), count: int("files set to be read again"), queued: int("files whose hash was queued, with all") }, { optional: ["count", "queued"] }),
    preview: async (_ctx, input = {}) => {
      if (input.all === true) return { files: null, changes: "Queues the whole-file hash of every game file that has none. Reading a large library takes hours and gives way to downloads." };
      if (!(await import("../routes/admin/nsz-api.js")).relList(input.rels)) throw fail(400, "give rels, a list of 1 to 1000 paths in the games folder, or all: true");
      return { files: input.rels.length, changes: "Reads these files again from the start. Nothing is written to the games folder." };
    },
    previewOutput: obj({ files: nullable(int("files named")), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/library/verify/recheck" },
    also: ["POST /admin/api/library/verify/hash-all"],
    handler: async (_ctx, input = {}) => {
      const queue = await verify();
      if (input.all === true) return { ok: true, queued: queue.hashAll() };
      if (!(await import("../routes/admin/nsz-api.js")).relList(input.rels)) throw fail(400, "give rels, a list of 1 to 1000 paths in the games folder, or all: true");
      const count = input.rels.filter((rel) => queue.recheck(rel)).length;
      if (!count) throw fail(404, "the check knows none of these files; library_verify and files_list show the paths");
      return { ok: true, count };
    },
  }),
  defineCapability({
    id: "library_dropbox",
    area: "library",
    title: "Show the drop box",
    description: "The incoming folder the server sorts into the library by itself: when it last ran, what it could not place and why, and what waits for a copy to finish.",
    input: { type: "object", properties: {} },
    output: obj({
      sweptAt: nullable({ type: ["number", "string"], description: "when it last ran" }),
      error: nullable(str("the code of why the last pass stopped; the server's log has the words")),
      running: bool(),
      held: arr({ type: "object", description: "a file it could not place: its path and why" }),
      heldCount: int(),
      waiting: { type: ["array", "integer", "object"], description: "files still being copied in" },
    }, { optional: ["sweptAt", "error", "held", "heldCount", "waiting"] }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/library/organize" },
    handler: async () => dropBoxView((await organizer()).view()),
  }),
  defineCapability({
    id: "library_dropbox_sweep",
    area: "library",
    title: "Sort the drop box now",
    description: "Runs the drop box now: each file in the incoming folder whose game it can read moves to its place in the library. Files it could not read before are tried again.",
    input: { type: "object", properties: {} },
    output: obj({ moved: int("files placed in the library"), running: bool() }, { optional: ["running"], description: "also library_dropbox after the pass" }),
    preview: async () => {
      const view = (await organizer()).view();
      return { held: view.heldCount ?? 0, running: view.running, changes: "Sorts the incoming folder now. Every move is journaled, so trash_journal lists it and trash_undo puts a file back." };
    },
    previewOutput: obj({ held: int("files it could not place last time"), running: bool(), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/library/organize/sweep" },
    handler: async () => {
      const box = await organizer();
      const { moved } = await box.sweep({ retry: true, whole: null });
      return { moved, ...dropBoxView(box.view()) };
    },
  }),
  defineCapability({
    id: "description_get",
    area: "games",
    title: "Get a game's own text",
    description: "What the admin wrote over one game's name, description and notes, per language, next to the name and description the game's own data gives.",
    input: { type: "object", properties: { titleId: TITLE_ARG }, required: ["titleId"] },
    output: DESCRIPTION,
    safety: "read",
    http: { method: "GET", path: "/admin/api/descriptions/:id" },
    handler: async (_ctx, input) => descriptionView(idOf(input)),
  }),
  defineCapability({
    id: "description_set",
    area: "games",
    title: "Write a game's name or description",
    description: "Writes the admin's own name, description or notes for one game, shown to consoles in place of the game's own. Only the fields given change.",
    input: {
      type: "object",
      properties: {
        titleId: TITLE_ARG,
        name: { ...LANG_TEXT, description: "The name to show: plain text, or { <language code>: text } to write one language" },
        description: { ...LANG_TEXT, description: "The description to show: plain text, or { <language code>: text } for one language" },
        notes: { ...LANG_TEXT, description: "The admin's notes on the game: plain text, or { <language code>: text } for one language" },
      },
      required: ["titleId"],
    },
    output: DESCRIPTION,
    preview: async (_ctx, input) => {
      const id = idOf(input);
      const fields = await checkedFields(input);
      return { ...(await descriptionView(id)), fields: Object.keys(fields), changes: `Writes ${Object.keys(fields).join(", ")} for this game; consoles show it from their next library read.` };
    },
    previewOutput: obj({ ...DESCRIPTION.properties, fields: arr(str(), "the fields that would be written"), changes: CHANGES }, { optional: ["original", "originalName"] }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/descriptions/:id" },
    handler: async (_ctx, input) => {
      const id = idOf(input);
      const fields = await checkedFields(input);
      const descriptions = await import("../meta/game-descriptions.js");
      for (const [field, value] of Object.entries(fields)) descriptions.set(id, field, value);
      if (fields.name) (await import("../meta/library-cache.js")).invalidate({ rename: true });
      return descriptionView(id);
    },
  }),
  defineCapability({
    id: "description_reset",
    area: "games",
    title: "Drop a game's own text",
    description: "Removes what the admin wrote for one game, one field or all of it, so the game's own name and description show again.",
    input: {
      type: "object",
      properties: { titleId: TITLE_ARG, field: { type: "string", enum: ["name", "description", "notes"], description: "The one field to drop; leave out to drop everything the admin wrote for the game" } },
      required: ["titleId"],
    },
    output: DESCRIPTION,
    preview: async (_ctx, input) => {
      const view = await descriptionView(idOf(input));
      if (!view.own || (input.field && !view.own[input.field])) throw fail(404, "the admin wrote nothing there for this game; description_get shows what is written");
      return { ...view, changes: input.field ? `Drops the admin's ${input.field}; the game's own shows again.` : "Drops everything the admin wrote for this game; its own name and description show again." };
    },
    previewOutput: obj({ ...DESCRIPTION.properties, changes: CHANGES }, { optional: ["original", "originalName"] }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/descriptions/:id/reset" },
    handler: async (_ctx, input) => {
      const id = idOf(input);
      const field = input.field ?? null;
      (await import("../meta/game-descriptions.js")).reset(id, field);
      if (!field || field === "name") (await import("../meta/library-cache.js")).invalidate({ rename: true });
      return descriptionView(id);
    },
  }),
  defineCapability({
    id: "inbox_list",
    area: "inbox",
    title: "List what people sent",
    description: "The notes and files people sent to the admin from the web page, newest first, with how much room they take. show picks the open ones, those set aside, or all.",
    input: { type: "object", properties: { show: { type: "string", enum: ["open", "done", "all"], description: "open for those not dealt with yet (the default), done for those set aside, all for both" } } },
    output: obj({
      entries: arr({ type: "object", description: "one entry: id, at, who sent it, its note, done, and files as [{ name, size }]" }, "newest first"),
      usage: int("bytes the entries take"),
      quota: int("bytes allowed in all"),
      enabled: bool("people can send"),
    }, { optional: ["quota"] }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/inbox" },
    handler: async (_ctx, input = {}) => {
      const [inbox, envs] = await Promise.all([import("../meta/inbox.js"), import("../helpers/envs.js")]);
      const done = { open: false, done: true, all: undefined }[input.show ?? "open"];
      return { entries: await inbox.list({ done }), usage: await inbox.usage(), quota: envs.inboxQuotaBytes, enabled: Boolean(envs.inboxEnabled) };
    },
  }),
  defineCapability({
    id: "inbox_set",
    area: "inbox",
    title: "Set aside or delete what was sent",
    description: "Sets one entry aside as dealt with, puts it back among the open ones, or deletes it. A deleted entry goes to the trash, where trash_restore brings it back.",
    input: {
      type: "object",
      properties: {
        id: { type: "string", description: "The entry's id from inbox_list, the name of its folder in the inbox" },
        op: { type: "string", enum: ["done", "open", "delete"], description: "done sets it aside, open puts it back, delete moves it and its files to the trash" },
      },
      required: ["id", "op"],
    },
    output: obj({ ok: bool() }),
    preview: async (_ctx, { id, op }) => {
      const entry = (await (await import("../meta/inbox.js")).list({})).find((e) => e.id === id);
      if (!entry) throw fail(404, `no entry ${id}; inbox_list shows them`);
      const says = { done: "Sets it aside as dealt with.", open: "Puts it back among the open ones.", delete: "Moves the entry and its files to the trash; trash_restore brings it back." };
      return { entry, changes: says[op] };
    },
    previewOutput: obj({ entry: { type: "object", description: "the entry as inbox_list shows it" }, changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/inbox/:id/done" },
    also: ["DELETE /admin/api/inbox/:id"],
    handler: async (ctx, { id, op }) => {
      const inbox = await import("../meta/inbox.js");
      const ok = op === "delete" ? await inbox.remove(id, { by: ctx?.by ?? { type: "token", name: "mcp" } }) : await inbox.setDone(id, op === "done");
      if (!ok) throw fail(404, `no entry ${id}; inbox_list shows them`);
      return { ok: true };
    },
  }),
  defineCapability({
    id: "votes_clear",
    area: "games",
    title: "Clear the votes on one item",
    description: "Forgets the thumbs up and down people gave one homebrew app, retro game, patch, save or Vita game. Their count starts again at zero.",
    input: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["homebrew", "retro", "patch", "save", "vita"], description: "What the item is: a homebrew app, a retro game, a patch, a save or a PS Vita game" },
        id: { type: "string", description: "The item's id as its list shows it, such as a retro game id from retro_games_search" },
      },
      required: ["kind", "id"],
    },
    output: obj({ ok: bool(), up: int(), down: int() }),
    preview: async (_ctx, { kind, id }) => {
      const { tally } = await import("../meta/item-votes.js");
      const { up, down } = tally(kind, String(id));
      return { kind: oneOfKind(kind), id: String(id), up, down, changes: up + down ? "Forgets these votes; the count starts again at zero." : "It has no votes; nothing changes." };
    },
    previewOutput: obj({ kind: str(), id: str(), up: int(), down: int(), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/votes/clear" },
    handler: async (_ctx, { kind, id }) => {
      (await import("../meta/item-votes.js")).forget(oneOfKind(kind), String(id));
      return { ok: true, up: 0, down: 0 };
    },
  }),
];

const VOTE_KINDS = ["homebrew", "retro", "patch", "save", "vita"];
function oneOfKind(kind) {
  if (!VOTE_KINDS.includes(kind)) throw fail(404, `kind is one of ${VOTE_KINDS.join(", ")}`);
  return kind;
}

/** The fields of a description_set call that were given, each checked as the admin page checks it. */
async function checkedFields(input) {
  const descriptions = await import("../meta/game-descriptions.js");
  const given = Object.fromEntries(descriptions.FIELDS.filter((f) => input[f] != null).map((f) => [f, input[f]]));
  if (!Object.keys(given).length) throw fail(400, `give at least one of ${descriptions.FIELDS.join(", ")}`);
  for (const [field, value] of Object.entries(given)) {
    const problem = descriptions.checkInput(field, value, "en");
    if (problem) throw fail(400, problem);
  }
  return given;
}
