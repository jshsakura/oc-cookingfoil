import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { webSession } from "../support/web-session.js";

const root = mkdtempSync(path.join(tmpdir(), "cf-homebrew-esp32-"));
const homebrew = path.join(root, "homebrew");
const put = (rel, body) => {
  mkdirSync(path.dirname(path.join(homebrew, rel)), { recursive: true });
  writeFileSync(path.join(homebrew, rel), body);
};

// Minimal valid 32x32 RGBA PNG icon + valid WASM magic + firmware binary.
const ICON_PNG = await sharp({
  create: { width: 128, height: 128, channels: 4, background: { r: 24, g: 160, b: 220, alpha: 1 } },
}).png().toBuffer();

const WASM_BIN = Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), Buffer.alloc(120, 0xaa)]);
const FW_BIN = Buffer.alloc(4096, 0x55);
const FW_DATA = Buffer.alloc(1024, 0x77);
const SWITCH_NRO = (() => {
  const head = Buffer.alloc(0x100);
  head.write("NRO0", 0x10);
  head.writeUInt32LE(0x100, 0x18);
  const aset = Buffer.alloc(0x38);
  aset.write("ASET", 0);
  aset.writeBigUInt64LE(0x38n, 0x18);
  aset.writeBigUInt64LE(0x4000n, 0x20);
  const nacp = Buffer.alloc(0x4000);
  nacp.write("SwitchTool", 0);
  nacp.write("1.0.0", 0x3060);
  return Buffer.concat([head, aset, nacp]);
})();

put("switch-tool/tool.nro", SWITCH_NRO);
put("wasm-snake/snake.wasm", WASM_BIN);
put("wasm-snake/icon.png", ICON_PNG);
put("wasm-snake/.cookingfoil.json", JSON.stringify({
  platform: "esp32",
  kind: "wasm",
  file: "snake.wasm",
  icon: "icon.png",
  name: "Snake 4",
  description: "Classic WASM-4 snake cartridge.",
  version: "1.2.0",
}));
put("weather-fw/app.bin", FW_BIN);
put("weather-fw/assets.bin", FW_DATA);
put("weather-fw/.cookingfoil.json", JSON.stringify({
  platform: "esp32",
  kind: "firmware",
  chip: "esp32s3",
  board: "ws-amoled-175c",
  file: "app.bin",
  data: "assets.bin",
  name: "Weather Clock",
  description: "AMOLED weather firmware.",
  version: "0.4.1",
  changes: [{ version: "0.4.1", ko: "비가 보입니다.\n빨라졌습니다.", en: "It shows rain.\nIt is faster." }, { version: "0.4.0", en: "First." }, { version: "", ko: "x" }, "broken"],
}));
const FOIL_BIN = Buffer.concat([Buffer.from("FOILAPP1"), Buffer.alloc(300 * 1024, 0x33)]);
const foil = (extra) => JSON.stringify({ platform: "esp32", kind: "foil", file: "game.foil", icon: "icon.png", ...extra });
for (const [dir, extra] of [
  ["foil-open", { name: "Open Foil" }],
  ["foil-bob", { name: "Bob Foil", accounts: ["bob"] }],
  ["foil-google", { name: "Google Foil", accounts: ["google:123"] }],
  ["bad-accounts", { name: "Unreadable List", accounts: "bob" }],
  ["bad-empty", { name: "Empty List", accounts: [] }],
]) {
  put(`${dir}/game.foil`, FOIL_BIN);
  put(`${dir}/icon.png`, ICON_PNG);
  put(`${dir}/.cookingfoil.json`, foil(extra));
}
// Invalid manifests must be ignored cleanly (oversized, missing chip, bootloader/partition).
put("bad-big-wasm/big.wasm", Buffer.alloc(256 * 1024 + 1, 1));
put("bad-big-wasm/.cookingfoil.json", JSON.stringify({ platform: "esp32", kind: "wasm", file: "big.wasm" }));
put("bad-big-fw/big.bin", Buffer.alloc(16 * 1024 * 1024 + 1, 1));
put("bad-big-fw/.cookingfoil.json", JSON.stringify({ platform: "esp32", kind: "firmware", chip: "esp32s3", board: "ws-amoled-175c", file: "big.bin" }));
put("bad-nochip/app.bin", FW_BIN);
put("bad-nochip/.cookingfoil.json", JSON.stringify({ platform: "esp32", kind: "firmware", board: "ws-amoled-175c", file: "app.bin" }));
put("bad-boot/bootloader.bin", FW_BIN);
put("bad-boot/.cookingfoil.json", JSON.stringify({ platform: "esp32", kind: "firmware", chip: "esp32s3", file: "bootloader.bin" }));
put("bad-part/app.bin", FW_BIN);
put("bad-part/partition-table.bin", FW_DATA);
put("bad-part/.cookingfoil.json", JSON.stringify({ platform: "esp32", kind: "firmware", chip: "esp32s3", file: "app.bin", data: "partition-table.bin" }));

Object.assign(process.env, {
  COOK_PORT: "0",
  COOK_DATA_DIR: path.join(root, "data"),
  COOK_GAMES_DIR: path.join(root, "games"),
  COOK_HOMEBREW_DIR: homebrew,
  COOK_AUTH_USERS: "alice:alice-password,bob:bob-password",
  COOK_DEVICE_PAIRING: "true",
  COOK_DEVICE_AUTO_APPROVE: "true",
  COOK_TITLEDB_AUTO_FETCH: "false",
  COOK_PUBLIC_BASE_URL: "",
  COOK_LOCKOUT_TRUST_LOOPBACK: "false",
});
mkdirSync(path.join(root, "games"), { recursive: true });

const store = await import("../../src/security/store.js");
const { readEsp32Manifest } = await import("../../src/meta/homebrew-esp32.js");
const { refreshManual, esp32Enabled } = await import("../../src/routes/homebrew.js");
const { approverName } = await import("../../src/security/link-identity.js");
const { webViews } = await import("../../src/routes/library-info.js");
const { fillTemplate, pageForViews } = await import("../../src/routes/landing.js");
const { default: server } = await import("../../src/index.js");
if (!server.listening) await new Promise((r) => server.once("listening", r));
await refreshManual();
const base = `http://127.0.0.1:${server.address().port}`;

after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
  setTimeout(() => process.exit(), 100);
});

const ALICE = { Authorization: "Basic " + Buffer.from("alice:alice-password").toString("base64") };
async function approve(deviceKey, platform) {
  const asked = await fetch(`${base}/api/pair/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Device-Key": deviceKey, ...ALICE },
    body: JSON.stringify(platform ? { platform } : {}),
  });
  assert.equal(asked.status, 200);
  const status = await (await fetch(`${base}/api/pair/status?deviceKey=${deviceKey}`, { headers: ALICE })).json();
  return { "X-Device-Key": deviceKey, "X-Access-Key": status.accessKey };
}

const ESP32 = await approve("F1".repeat(32), "esp32");
const SWITCH = await approve("F2".repeat(32));
const WEB = await webSession(base, "alice", "alice-password");
const BOB_WEB = await webSession(base, "bob", "bob-password");
const list = async (headers, query = "") => (await (await fetch(`${base}/api/homebrew${query}`, { headers })).json()).homebrew;

test("readEsp32Manifest enforces wasm <= 256KB, firmware <= 5MB + chip, and rejects bootloaders/partitions", () => {
  const badWasm = readEsp32Manifest({ platform: "esp32", kind: "wasm", file: "bad.bin" }, ["bad.bin"], (f) => ({ isFile: () => true, size: 100, mtimeMs: 1 }));
  assert.equal(badWasm.error, "file");

  const bootData = readEsp32Manifest(
    { platform: "esp32", kind: "firmware", chip: "esp32s3", file: "app.bin", data: "partitions.bin" },
    ["app.bin", "partitions.bin"],
    () => ({ isFile: () => true, size: 1024, mtimeMs: 1 }),
  );
  assert.equal(bootData.error, "data");

  const validWasm = readEsp32Manifest(
    { platform: "esp32", kind: "wasm", file: "game.wasm" },
    ["game.wasm"],
    () => ({ isFile: () => true, size: 2048, mtimeMs: 1 }),
  );
  assert.equal(validWasm.kind, "wasm");
  assert.equal(validWasm.chip, null);
  assert.equal(validWasm.board, null);
  assert.equal(validWasm.category, null, "a cartridge is a game, not an app of some kind");

  const file = () => ({ isFile: () => true, size: 2048, mtimeMs: 1 });
  const foilOf = (extra) => readEsp32Manifest({ platform: "esp32", kind: "foil", file: "a.foil", ...extra }, ["a.foil", "a.bin"], file);
  for (const [said, is] of [["learn", "learn"], ["pet", "pet"], ["explore", "explore"], ["media", "media"], ["life", "life"], ["tool", "life"], ["app", "life"], ["play", "explore"], ["game", "explore"], [undefined, "life"]])
    assert.equal(foilOf({ category: said }).category, is, `${said}`);
  for (const said of ["toy", "constructor", 3]) assert.equal(foilOf({ category: said }).error, "category", `${said}`);
  assert.equal(foilOf({ category: "" }).error, "category");
  assert.equal(readEsp32Manifest({ platform: "esp32", kind: "firmware", chip: "esp32s3", file: "a.bin", category: "app" }, ["a.bin"], file).error, "category", "only an app has one");
  assert.equal(readEsp32Manifest({ platform: "esp32", kind: "firmware", chip: "esp32s3", file: "a.bin" }, ["a.bin"], file).category, null);
});

test("firmware says what each version brought, in the language asked for, and what cannot be read is left out", async () => {
  const board = async (lang) => (await list({ ...ESP32, "Accept-Language": lang })).find((r) => r.name === "Weather Clock");
  assert.deepEqual((await board("ko")).changes, [{ version: "0.4.1", text: "비가 보입니다.\n빨라졌습니다." }, { version: "0.4.0", text: "First." }]);
  const en = await board("en");
  assert.equal(en.changes[0].text, "It shows rain.\nIt is faster.");
  assert.equal(en.release_notes, "0.4.1\nIt shows rain.\nIt is faster.\n\n0.4.0\nFirst.");
  assert.ok(!("changes" in (await list(ESP32)).find((r) => r.name === "Snake 4")));
  const files = () => ({ isFile: () => true, size: 100, mtimeMs: 1 });
  assert.equal(readEsp32Manifest({ platform: "esp32", kind: "firmware", chip: "esp32s3", file: "a.bin", changes: "broken" }, ["a.bin"], files).error, undefined);
});

test("ESP32 pairs under platform=esp32, is blocked from Switch library routes, and sees only ESP32 apps", async () => {
  assert.equal(store.devicePlatform("F1".repeat(32)), "esp32");
  assert.equal((await fetch(`${base}/api/library/sections`, { headers: ESP32 })).status, 404);

  const espRows = await list(ESP32);
  assert.deepEqual(espRows.map((r) => r.name).sort(), ["Open Foil", "Snake 4", "Weather Clock"]);
  assert.deepEqual((await list(SWITCH)).map((r) => r.name), ["SwitchTool"]);
  assert.deepEqual((await list(WEB, "?platform=esp32")).map((r) => r.name).sort(), ["Open Foil", "Snake 4", "Weather Clock"]);

  const wasm = espRows.find((r) => r.name === "Snake 4");
  assert.equal(wasm.platform, "esp32");
  assert.equal(wasm.install_type, "esp32");
  assert.equal(wasm.kind, "wasm");
  assert.equal(wasm.chip, null);
  assert.equal(wasm.board, null);
  assert.equal(wasm.version, "1.2.0");
  assert.equal(wasm.description, "Classic WASM-4 snake cartridge.");
  assert.equal(wasm.files.length, 1);
  assert.deepEqual(wasm.files[0], {
    path: "snake.wasm",
    role: "app",
    size: WASM_BIN.length,
    sha256: crypto.createHash("sha256").update(WASM_BIN).digest("hex"),
    url: `/api/homebrew/${wasm.id}/file?path=snake.wasm`,
  });
  assert.match(wasm.icon_url, /format=png/);
  assert.match(wasm.icon_url, /size=xs/);

  const fw = espRows.find((r) => r.name === "Weather Clock");
  assert.equal(fw.kind, "firmware");
  assert.equal(fw.chip, "esp32s3");
  assert.equal(fw.board, "ws-amoled-175c");
  assert.equal(fw.icon_url, null);
  assert.equal(fw.files.length, 2);
  assert.equal(fw.files[0].role, "app");
  assert.equal(fw.files[0].size, FW_BIN.length);
  assert.equal(fw.files[1].role, "data");
  assert.equal(fw.files[1].size, FW_DATA.length);
  assert.equal(fw.size, FW_BIN.length + FW_DATA.length);
});

test("ESP32 icon returns small PNG when asked (WebP default intact) and files download with sha256 ETag; cross-platform download is 404", async () => {
  const espRows = await list(ESP32);
  const wasm = espRows.find((r) => r.name === "Snake 4");
  const fw = espRows.find((r) => r.name === "Weather Clock");
  const nx = (await list(SWITCH))[0];

  const pngRes = await fetch(base + wasm.icon_url, { headers: ESP32 });
  assert.equal(pngRes.status, 200);
  assert.equal(pngRes.headers.get("content-type"), "image/png");
  const pngMeta = await sharp(Buffer.from(await pngRes.arrayBuffer())).metadata();
  assert.equal(pngMeta.format, "png");
  assert.ok(pngMeta.width <= 64 && pngMeta.height <= 64);

  const webpRes = await fetch(`${base}/api/homebrew/${wasm.id}/icon`, { headers: WEB });
  assert.equal(webpRes.status, 200);
  assert.equal(webpRes.headers.get("content-type"), "image/webp");

  const dl = await fetch(base + fw.files[1].url, { headers: ESP32 });
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("etag"), `"${fw.files[1].sha256}"`);
  assert.ok(Buffer.from(await dl.arrayBuffer()).equals(FW_DATA));

  assert.equal((await fetch(`${base}/api/homebrew/${nx.id}/download`, { headers: ESP32 })).status, 404);
  assert.equal((await fetch(`${base}/api/homebrew/${wasm.id}/download`, { headers: SWITCH })).status, 404);
});

test("webViews and landing template expose the ESP32 tab when ESP32 apps exist", async () => {
  assert.equal(esp32Enabled(), true);
  const views = await webViews();
  assert.deepEqual(views.filter((v) => v.startsWith("esp32")), ["esp32", "esp32-home", "esp32-apps", "esp32-homebrew", "esp32-music"]);
  const tpl = fillTemplate((await import("node:fs")).readFileSync(path.join(import.meta.dirname, "../../src/views/landing.html"), "utf8"));
  const shown = pageForViews(tpl, views);
  const hidden = pageForViews(tpl, ["games", "preview"]);
  assert.match(shown, /id="esp32-tab">/);
  assert.match(hidden, /id="esp32-tab" hidden>/);
});

test("readEsp32Manifest validates optional flash bundle with 16mb/32mb partition tables", () => {
  const sizes = {
    "os.bin": 4_200_000,
    "bootloader.bin": 22_000,
    "ota_data_initial.bin": 8_192,
    "updater.bin": 712_000,
    "partition-table-16mb.bin": 3_072,
    "partition-table-32mb.bin": 3_072,
  };
  const statOf = (n) => (sizes[n] ? { isFile: () => true, size: sizes[n] } : null);
  const names = Object.keys(sizes);
  const manifest = {
    platform: "esp32",
    kind: "firmware",
    chip: "esp32s3",
    board: "ws-amoled-175c",
    name: "CookingFoil OS",
    description: "Line 1\nLine 2",
    file: "os.bin",
    flash: {
      app_offset: "0x20000",
      bootloader: { file: "bootloader.bin", offset: "0x0" },
      ota_data: { file: "ota_data_initial.bin", offset: "0xf000" },
      updater: { file: "updater.bin", offset: "0x520000" },
      partitions: {
        offset: "0x8000",
        "16mb": { file: "partition-table-16mb.bin", label: "1.75 (16MB)" },
        "32mb": { file: "partition-table-32mb.bin", label: "1.75C (32MB)" },
      },
    },
  };
  const parsed = readEsp32Manifest(manifest, names, statOf);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.description, "Line 1\nLine 2");
  assert.equal(parsed.flash.app_offset, "0x20000");
  assert.equal(parsed.flash.bootloader.file, "bootloader.bin");
  assert.equal(parsed.flash.partitions["16mb"].file, "partition-table-16mb.bin");
  assert.equal(parsed.flash.partitions["32mb"].file, "partition-table-32mb.bin");

  assert.equal(readEsp32Manifest({ ...manifest, flash: { ...manifest.flash, bootloader: { file: "missing.bin", offset: "0x0" } } }, names, statOf).error, "flash");
  assert.equal(readEsp32Manifest({ ...manifest, flash: { ...manifest.flash, bootloader: { file: "bootloader.bin", offset: "bad" } } }, names, statOf).error, "flash");
  assert.equal(readEsp32Manifest({ platform: "esp32", kind: "wasm", file: "g.wasm", flash: manifest.flash }, ["g.wasm", ...names], (n) => (n === "g.wasm" ? { isFile: () => true, size: 1000 } : statOf(n))).error, "flash");
});

test("an app whose manifest names accounts is shown and served to those accounts and their consoles only", async () => {
  const names = async (headers, query) => (await list(headers, query)).map((r) => r.name);
  assert.ok(!(await names(WEB, "?platform=esp32")).includes("Bob Foil"));
  const mine = (await list(BOB_WEB, "?platform=esp32")).find((r) => r.name === "Bob Foil");
  assert.equal(mine.kind, "foil");
  assert.equal(mine.size, FOIL_BIN.length);
  assert.ok(!("accounts" in mine), "who else sees it stays on the server");

  const at = (what, headers) => fetch(`${base}/api/homebrew/${mine.id}/${what}`, { headers });
  for (const what of ["download", "icon", "files", "bundle", "file?path=game.foil"]) {
    assert.equal((await at(what, BOB_WEB)).status, 200, what);
    assert.equal((await at(what, WEB)).status, 404, what);
    assert.equal((await at(what, ESP32)).status, 404, what);
  }

  // The console follows the account that holds it.
  const key = "F1".repeat(32);
  const before = store.deviceAddedBy(key);
  store.setDeviceOwner(key, "bob");
  assert.ok((await names(ESP32)).includes("Bob Foil"));
  const got = await at("download", ESP32);
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(FOIL_BIN));
  store.setDeviceOwner(key, before);
  assert.ok(!(await names(ESP32)).includes("Bob Foil"));
});

test("approverName: the console's holder first, a Google account as google:<sub>, nobody without a sign-in", () => {
  const google = { state: "bound", owner: { kind: "google", id: "123" } };
  assert.equal(approverName({ pairedDevice: "x", deviceOwner: google, auth: { user: "alice" } }), "google:123");
  assert.equal(approverName({ pairedDevice: "x", deviceOwner: { state: "unbound" }, auth: { user: "alice" } }), null);
  assert.equal(approverName({ webUser: { kind: "google", sub: "123" }, auth: { user: "google:123" } }), "google:123");
  assert.equal(approverName({ auth: { user: "bob" } }), "bob");
  assert.equal(approverName({ directSub: { acct: { kind: "google", id: "123" }, dev: "x" } }), "google:123");
  assert.equal(approverName({}), null);
});

test("a song is an app of its own kind, in the formats the player reads", () => {
  const read = (file, size = 100) => readEsp32Manifest({ platform: "esp32", kind: "music", file }, [file], () => ({ isFile: () => true, size }));
  for (const file of ["a.opus", "a.mp3", "a.flac", "a.WAV"]) assert.equal(read(file).kind, "music", file);
  for (const file of ["a.ogg", "a.foil", "a.exe"]) assert.equal(read(file).error, "file", file);
  assert.equal(read("a.opus", 64 * 1024 * 1024 + 1).error, "file");
});

test("accounts that cannot be read, or an oversized .foil, leave the app out for everyone", () => {
  const read = (extra, size = 100) => readEsp32Manifest({ platform: "esp32", kind: "foil", file: "g.foil", ...extra }, ["g.foil"], () => ({ isFile: () => true, size }));
  for (const accounts of ["bob", [], [""], [1], null, {}]) assert.equal(read({ accounts }).error, "accounts");
  assert.equal(read({}, 0x100000000).error, "file");
  assert.equal(read({}, 200 * 1024 * 1024).error, undefined);
  assert.equal(read({}).accounts, null);
});

test("a firmware says which consoles its board plays, and nothing else may", () => {
  const stat = () => ({ isFile: () => true, size: 100 });
  const read = (more) => readEsp32Manifest({ platform: "esp32", kind: "firmware", chip: "esp32s3", file: "os.bin", ...more }, ["os.bin", "a.wasm"], stat);
  assert.deepEqual(read({ systems: ["gb", "nes", "gb"] }).systems, ["gb", "nes"]);
  assert.equal(read({}).systems, null);
  for (const systems of ["gb", [1], ["../gb"], Array(65).fill("gb")]) assert.equal(read({ systems }).error, "systems");
  assert.equal(read({ kind: "wasm", file: "a.wasm", systems: ["gb"] }).error, "systems");
});
