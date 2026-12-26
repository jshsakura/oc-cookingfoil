import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fromJsonSchema } from "@modelcontextprotocol/server";

// Patches, saves and retro games run through an agent: read, edit with a preview, move, remove, bring back.
const base = fs.mkdtempSync(path.join(os.tmpdir(), "cook-mcp-content-"));
const dirs = Object.fromEntries(["games", "incoming", "patches", "saves", "homebrew", "retro", "data"].map((k) => [k, path.join(base, k)]));
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
process.env.COOK_GAMES_DIR = dirs.games;
process.env.COOK_INCOMING_DIR = dirs.incoming;
process.env.COOK_PATCHES_DIR = dirs.patches;
process.env.COOK_SAVES_DIR = dirs.saves;
process.env.COOK_HOMEBREW_DIR = dirs.homebrew;
process.env.COOK_RETRO_DIR = dirs.retro;
process.env.COOK_DATA_DIR = dirs.data;
process.env.COOK_RATING_SYNC = "false";
process.env.COOK_TITLEDB_AUTO_FETCH = "false";

const TID = "0100AAAA00010000";
const OTHER = "0100BBBB00020000";
const put = (root, rel, body = "x") => {
  const abs = path.join(dirs[root], rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
};
const has = (root, rel) => fs.existsSync(path.join(dirs[root], rel));
put("patches", `${TID}/kopatch/atmosphere/contents/${TID}/romfs/a.bin`, "PATCH");
put("saves", `${TID}/full clear/save.dat`, "SAVE");
put("saves", `${TID}/full clear/meta.json`, JSON.stringify({ name: "Full clear", gameVersion: "1.0.0" }));
put("retro", "roms/gba/Test Game (USA).gba", "ROM");

const { registry } = await import("../../src/capabilities/registry.js");
const { servedTools } = await import("../../src/mcp/tools.js");
const userPatches = await import("../../src/meta/user-patches.js");
const { savesCatalog } = await import("../../src/routes/saves.js");
const retroCatalog = await import("../../src/retro/catalog.js");
await userPatches.scan();
savesCatalog().invalidate();
await retroCatalog.scan(dirs.retro);

const BY = { by: { type: "token", name: "test" } };
const conform = async (schema, value, what) => {
  const out = JSON.parse(JSON.stringify(value));
  const { issues } = await fromJsonSchema(schema)["~standard"].validate(out);
  assert.equal(issues, undefined, `${what}: ${JSON.stringify(issues)}`);
  return out;
};
const call = async (id, input = {}) => conform(registry.byId(id).output, await registry.byId(id).handler(BY, input), id);
const preview = async (id, input = {}) => conform(registry.byId(id).previewOutput, await registry.byId(id).preview({}, input), `${id} preview`);
const refuses = (promise, status) => assert.rejects(promise, (err) => err.status === status);

test("the patch, save and retro upkeep actions are served, the token-refused ones by MCP alone", () => {
  const served = new Map(servedTools().map((c) => [c.id, c]));
  for (const id of ["patches_list", "patch_get", "patch_updates", "patch_set", "saves_list", "save_set", "content_move", "save_remove", "retro_game_name_set", "retro_game_details",
    "retro_game_details_set", "retro_game_remove", "retro_ratings_refresh", "retro_variants", "retro_variant_pick", "retro_variant_trash", "retro_trash_list", "retro_trash_restore",
    "featured_get", "featured_set", "library_browse", "library_suggestion_keep", "retro_core_system_set", "retro_core_remove"]) assert.ok(served.has(id), id);
  for (const id of ["patch_set", "content_move", "save_remove", "retro_game_remove"]) assert.deepEqual([served.get(id).token, served.get(id).mcp], [false, true], id);
});

test("a patch's information is edited field by field: the preview shows before and after and stores nothing", async () => {
  const [patch] = (await call("patches_list")).patches;
  assert.deepEqual([patch.title_id, patch.name, patch.required], [TID, "kopatch", false]);
  assert.equal((await call("patches_list", { q: "nothing like it" })).total, 0);
  const p = await preview("patch_set", { id: patch.id, author: "someone", required: true });
  assert.deepEqual([p.after.author, p.after.required, p.before.author ?? null], ["someone", true, null]);
  assert.equal((await call("patch_get", { id: patch.id })).info.author ?? null, null, "the preview stored nothing");
  await call("patch_set", { id: patch.id, author: "someone", required: true, ko: { name: "한글 패치" } });
  const after = await call("patch_set", { id: patch.id, version: "2" });
  assert.deepEqual([after.info.author, after.info.required, after.info.ko.name, after.info.version], ["someone", true, "한글 패치", "2"], "a field left out stays");
  assert.equal((await call("patches_list")).patches[0].required, true);
  assert.equal((await call("patch_get", { id: patch.id })).file.found, false);
  await refuses(registry.byId("patch_set").preview({}, { id: patch.id, name: "" }), 400);
  await refuses(registry.byId("patch_get").handler({}, { id: "0100AAAA00010000-000000000000" }), 404);
  await refuses(registry.byId("patch_updates").handler({}, { titleId: "nope" }), 400);
  assert.deepEqual((await call("patch_updates", { titleId: TID })).updates, []);
});

test("a save's information is edited field by field", async () => {
  const [save] = (await call("saves_list")).saves;
  assert.equal(save.name, "Full clear");
  const p = await preview("save_set", { id: save.id, sourceName: "a friend" });
  assert.deepEqual([p.before.source ?? null, p.after.source.name, p.after.gameVersion], [null, "a friend", "1.0.0"]);
  const out = await call("save_set", { id: save.id, sourceName: "a friend", nameKo: "올 클리어" });
  assert.deepEqual([out.meta.name, out.meta.gameVersion, out.meta.ko.name], ["Full clear", "1.0.0", "올 클리어"]);
  await refuses(registry.byId("save_set").preview({}, { id: save.id, sourceUrl: "ftp://x" }), 400);
  assert.deepEqual(registry.byId("save_set").input.properties.saveType.enum, ["device", "account", null], "a kind the server would drop cannot be sent");
  await refuses(registry.byId("save_set").preview({}, { id: "0100AAAA00010000-000000000000", name: "x" }), 404);
});

test("a patch moves to another game with its own paths, and its information goes along", async () => {
  const [patch] = (await call("patches_list")).patches;
  const p = await preview("content_move", { kind: "patch", id: patch.id, titleId: OTHER });
  assert.deepEqual([p.from, p.to, p.folder], [TID, OTHER, "kopatch"]);
  assert.ok(has("patches", `${TID}/kopatch`), "the preview moved nothing");
  await refuses(registry.byId("content_move").preview({}, { kind: "patch", id: patch.id, titleId: "nope" }), 400);
  await refuses(registry.byId("content_move").preview({}, { kind: "patch", id: patch.id, titleId: TID }), 400);
  await refuses(registry.byId("content_move").handler(BY, { kind: "patch", id: patch.id, titleId: TID }), 400);
  await refuses(registry.byId("content_move").handler(BY, { kind: "patch", id: patch.id, titleId: "0100BBBB00020800" }), 400);
  assert.deepEqual(await call("content_move", { kind: "patch", id: patch.id, titleId: OTHER }), { ok: true, from: TID, to: OTHER, folder: "kopatch" });
  assert.ok(has("patches", `${OTHER}/kopatch/atmosphere/contents/${OTHER}/romfs/a.bin`));
  const [moved] = (await call("patches_list")).patches;
  assert.deepEqual([moved.title_id, (await call("patch_get", { id: moved.id })).info.author], [OTHER, "someone"]);
});

test("a save goes to the trash and comes back", async () => {
  const [save] = (await call("saves_list")).saves;
  assert.equal((await preview("save_remove", { id: save.id })).folder, "full clear");
  const out = await call("save_remove", { id: save.id });
  assert.equal(has("saves", `${TID}/full clear`), false);
  await registry.byId("trash_restore").handler(BY, { ids: [out.trash] });
  assert.ok(has("saves", `${TID}/full clear/save.dat`));
  await refuses(registry.byId("save_remove").handler(BY, { id: "0100AAAA00010000-000000000000" }), 404);
});

test("a retro game is named, its details edited over what was collected, and a bad year refused", async () => {
  const [game] = (await registry.byId("retro_games_search").handler({}, { q: "Test Game" })).items;
  assert.ok(game?.id);
  assert.equal((await preview("retro_game_name_set", { game: game.id, ko: "시험 게임" })).title, null);
  assert.equal((await call("retro_game_name_set", { game: game.id, ko: "시험 게임" })).title.ko, "시험 게임");
  const details = await call("retro_game_details", { game: game.id });
  assert.deepEqual([details.collected, details.edit], [null, null]);
  assert.ok(details.genres.length > 0);
  const p = await preview("retro_game_details_set", { game: game.id, year: 1999, publisher: "Example" });
  assert.deepEqual([p.before, p.after.releaseDate, p.after.publisher], [null, 19990000, "Example"]);
  await call("retro_game_details_set", { game: game.id, year: 1999, publisher: "Example" });
  const after = await call("retro_game_details_set", { game: game.id, players: 2 });
  assert.deepEqual([after.edit.releaseDate, after.edit.publisher, after.edit.numberOfPlayers], [19990000, "Example", 2], "a field left out stays");
  assert.equal((await call("retro_game_details_set", { game: game.id, publisher: "", year: "", players: "" })).edit, null, "every field empty forgets the edit");
  await refuses(registry.byId("retro_game_details_set").preview({}, { game: game.id, year: 1800 }), 400);
  await refuses(registry.byId("retro_game_details").handler({}, { game: "gba-0000000000" }), 404);
});

test("a retro game goes to the retro trash and is restored from its list", async () => {
  const [game] = (await registry.byId("retro_games_search").handler({}, { q: "Test Game" })).items;
  const p = await preview("retro_game_remove", { game: game.id });
  assert.deepEqual(p.files, ["roms/gba/Test Game (USA).gba"]);
  assert.ok(has("retro", "roms/gba/Test Game (USA).gba"), "the preview moved nothing");
  await call("retro_game_remove", { game: game.id });
  assert.equal(has("retro", "roms/gba/Test Game (USA).gba"), false);
  const { items } = await call("retro_trash_list");
  assert.equal(items.length, 1);
  assert.equal(JSON.stringify(items).includes(base), false, "no path on the server's disk");
  assert.equal((await preview("retro_trash_restore", { entry: items[0].entry })).entry, items[0].entry);
  await call("retro_trash_restore", { entry: items[0].entry });
  assert.ok(has("retro", "roms/gba/Test Game (USA).gba"));
  await refuses(registry.byId("retro_trash_restore").preview({}, { entry: "nope" }), 404);
});

test("versions: a game with one file is no group, and a pick names a group that exists", async () => {
  assert.deepEqual(await call("retro_variants"), { groups: [], total: 0 });
  await refuses(registry.byId("retro_variant_pick").preview({}, { group: "nope", game: null }), 404);
  await refuses(registry.byId("retro_variant_trash").preview({}, { game: "gba-0000000000" }), 404);
  assert.match((await preview("retro_ratings_refresh")).changes, /ratings/);
});

test("the home screen's rows are replaced whole: the preview names what goes and stores nothing", async () => {
  assert.deepEqual((await call("featured_get")).collections, []);
  const p = await preview("featured_set", { collections: [{ title: "Picks", titleIds: [TID] }] });
  assert.deepEqual([p.before.length, p.after[0].title, p.dropped], [0, "Picks", []]);
  assert.deepEqual((await call("featured_get")).collections, [], "the preview stored nothing");
  const [row] = (await call("featured_set", { collections: [{ title: "Picks", titleIds: [TID] }] })).collections;
  assert.deepEqual((await call("featured_get")).names, { [TID]: null });
  assert.deepEqual((await preview("featured_set", { collections: [] })).dropped, ["Picks"]);
  assert.ok(row.id);
  await refuses(registry.byId("featured_set").preview({}, { collections: [{ title: "", titleIds: [] }] }), 400);
  await refuses(registry.byId("featured_set").handler({}, { collections: [{ title: "x", titleIds: ["0100AAAA00010800"] }] }), 400);
});

test("one browser finds patches and saves by kind and game, counts alone when asked, and a suggestion that is not there is a 404", async () => {
  assert.equal(registry.byId("library_files_search"), undefined, "one action finds files, not two");
  const out = await call("library_browse", { kind: ["patch", "save"], q: "full" });
  assert.deepEqual([out.total, out.items[0].kind, out.items[0].titleId, "icon" in out.items[0]], [1, "save", TID, false]);
  const counts = await call("library_browse", { kind: ["patch", "save", "base"], countsOnly: true });
  assert.deepEqual([counts.items, typeof counts.counts.patch, typeof counts.total], [undefined, "number", "number"]);
  assert.deepEqual([out.offset, out.next, Object.values(out.items[0]).includes(null)], [0, null, false]);
  assert.match(out.relNote, /library_files_remove/);
  await refuses(registry.byId("library_browse").handler({}, { game: "nope" }), 400);
  await refuses(registry.byId("library_browse").handler({}, { minSize: 10, maxSize: 1 }), 400);
  await refuses(registry.byId("library_suggestion_keep").preview({}, { id: "nope" }), 404);
  await refuses(registry.byId("library_suggestion_keep").handler({}, { id: "nope" }), 404);
});

test("the core actions refuse a core or console that is not there, each saying where to look", async () => {
  for (const [id, input] of [["retro_core_remove", { core: "nope" }], ["retro_core_system_set", { system: "gba", core: "nope" }], ["retro_core_system_set", { system: "nope", core: null }]]) {
    await assert.rejects(registry.byId(id).preview({}, input), (err) => err.status === 404 && /retro_cores/.test(err.message), id);
  }
  for (const id of ["retro_core_official", "retro_core_user_version", "retro_rom_restore"]) assert.equal(registry.byId(id), undefined, `${id} stays the admin page's`);
  const p = await preview("retro_core_system_set", { system: "gba", core: null });
  assert.match(p.changes, /already/);
});

test("a core that is in the pack goes to the retro trash, and the answer carries the entry to restore it by", async () => {
  put("retro", "retroarch/cores/testcore_libretro_libnx.nro", "CORE");
  const { coreFile, packDirOf } = await import("../../src/retro/pack-status.js");
  const abs = path.join(packDirOf(dirs.retro), coreFile("testcore"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, "CORE");
  const out = await call("retro_core_remove", { core: "testcore" });
  assert.equal(fs.existsSync(abs), false);
  assert.ok((await call("retro_trash_list")).items.some((i) => i.entry === out.entry));
});

test("a long list of files comes in pieces that fit the answer, and next goes on without skipping one", async () => {
  const many = 60;
  for (let i = 0; i < many; i++) put("saves", `${OTHER}/save ${String(i).padStart(2, "0")} ${"long name ".repeat(18)}/save.dat`, "S");
  savesCatalog().invalidate();
  const seen = [];
  let offset = 0;
  let rounds = 0;
  while (offset !== null && rounds++ < 40) {
    const cap = registry.byId("library_browse");
    const out = await cap.handler({}, { kind: ["save"], game: OTHER, offset, limit: 50 });
    assert.ok(Buffer.byteLength(JSON.stringify(out)) < 12_000, "an answer stays under the budget");
    assert.ok(out.items.length > 0);
    seen.push(...out.items.map((i) => i.name));
    offset = out.next;
  }
  assert.deepEqual([seen.length, new Set(seen).size, rounds > 1], [many, many, true]);
});
