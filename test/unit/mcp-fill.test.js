import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fromJsonSchema } from "@modelcontextprotocol/server";

// The actions an admin who runs the server through an agent needs in place of the admin pages:
// each write previews without changing anything, then does what the preview said.
const base = fs.mkdtempSync(path.join(os.tmpdir(), "cook-mcp-fill-"));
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

const { registry } = await import("../../src/capabilities/registry.js");
const { servedTools } = await import("../../src/mcp/tools.js");
const service = await import("../../src/library/trash-service.js");

const conform = async (schema, value, what) => {
  const out = JSON.parse(JSON.stringify(value));
  const { issues } = await fromJsonSchema(schema)["~standard"].validate(out);
  assert.equal(issues, undefined, `${what}: ${JSON.stringify(issues)}`);
  return out;
};
const call = async (id, input = {}) => conform(registry.byId(id).output, await registry.byId(id).handler({ by: { type: "token", name: "test" } }, input), id);
const preview = async (id, input = {}) => conform(registry.byId(id).previewOutput, await registry.byId(id).preview({}, input), `${id} preview`);
const refuses = (promise, status) => assert.rejects(promise, (err) => err.status === status);

test("every action this change opens is served, and following a Vita plugin still is not", () => {
  const served = new Set(servedTools().map((c) => c.id));
  for (const id of ["retro_core_enabled", "retro_core_source", "retro_core_repo", "retro_cores_update", "retro_core_fetch", "retro_cores_fetch_missing", "retro_ko_name_decide", "retro_ko_index",
    "trash_undo", "trash_release", "library_variants", "retro_core_files", "vita_library_list", "vita_plugin_list", "transfers_list", "client_logs_list", "client_log_get", "client_release",
    "nsz_status", "nsz_run", "nsz_purge_kept", "library_verify", "library_verify_run", "library_dropbox", "description_set", "inbox_list", "inbox_set"]) assert.ok(served.has(id), id);
  for (const id of ["vita_plugin_follow", "vita_plugin_check", "vita_plugin_unfollow"]) assert.equal(served.has(id), false, id);
});

test("switching a core off previews what is so now, changes nothing, then does it", async () => {
  const coreSettings = await import("../../src/retro/core-settings.js");
  const before = await preview("retro_core_enabled", { core: "mgba", enabled: false });
  assert.deepEqual(before.enabled, { from: true, to: false });
  assert.equal(coreSettings.off().has("mgba"), false, "the preview switched nothing");
  assert.deepEqual(await call("retro_core_enabled", { core: "mgba", enabled: false }), { core: "mgba", enabled: false });
  assert.equal(coreSettings.off().has("mgba"), true);
  assert.match((await preview("retro_core_enabled", { core: "mgba", enabled: false })).changes, /already/);
  await refuses(registry.byId("retro_core_enabled").preview({}, { core: "../x", enabled: true }), 400);
});

test("a core's source and the core repository preview from and to", async () => {
  assert.deepEqual((await preview("retro_core_source", { core: "mgba", source: "upload" })).source, { from: "nightly", to: "upload" });
  await call("retro_core_source", { core: "mgba", source: "repo" });
  const repo = await preview("retro_core_repo", { repo: "owner/switch-cores" });
  assert.deepEqual(repo.repo, { from: null, to: "owner/switch-cores" });
  assert.deepEqual(repo.cores, ["mgba"]);
  assert.deepEqual(await call("retro_core_repo", { repo: "owner/switch-cores" }), { repo: "owner/switch-cores" });
  await refuses(registry.byId("retro_core_repo").preview({}, { repo: "not a repository" }), 400);
});

test("the core jobs preview which cores they would touch without starting a job", async () => {
  assert.deepEqual((await preview("retro_cores_fetch_missing")).cores, []);
  assert.deepEqual((await preview("retro_cores_update")).cores, []);
  assert.equal((await preview("retro_core_fetch", { core: "snes9x" })).inPack, false);
  assert.equal((await import("../../src/tasks/activity.js")).list().running.length, 0);
});

test("a Korean name decision on a game with no guess is a 404 that names where to look", async () => {
  await assert.rejects(registry.byId("retro_ko_name_decide").preview({}, { game: "gba-0000000000", approve: true }), (err) => err.status === 404 && /retro_ko_names/.test(err.message));
  assert.equal(typeof (await preview("retro_ko_index")).index, "object");
});

test("undoing a move previews the move, then puts the file back", async () => {
  const from = path.join(dirs.incoming, "Moved [0100000000070000][v0].nsp");
  const to = path.join(dirs.games, "Moved", "Moved [0100000000070000][v0].nsp");
  fs.writeFileSync(from, "x");
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
  await service.recordMove({ action: "organize", by: { type: "job", name: "incoming" }, from, to });
  const [move] = (await call("trash_journal")).items;
  const shown = await preview("trash_undo", { id: move.id });
  assert.equal(shown.move.id, move.id);
  assert.ok(fs.existsSync(to), "the preview moved nothing");
  await call("trash_undo", { id: move.id });
  assert.ok(fs.existsSync(from) && !fs.existsSync(to));
  assert.equal((await preview("trash_release", { id: move.id })).move.id, move.id);
  assert.deepEqual(await call("trash_release", { id: move.id }), { id: move.id, released: true });
  await refuses(registry.byId("trash_undo").preview({}, { id: "nope" }), 404);
});

test("a console log is read from its end, in pieces an agent can afford", async () => {
  const dir = path.join(dirs.data, "client", "logs", "abcdef01");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "20261201-101500.txt"), `${"a".repeat(20_000)}THE END`);
  const list = await call("client_logs_list");
  assert.deepEqual(list.consoles.map((c) => [c.prefix, c.files.length]), [["abcdef01", 1]]);
  const tail = await call("client_log_get", { prefix: "abcdef01", file: "20261201-101500.txt" });
  assert.equal(tail.size, 20_007);
  assert.equal(tail.text.length, 8000);
  assert.ok(tail.text.endsWith("THE END"));
  assert.equal(tail.from, 12_007);
  assert.equal((await call("client_log_get", { prefix: "abcdef01", file: "20261201-101500.txt", from: 0 })).from, 0);
  await refuses(registry.byId("client_log_get").handler({}, { prefix: "abcdef01", file: "../../secret.key" }), 400);
  await refuses(registry.byId("client_log_get").handler({}, { prefix: "abcdef01", file: "20200101-000000.txt" }), 404);
});

test("a game's own text is previewed, written, and dropped again", async () => {
  const titleId = "0100000000080000";
  const shown = await preview("description_set", { titleId, name: "Moon Quest" });
  assert.deepEqual(shown.fields, ["name"]);
  assert.equal(shown.own, null, "the preview wrote nothing");
  const written = await call("description_set", { titleId, name: "Moon Quest" });
  assert.equal(written.own.name.en, "Moon Quest");
  await refuses(registry.byId("description_set").preview({}, { titleId }), 400);
  await refuses(registry.byId("description_set").preview({}, { titleId: "nope", name: "x" }), 400);
  await preview("description_reset", { titleId, field: "name" });
  assert.equal((await call("description_reset", { titleId })).own, null);
  await refuses(registry.byId("description_reset").preview({}, { titleId }), 404);
});

test("the NSZ queue refuses to start while switched off, pauses, and previews what a purge would delete", async () => {
  const status = await call("nsz_status");
  assert.equal(status.limit, 20);
  if (!status.enabled) await refuses(registry.byId("nsz_run").preview({}, { op: "start" }), 409);
  assert.deepEqual(await call("nsz_run", { op: "pause" }), { ok: true });
  assert.equal((await preview("nsz_purge_kept")).count, 0);
  assert.equal((await preview("nsz_clear_finished")).rows, 0);
  await refuses(registry.byId("nsz_item").preview({}, { id: "000000000000", op: "top" }), 404);
  await refuses(registry.byId("nsz_run_files").preview({}, { rels: ["../outside.nsp"] }), 400);
  assert.equal((await call("nsz_log")).items.length, 0);
});

test("the file check asks for files or all, and says when it knows none of the files", async () => {
  await refuses(registry.byId("library_verify_run").preview({}, {}), 400);
  assert.equal((await preview("library_verify_run", { rels: ["A/A [0100000000090000][v0].nsp"] })).files, 1);
  await refuses(registry.byId("library_verify_run").handler({}, { rels: ["A/A [0100000000090000][v0].nsp"] }), 404);
  assert.equal(typeof (await call("library_verify")).counts.ok, "number");
});

test("the drop box view leaves out where the folder is on the server's disk", async () => {
  const view = await call("library_dropbox");
  assert.equal("incoming" in view, false);
  assert.equal(JSON.stringify(view).includes(base), false);
});

test("a drop box that failed says so by code, never in words that quote the server's disk", async () => {
  fs.rmSync(dirs.incoming, { recursive: true, force: true });
  fs.writeFileSync(dirs.incoming, "not a folder");
  try {
    const after = await call("library_dropbox_sweep").catch(() => call("library_dropbox"));
    assert.equal(JSON.stringify(after).includes(base), false);
    assert.equal(JSON.stringify(await call("library_dropbox")).includes(base), false);
    assert.equal("errorDetail" in after, false);
  } finally {
    fs.rmSync(dirs.incoming, { force: true });
    fs.mkdirSync(dirs.incoming, { recursive: true });
  }
});

test("a download no console stood behind is listed without its address", async () => {
  const { default: log } = await import("../../src/helpers/transfer-log.js");
  const h = log.begin({ key: "k-ip", route: "tunnel", file: { path: "/g/a.nsp", name: "a.nsp" }, client: "", who: { kind: "ip", id: "203.0.113.7", label: "203.0.113.7" }, remote: { scope: "public", country: "KR" }, ranged: true }, () => 10);
  const list = await call("transfers_list");
  log.end(h, { download: true, sent: 10, size: 10, start: 0 });
  assert.equal(list.active.length, 1);
  assert.deepEqual(list.active[0].who, { kind: "ip", id: "", label: "" });
  assert.equal(JSON.stringify(list).includes("203.0.113.7"), false);
  assert.equal(list.active[0].remote.country, null);
});

test("what people sent is listed, and an entry that is not there is a 404", async () => {
  assert.deepEqual((await call("inbox_list")).entries, []);
  await refuses(registry.byId("inbox_set").preview({}, { id: "nope", op: "done" }), 404);
  await refuses(registry.byId("inbox_set").handler({}, { id: "nope", op: "delete" }), 404);
});

test("downloads are listed 50 at a time unless asked, and votes preview their count", async () => {
  const list = await call("transfers_list", { limit: 9999 });
  assert.deepEqual([list.recent.length, list.total], [0, 0]);
  const votes = await preview("votes_clear", { kind: "retro", id: "gba-0000000000" });
  assert.deepEqual([votes.up, votes.down], [0, 0]);
  await refuses(registry.byId("votes_clear").preview({}, { kind: "game", id: "x" }), 404);
  assert.equal((await preview("denials_clear")).count, 0);
  assert.deepEqual(await call("admin_edits_list"), { edits: [] });
});
