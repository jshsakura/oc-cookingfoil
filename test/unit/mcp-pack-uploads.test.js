import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fromJsonSchema } from "@modelcontextprotocol/server";

// The pack fill and the upload tray run through an agent: look, preview, start or move, with the admin page's refusals.
const base = fs.mkdtempSync(path.join(os.tmpdir(), "cook-mcp-pack-"));
const dirs = Object.fromEntries(["games", "retro", "data"].map((k) => [k, path.join(base, k)]));
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
process.env.COOK_GAMES_DIR = dirs.games;
process.env.COOK_RETRO_DIR = dirs.retro;
process.env.COOK_DATA_DIR = dirs.data;
process.env.COOK_UPLOADS_ENABLED = "true";
process.env.COOK_TITLEDB_AUTO_FETCH = "false";

const { registry } = await import("../../src/capabilities/registry.js");
const { servedTools } = await import("../../src/mcp/tools.js");
const envs = await import("../../src/helpers/envs.js");
const { mountRetroPackApi } = await import("../../src/routes/admin/retro-pack-api.js");
const { openDatabase, SECURITY_MIGRATIONS } = await import("../../src/db/database.js");
const { packLedger } = await import("../../src/db/security-stores.js");
// The download never answers, so a started fill stays running and nothing leaves the machine.
const db = openDatabase(":memory:", { migrations: SECURITY_MIGRATIONS });
mountRetroPackApi({ get() {}, post() {} }, () => true, { ledger: () => packLedger({ db }), fetchImpl: () => new Promise(() => {}) });

const valid = (schema, value, what) => {
  const out = fromJsonSchema(schema)["~standard"].validate(value);
  assert.equal(out.issues?.length ?? 0, 0, `${what}: ${out.issues?.[0]?.message ?? ""}`);
};
const call = async (id, input = {}) => {
  const cap = registry.byId(id);
  const out = await cap.handler({}, input);
  valid(cap.output, out, id);
  return out;
};
const preview = async (id, input = {}) => {
  const cap = registry.byId(id);
  const out = await cap.preview({}, input);
  valid(cap.previewOutput, out, `${id} preview`);
  return out;
};
const refuses = (promise, status) => assert.rejects(promise, (err) => err.status === status);
const NAME = "Game [0100AAAA00010000][v0].nsp";
const drop = (id, body = "UPLOAD") => {
  fs.mkdirSync(envs.uploadsDir, { recursive: true });
  fs.writeFileSync(path.join(envs.uploadsDir, `${id}__${NAME}`), body);
};
const note = path.join(dirs.data, "retro-pack-recovery.json");

test("the six actions are served, the tray's by MCP alone since no token reaches its routes", () => {
  const served = new Set(servedTools().map((c) => c.id));
  for (const id of ["retro_pack", "retro_pack_fill", "retro_pack_recovery_dismiss", "uploads_list", "uploads_apply", "uploads_remove"]) assert.ok(served.has(id), id);
  for (const id of ["uploads_list", "uploads_apply", "uploads_remove"]) assert.deepEqual([registry.byId(id).mcp, registry.byId(id).token], [true, false], id);
});

test("a recovery note blocks the fill until it is cleared, and clearing it touches no file", async () => {
  assert.match((await preview("retro_pack_recovery_dismiss")).changes, /nothing changes/);
  fs.writeFileSync(note, JSON.stringify({ stuck: ["retroarch.nro"] }));
  assert.equal((await preview("retro_pack_fill")).blocked, "fillStuck");
  await assert.rejects(registry.byId("retro_pack_fill").handler({}, {}), (err) => err.status === 409 && /retro_pack_recovery_dismiss/.test(err.message));
  fs.writeFileSync(note, JSON.stringify({ stuck: ["retroarch.nro"], prev: path.join(dirs.data, "retro-pack-prev") }));
  assert.deepEqual((await call("retro_pack")).recovery, { stuck: ["retroarch.nro"] }, "the note's folder on the server is not passed on");
  const shown = await call("retro_pack");
  assert.ok(shown.items.every((i) => i.state === "install" || i.state === "replace"), "left out, the filter shows what a fill would place");
  assert.deepEqual((await preview("retro_pack_recovery_dismiss")).stuck, ["retroarch.nro"]);
  assert.ok(fs.existsSync(note), "the preview kept the note");
  await call("retro_pack_recovery_dismiss");
  assert.equal(fs.existsSync(note), false);
});

test("a fill starts once: the preview starts nothing, and a second start is refused while the first runs", async () => {
  const before = await preview("retro_pack_fill");
  assert.equal(before.blocked, null);
  assert.equal((await call("retro_pack")).busy, false, "the preview started nothing");
  const out = await call("retro_pack_fill");
  assert.deepEqual([out.started, out.job.step], [true, "download"]);
  assert.equal((await call("retro_pack")).busy, true);
  assert.equal((await preview("retro_pack_fill")).blocked, "fillRunning");
  await refuses(registry.byId("retro_pack_fill").handler({}, {}), 409);
});

test("an upload waits in the tray until it is applied, and the preview moves nothing", async () => {
  drop("aaaaaaaaaaaaaaaa");
  const [row] = (await call("uploads_list")).uploads;
  assert.deepEqual([row.id, row.name, row.titleId, "diskName" in row], ["aaaaaaaaaaaaaaaa", NAME, "0100AAAA00010000", false]);
  const p = await preview("uploads_apply", { id: row.id });
  assert.deepEqual([p.exists, "diskName" in p.upload], [false, false]);
  assert.equal(fs.existsSync(path.join(dirs.games, NAME)), false, "the preview moved nothing");
  const out = await call("uploads_apply", { id: row.id });
  assert.deepEqual([out.applied, out.name], [true, NAME]);
  assert.equal(fs.readFileSync(path.join(dirs.games, NAME), "utf8"), "UPLOAD");
  assert.equal((await call("uploads_list")).uploads.length, 0);
});

test("an upload does not take a game file's place unless asked, and then that file goes to the trash", async () => {
  drop("bbbbbbbbbbbbbbbb", "NEWER");
  assert.match((await preview("uploads_apply", { id: "bbbbbbbbbbbbbbbb" })).changes, /Refused/);
  await refuses(registry.byId("uploads_apply").handler({}, { id: "bbbbbbbbbbbbbbbb" }), 409);
  assert.equal(fs.readFileSync(path.join(dirs.games, NAME), "utf8"), "UPLOAD");
  const out = await call("uploads_apply", { id: "bbbbbbbbbbbbbbbb", replace: true });
  assert.ok(out.trash, "the replaced file has a trash entry");
  assert.equal(fs.readFileSync(path.join(dirs.games, NAME), "utf8"), "NEWER");
});

test("an upload is dropped without touching the games folder, and an id that is not there is a 404", async () => {
  drop("cccccccccccccccc");
  await preview("uploads_remove", { id: "cccccccccccccccc" });
  assert.equal((await call("uploads_list")).uploads.length, 1, "the preview dropped nothing");
  assert.deepEqual(await call("uploads_remove", { id: "cccccccccccccccc" }), { deleted: true });
  assert.equal((await call("uploads_list")).uploads.length, 0);
  for (const id of ["uploads_apply", "uploads_remove"]) {
    await refuses(registry.byId(id).preview({}, { id: "dddddddddddddddd" }), 404);
    await refuses(registry.byId(id).handler({}, { id: "../../etc/passwd" }), 404);
  }
});

test("with uploads switched off the list says so, and a write is refused naming the setting that turns it on", async () => {
  try {
    envs.applyServerSettings({ uploadsEnabled: false });
    assert.deepEqual([(await call("uploads_list")).enabled, (await call("uploads_list")).uploads], [false, []]);
    await assert.rejects(registry.byId("uploads_apply").preview({}, { id: "aaaaaaaaaaaaaaaa" }), (err) => err.status === 409 && /settings_set/.test(err.message));
    const { errorResult } = await import("../../src/mcp/envelope.js");
    const sent = await registry.byId("uploads_remove").handler({}, { id: "aaaaaaaaaaaaaaaa" }).catch((err) => JSON.stringify(errorResult(err)));
    assert.match(sent, /settings_set/, "the reason reaches the agent, not a server-failure line");
  } finally {
    envs.applyServerSettings();
  }
});
