import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { zipStore } from "../../src/helpers/zip-store.js";
import { sfo } from "./fixtures/vita-card.js";
import { webSession } from "../support/web-session.js";

// /api/homebrew is one list filtered by the console's platform: a Vita gets the .vpk apps only, a Switch, the web
// signed in with no console the Switch apps only, and an app of the other platform is not there to fetch.
const root = mkdtempSync(path.join(tmpdir(), "cf-homebrew-vita-"));
const homebrew = path.join(root, "homebrew");
const put = (rel, body) => {
  mkdirSync(path.dirname(path.join(homebrew, rel)), { recursive: true });
  writeFileSync(path.join(homebrew, rel), body);
};

function fakeNro(name, version) {
  const head = Buffer.alloc(0x100);
  head.write("NRO0", 0x10);
  head.writeUInt32LE(0x100, 0x18);
  const aset = Buffer.alloc(0x38);
  aset.write("ASET", 0);
  aset.writeBigUInt64LE(0x38n, 0x18);
  aset.writeBigUInt64LE(0x4000n, 0x20);
  const nacp = Buffer.alloc(0x4000);
  nacp.write(name, 0);
  nacp.write(version, 0x3060);
  return Buffer.concat([head, aset, nacp]);
}

const ICON = Buffer.from("not really a png");
const VPK = zipStore([
  { name: "eboot.bin", data: Buffer.from("eboot") },
  { name: "sce_sys/param.sfo", data: sfo([["TITLE", "Free TV"], ["TITLE_ID", "FREETV001"], ["APP_VER", "02.02"], ["CATEGORY", "gd"]]) },
  { name: "sce_sys/icon0.png", data: ICON },
], new Date(2024, 0, 1), { deflate: true });
put("tool/tool.nro", fakeNro("Tool", "1.4.0"));
put("freetv/FreeTV.vpk", VPK);
put("freetv/.cookingfoil.json", JSON.stringify({ platform: "vita" }));
const RETRO = zipStore([
  { name: "eboot.bin", data: Buffer.from("retro") },
  { name: "sce_sys/param.sfo", data: sfo([["TITLE", "RetroArch"], ["TITLE_ID", "RETROVITA"], ["APP_VER", "00.00"], ["CATEGORY", "gd"]]) },
], new Date(2024, 0, 1), { deflate: true });
put("retroarch/RetroArch.vpk", RETRO);
put("retroarch/.cookingfoil.json", JSON.stringify({ platform: "vita", display_version: " 1.22.2 " }));
const PLUGIN = Buffer.from("SCE\0 a plugin body");
put("lanl/livearea_nolimits.suprx", PLUGIN);
put("lanl/.cookingfoil.json", JSON.stringify({ platform: "vita", kind: "plugin", file: "livearea_nolimits.suprx", sections: ["*main"],
  name: "LiveArea No Limits", display_version: "2.1.0", required: true, source_url: "https://github.com/example/plugin/releases/tag/v2.1.0" }));
for (const [folder, bad] of [["escape", { install_path: "ur0:tai/../../id.dat" }], ["elsewhere", { install_path: "ux0:data/x.suprx" }],
  ["nosection", { sections: [] }], ["badsection", { sections: ["main\n*KERNEL"] }], ["outside", { file: "../lanl/livearea_nolimits.suprx" }]]) {
  put(`${folder}/x.suprx`, "x");
  put(`${folder}/.cookingfoil.json`, JSON.stringify({ platform: "vita", kind: "plugin", file: "x.suprx", sections: ["*main"], ...bad }));
}
put("broken/broken.vpk", "not a zip");
put("broken/.cookingfoil.json", JSON.stringify({ platform: "vita" }));

Object.assign(process.env, {
  COOK_PORT: "0", COOK_DATA_DIR: path.join(root, "data"), COOK_GAMES_DIR: path.join(root, "games"), COOK_HOMEBREW_DIR: homebrew,
  COOK_AUTH_USERS: "alice:alice-password", COOK_DEVICE_PAIRING: "true", COOK_DEVICE_AUTO_APPROVE: "true",
  COOK_TITLEDB_AUTO_FETCH: "false", COOK_PUBLIC_BASE_URL: "", COOK_LOCKOUT_TRUST_LOOPBACK: "false",
});
mkdirSync(path.join(root, "games"), { recursive: true });
const { refreshManual, homebrewRouter } = await import("../../src/routes/homebrew.js");
const { default: server } = await import("../../src/index.js");
if (!server.listening) await new Promise((r) => server.once("listening", r));
await refreshManual();
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
  // The whole server runs in this process and keeps its timers: the file ends here once its tests are done.
  setTimeout(() => process.exit(), 100);
});

const ALICE = { Authorization: "Basic " + Buffer.from("alice:alice-password").toString("base64") };
async function approve(deviceKey, platform) {
  const asked = await fetch(`${base}/api/pair/request`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Device-Key": deviceKey, ...ALICE }, body: JSON.stringify(platform ? { platform } : {}),
  });
  assert.equal(asked.status, 200);
  const status = await (await fetch(`${base}/api/pair/status?deviceKey=${deviceKey}`, { headers: ALICE })).json();
  return { "X-Device-Key": deviceKey, "X-Access-Key": status.accessKey };
}
const VITA = await approve("E1".repeat(32), "vita");
const SWITCH = await approve("E2".repeat(32));
const WEB = await webSession(base, "alice", "alice-password");
const list = async (headers, query = "") => (await (await fetch(`${base}/api/homebrew${query}`, { headers })).json()).homebrew;

test("a Vita gets its .vpk apps only, with what it installs them by, and without ?with=titles", async () => {
  const rows = await list(VITA);
  assert.deepEqual(rows.map((r) => r.title_id).sort(), ["FREETV001", "RETROVITA"], "the Switch .nro and the .vpk that is no Vita app are left out");
  const app = rows.find((r) => r.title_id === "FREETV001");
  assert.equal(app.display_version, null, "no display version unless the folder gives one");
  assert.equal(app.install_type, "vpk");
  assert.equal(app.title_id, "FREETV001");
  assert.equal(app.name, "Free TV");
  assert.equal(app.version, "02.02");
  assert.equal(app.size, VPK.length);
  assert.equal(app.hash, crypto.createHash("sha256").update(VPK).digest("hex"));
  assert.equal(app.download_url, `/api/homebrew/${app.id}/download`);
  assert.match(app.icon_url, new RegExp(`^/api/homebrew/${app.id}/icon`));
  for (const field of ["install_path", "install_dir", "files", "archive", "bundle_url", "forwarder_title_id"]) assert.equal(app[field], null, field);
  assert.deepEqual(await list(VITA, "?with=titles"), rows);
});

test("an app whose APP_VER says nothing shows the folder's display version, and is still installed by APP_VER", async () => {
  const retro = (await list(VITA)).find((r) => r.title_id === "RETROVITA");
  assert.equal(retro.version, "00.00");
  assert.equal(retro.display_version, "1.22.2");
  assert.equal(retro.hash, crypto.createHash("sha256").update(RETRO).digest("hex"));
});

test("a Vita takes its .vpk whole or in pieces, under the ETag of its hash, and its icon", async () => {
  const app = (await list(VITA)).find((r) => r.title_id === "FREETV001");
  const whole = await fetch(base + app.download_url, { headers: VITA });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("etag"), `"${app.hash}"`);
  assert.ok(Buffer.from(await whole.arrayBuffer()).equals(VPK));
  const piece = await fetch(base + app.download_url, { headers: { ...VITA, Range: "bytes=4-9" } });
  assert.equal(piece.status, 206);
  assert.ok(Buffer.from(await piece.arrayBuffer()).equals(VPK.subarray(4, 10)));
  assert.equal((await fetch(base + app.icon_url, { headers: VITA })).status, 200);
});

test("a .vpk with no icon0.png lists no icon address, so a Vita never asks for one that is not there", async () => {
  const retro = (await list(VITA)).find((r) => r.title_id === "RETROVITA");
  assert.equal(retro.icon_url, null);
});

test("a Switch, and the web with no console, get the Switch apps only, and a Switch no .vpk to fetch", async () => {
  const vpk = (await list(VITA)).find((r) => r.title_id === "FREETV001");
  for (const [who, headers] of [["a Switch", SWITCH], ["the web", WEB]]) {
    const res = await fetch(`${base}/api/homebrew?with=titles`, { headers });
    assert.equal(res.status, 200, `${who}: ${await res.clone().text()}`);
    const rows = (await res.json()).homebrew;
    assert.deepEqual(rows.map((r) => r.name), ["Tool"], who);
    assert.equal(rows.some((r) => r.install_type === "vpk"), false, who);
    assert.equal((await fetch(`${base}/api/homebrew/${vpk.id}/download`, { headers })).status, headers === SWITCH ? 404 : 200, who);
  }
  const [nro] = await list(SWITCH);
  assert.equal((await fetch(`${base}/api/homebrew/${nro.id}/download`, { headers: VITA })).status, 404, "a Vita never gets a .nro");
  assert.equal((await fetch(`${base}/api/homebrew/${nro.id}/download`, { headers: SWITCH })).status, 200);
  const escape = await fetch(`${base}/api/homebrew/m-..%2F..%2Fetc/download`, { headers: VITA });
  assert.ok([400, 404].includes(escape.status), `an id is never a path: ${escape.status}`);
});

test("a Vita that asks gets its plugins after its apps, with where each goes and under which sections", async () => {
  assert.equal((await list(VITA)).some((r) => r.install_type === "plugin"), false, "not without ?with=plugins: an older client would take it for an app");
  const rows = await list(VITA, "?with=plugins");
  const plugins = rows.filter((r) => r.install_type === "plugin");
  assert.deepEqual(plugins.map((r) => r.file_name), ["livearea_nolimits.suprx"], "a plugin whose manifest a console may not trust is left out");
  assert.equal(rows.at(-1).install_type, "plugin", "after the apps");
  const [p] = plugins;
  assert.deepEqual(
    { name: p.name, sections: p.sections, install_path: p.install_path, kernel: p.kernel, required: p.required, display_version: p.display_version, source_url: p.source_url, size: p.size, version: p.version, title_id: p.title_id, icon_url: p.icon_url },
    { name: "LiveArea No Limits", sections: ["*main"], install_path: "ur0:tai/livearea_nolimits.suprx", kernel: false, required: true, display_version: "2.1.0", source_url: "https://github.com/example/plugin/releases/tag/v2.1.0", size: PLUGIN.length, version: null, title_id: null, icon_url: null },
  );
  assert.equal(p.hash, crypto.createHash("sha256").update(PLUGIN).digest("hex"));
  const piece = await fetch(base + p.download_url, { headers: { ...VITA, Range: "bytes=0-3" } });
  assert.equal(piece.status, 206);
  assert.equal(piece.headers.get("etag"), `"${p.hash}"`);
  assert.ok(Buffer.from(await piece.arrayBuffer()).equals(PLUGIN.subarray(0, 4)));
});

test("the web that asks for the Vita sees what a Vita sees, and fetches its icons and .vpks", async () => {
  const rows = await list(WEB, "?platform=vita&with=plugins");
  const vita = await list(VITA, "?with=plugins");
  assert.deepEqual(rows.map((r) => r.id), vita.map((r) => r.id));
  const app = rows.find((r) => r.title_id === "FREETV001");
  assert.equal((await fetch(base + app.icon_url, { headers: WEB })).status, 200);
  assert.equal((await fetch(base + app.download_url, { headers: WEB })).status, 200);
  assert.equal((await fetch(base + app.download_url, { headers: SWITCH })).status, 404, "a Switch fetches none");
  assert.deepEqual((await list(WEB, "?platform=nope")).map((r) => r.name), ["Tool"], "any other value is the Switch");
  assert.deepEqual((await list(SWITCH, "?platform=vita")).map((r) => r.name), ["Tool"], "a console sees its own platform whatever it asks");
});

test("a Switch and the web never see a plugin among the Switch's apps, and a Switch cannot fetch one", async () => {
  const [p] = (await list(VITA, "?with=plugins")).filter((r) => r.install_type === "plugin");
  for (const [who, headers] of [["a Switch", SWITCH], ["the web", WEB]]) {
    const rows = (await (await fetch(`${base}/api/homebrew?with=plugins,titles`, { headers })).json()).homebrew;
    assert.equal(rows.some((r) => r.install_type === "plugin"), false, who);
    assert.equal((await fetch(base + p.download_url, { headers })).status, headers === SWITCH ? 404 : 200, who);
  }
});

test("on the direct address a console still gets only its own platform's, by the console its token names", async () => {
  const app = express();
  app.use((req, _res, next) => { req.directSub = { dev: req.get("x-device-key") }; next(); });
  app.use("/api/homebrew", homebrewRouter());
  const lane = app.listen(0, "127.0.0.1");
  await new Promise((r) => lane.once("listening", r));
  const at = `http://127.0.0.1:${lane.address().port}/api/homebrew`;
  const status = async (id, who) => (await fetch(`${at}/${id}/download`, { headers: { "X-Device-Key": who["X-Device-Key"], Connection: "close" } })).status;
  const vpk = (await list(VITA)).find((r) => r.title_id === "FREETV001");
  const [nro] = await list(SWITCH);
  assert.deepEqual([await status(vpk.id, VITA), await status(vpk.id, SWITCH), await status(nro.id, SWITCH), await status(nro.id, VITA)], [200, 404, 200, 404]);
  lane.close();
});

test("a plugin's row carries its votes, so one given is there when the list is read again", async () => {
  const plugin = (rows) => rows.find((r) => r.install_type === "plugin");
  const before = plugin(await list(VITA, "?with=plugins"));
  const res = await fetch(`${base}/api/votes/homebrew/${before.id}`, { method: "POST", headers: { ...VITA, "Content-Type": "application/json" }, body: JSON.stringify({ vote: "up" }) });
  assert.equal(res.status, 200, await res.text());
  const row = plugin(await list(VITA, "?with=plugins"));
  assert.notDeepEqual({ ...row }, { ...before }, "the vote shows on the row");
});
