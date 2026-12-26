import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fromJsonSchema } from "@modelcontextprotocol/server";

// Homebrew run through an agent: the list, one app's switches, its description, and the removals.
const base = fs.mkdtempSync(path.join(os.tmpdir(), "cook-mcp-hb-"));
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
const { refreshManual } = await import("../../src/routes/homebrew.js");
const { idFor } = await import("../../src/meta/homebrew.js");

function fakeNro(name) {
  const head = Buffer.alloc(0x100);
  head.write("NRO0", 0x10);
  head.writeUInt32LE(0x100, 0x18);
  const aset = Buffer.alloc(0x38);
  aset.write("ASET", 0);
  aset.writeBigUInt64LE(0x38n, 0x18);
  aset.writeBigUInt64LE(0x4000n, 0x20);
  const nacp = Buffer.alloc(0x4000);
  nacp.write(name, 0);
  nacp.write("1.0", 0x3060);
  return Buffer.concat([head, aset, nacp]);
}
const put = (rel, body) => {
  const abs = path.join(dirs.homebrew, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
};
const conform = async (schema, value, what) => {
  const out = JSON.parse(JSON.stringify(value));
  const { issues } = await fromJsonSchema(schema)["~standard"].validate(out);
  assert.equal(issues, undefined, `${what}: ${JSON.stringify(issues)}`);
  return out;
};
const call = async (id, input = {}) => conform(registry.byId(id).output, await registry.byId(id).handler({ by: { type: "token", name: "test" } }, input), id);
const preview = async (id, input = {}) => conform(registry.byId(id).previewOutput, await registry.byId(id).preview({}, input), `${id} preview`);
const refuses = (promise, status) => assert.rejects(promise, (err) => err.status === status);

put("myapp/myapp.nro", fakeNro("My App"));
put("other/other.nro", fakeNro("Other Tool"));
await refreshManual();
const APP = idFor("manual", "myapp");

test("the homebrew actions are served, and the two that pick a console's binary are MCP's alone", () => {
  const served = new Map(servedTools().map((c) => [c.id, c]));
  for (const id of ["homebrew_list", "homebrew_sources", "homebrew_follow", "homebrew_follow_recommended", "homebrew_asset", "homebrew_check", "homebrew_description_set",
    "homebrew_adopt", "homebrew_unfollow", "homebrew_remove", "homebrew_extra_remove", "homebrew_banner_candidates", "homebrew_banner_set", "homebrew_art_remove",
    "item_fields", "item_field_set"]) assert.ok(served.has(id), id);
  for (const id of ["homebrew_follow", "homebrew_asset"]) assert.deepEqual([served.get(id).token, served.get(id).mcp], [false, true], id);
});

test("the list filters by name and gives one app in full when asked by id", async () => {
  const all = await call("homebrew_list");
  assert.equal(all.total, 2);
  assert.equal("app" in all, false);
  const hit = await call("homebrew_list", { q: "other" });
  assert.deepEqual(hit.apps.map((a) => a.name), ["Other Tool"]);
  const one = await call("homebrew_list", { id: APP });
  assert.equal(one.app.id, APP);
  assert.equal(one.source, null, "a hand-placed app follows no repository");
  assert.equal(JSON.stringify(one).includes(base), false, "no path on the server's disk");
  await refuses(registry.byId("homebrew_list").handler({}, { id: "m-000000000000" }), 404);
});

test("a switch previews before and after, changes nothing, then is set and logged", async () => {
  const fields = (await call("item_fields", { kind: "homebrew", id: APP })).fields;
  assert.deepEqual(fields.map((f) => f.key).sort(), ["cores", "enabled", "kind", "verified"]);
  const p = await preview("item_field_set", { kind: "homebrew", id: APP, key: "kind", value: "port" });
  assert.deepEqual([p.before, p.after], ["tool", "port"]);
  assert.equal((await call("homebrew_list", { id: APP })).app.kind, "tool", "the preview set nothing");
  const after = await call("item_field_set", { kind: "homebrew", id: APP, key: "kind", value: "port" });
  assert.equal(after.fields.find((f) => f.key === "kind").value, "port");
  await call("item_field_set", { kind: "homebrew", id: APP, key: "enabled", value: false });
  assert.equal((await call("homebrew_list", { id: APP })).apps[0].enabled, false);
  const edits = (await call("admin_edits_list", { limit: 5 })).edits;
  assert.ok(edits.some((e) => e.id === APP && e.key === "kind" && e.via === "mcp"));
  assert.match((await preview("item_field_set", { kind: "homebrew", id: APP, key: "kind", value: "port" })).changes, /already/);
  await refuses(registry.byId("item_field_set").handler({}, { kind: "homebrew", id: APP, key: "kind", value: "game" }), 400);
  await refuses(registry.byId("item_field_set").preview({}, { kind: "homebrew", id: APP, key: "kind", value: "game" }), 400);
  await refuses(registry.byId("item_field_set").preview({}, { kind: "homebrew", id: APP, key: "verified", value: "yes" }), 400);
  await refuses(registry.byId("item_fields").handler({}, { kind: "homebrew", id: "m-000000000000" }), 404);
});

test("a description is written in two languages and reset", async () => {
  assert.equal((await preview("homebrew_description_set", { id: APP, en: "x" })).custom, null);
  const set = await call("homebrew_description_set", { id: APP, en: "A tool", ko: "도구" });
  assert.deepEqual([set.custom.en, set.custom.ko], ["A tool", "도구"]);
  assert.equal((await call("homebrew_list", { id: APP })).description.custom.ko, "도구");
  assert.equal((await call("homebrew_description_set", { id: APP, reset: true })).custom, null);
  await refuses(registry.byId("homebrew_description_set").preview({}, { id: "nope" }), 404);
});

test("the repository actions preview without following anything, and refuse a repository that is not followed", async () => {
  const sources = await import("../../src/meta/homebrew-sources.js");
  const p = await preview("homebrew_follow", { repo: "owner/app" });
  assert.equal(p.followed, false);
  assert.equal(sources.list().length, 0, "the preview followed nothing");
  const rec = await preview("homebrew_follow_recommended", { repos: ["not/on-the-list"] });
  assert.deepEqual([rec.add, rec.skipped], [[], ["not/on-the-list"]]);
  assert.equal((await preview("homebrew_check")).repos, 0);
  for (const id of ["homebrew_asset", "homebrew_unfollow"]) await refuses(registry.byId(id).preview({}, { repo: "owner/app", asset: "" }), 404);
  await refuses(registry.byId("homebrew_check").preview({}, { repo: "owner/app" }), 404);
  await refuses(registry.byId("homebrew_follow").handler({}, { repo: "not a repository" }), 400);
  await refuses(registry.byId("homebrew_follow").preview({}, { repo: "not a repository" }), 400);
  await refuses(registry.byId("homebrew_follow").preview({}, { repo: "owner/app", asset: "build.exe" }), 400);
  const view = await call("homebrew_sources");
  assert.equal(view.sources.length, 0);
  assert.ok(view.recommended.length > 0 && view.recommended.every((r) => r.added === false));
});

test("banners need the SteamGridDB key, and deleting pictures previews what the app has", async () => {
  await refuses(registry.byId("homebrew_banner_candidates").handler({}, { id: APP }), 409);
  const p = await preview("homebrew_art_remove", { id: APP, what: "shots" });
  assert.deepEqual([p.shots, p.banner], [0, null]);
  assert.match(p.changes, /not go to the trash/);
  assert.equal((await preview("homebrew_banner_set", { id: APP, url: "https://example.com/a.png" })).banner, null);
  await refuses(registry.byId("homebrew_banner_set").handler({}, { id: APP, url: "https://example.com/a.png" }), 400);
});

test("a hand-placed app goes to the trash and comes back; an id that names none is a 404", async () => {
  const OTHER = idFor("manual", "other");
  assert.equal((await preview("homebrew_remove", { id: OTHER })).name, "Other Tool");
  assert.ok(fs.existsSync(path.join(dirs.homebrew, "other", "other.nro")), "the preview moved nothing");
  const out = await call("homebrew_remove", { id: OTHER });
  assert.equal(fs.existsSync(path.join(dirs.homebrew, "other")), false);
  await registry.byId("trash_restore").handler({ by: { type: "token", name: "test" } }, { ids: [out.trash] });
  assert.ok(fs.existsSync(path.join(dirs.homebrew, "other", "other.nro")));
  await refuses(registry.byId("homebrew_remove").preview({}, { id: "gh-000000000000" }), 404);
  await refuses(registry.byId("homebrew_remove").handler({}, { id: "gh-000000000000" }), 404);
  await refuses(registry.byId("homebrew_extra_remove").preview({}, { type: "patch", id: "hb-000000000000-000000000000" }), 404);
  await refuses(registry.byId("homebrew_extra_remove").handler({}, { type: "patch", id: "hb-000000000000-000000000000" }), 404);
});

test("adopting reads the folder and moves nothing", async () => {
  assert.equal(Array.isArray((await preview("homebrew_adopt")).held), true);
  const out = await call("homebrew_adopt");
  assert.equal(Array.isArray(out.registered), true);
  assert.ok(fs.existsSync(path.join(dirs.homebrew, "myapp", "myapp.nro")));
});
