import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipStore } from "../../src/helpers/zip-store.js";
import { webSession } from "../support/web-session.js";
import { sfo } from "./fixtures/vita-card.js";

// A Vita game is sent to a Vita only, as one file or as the whole game, and Vita games take 잘 돼요 / 안 돼요 votes.
const root = mkdtempSync(path.join(tmpdir(), "cf-vita-sends-"));
const dir = (name) => { const p = path.join(root, name); mkdirSync(p, { recursive: true }); return p; };
const vita = dir("vita");
const when = new Date(2024, 0, 1);
const put = (rel, body) => { mkdirSync(path.dirname(path.join(vita, rel)), { recursive: true }); writeFileSync(path.join(vita, rel), body); };
const param = sfo([["TITLE", "Alpha"], ["TITLE_ID", "PCSE00001"], ["APP_VER", "01.00"], ["CONTENT_ID", "UP0001-PCSE00001_00-0000000000000000"]]);
put("Alpha [PCSE00001]/Alpha [PCSE00001].vpk", zipStore([{ name: "eboot.bin", data: Buffer.from("alpha") }, { name: "sce_sys/param.sfo", data: param }], when));
put("Alpha [PCSE00001]/Alpha [PCSE00001] [DLC].zip", zipStore([{ name: "addcont/PCSE00001/DLC1/a.dat", data: Buffer.from("1") }], when));
Object.assign(process.env, {
  COOK_PORT: "0", COOK_DATA_DIR: dir("data"), COOK_GAMES_DIR: dir("games"), COOK_VITA_DIR: vita,
  COOK_AUTH_USERS: "alice:alice-password", COOK_DEVICE_PAIRING: "true", COOK_DEVICE_AUTO_APPROVE: "true",
  COOK_TITLEDB_AUTO_FETCH: "false", COOK_PUBLIC_BASE_URL: "", COOK_LOCKOUT_TRUST_LOOPBACK: "false",
});
const { default: server } = await import("../../src/index.js");
if (!server.listening) await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
  setTimeout(() => process.exit(), 100);
});

const ALICE = "Basic " + Buffer.from("alice:alice-password").toString("base64");
const VITA_KEY = "C1".repeat(32);
const SWITCH_KEY = "C2".repeat(32);
async function pair(deviceKey, platform) {
  await fetch(`${base}/api/pair/request`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Device-Key": deviceKey, Authorization: ALICE },
    body: JSON.stringify(platform ? { platform } : {}),
  });
  const status = await (await fetch(`${base}/api/pair/status?deviceKey=${deviceKey}`, { headers: { Authorization: ALICE } })).json();
  return { "X-Device-Key": deviceKey, "X-Access-Key": status.accessKey };
}
const VITA = await pair(VITA_KEY, "vita");
const SWITCH = await pair(SWITCH_KEY);
const post = (url, headers, body) => fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const web = await webSession(base, "alice", "alice-password");
const send = (deviceKey, body) => post("/pair/api/sends", web, { deviceKey, ...body });

test("votes: a Vita game takes a vote under its title id, an unknown one is 404", async () => {
  const r = await post("/api/votes/vita/PCSE00001", VITA, { vote: "up" });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { up: 1, down: 0, mine: "up" });
  const again = await (await fetch(`${base}/api/votes/vita/PCSE00001`, { headers: VITA })).json();
  assert.deepEqual(again, { up: 1, down: 0, mine: "up" });
  assert.equal((await post("/api/votes/vita/PCSE99999", VITA, { vote: "up" })).status, 404);
});

test("sends: a Vita file or the whole game goes to a Vita, and the Vita reads them in its queue", async () => {
  const one = await send(VITA_KEY, { platform: "vita", id: "PCSE00001", kind: "dlc" });
  assert.equal(one.status, 200, await one.clone().text());
  const whole = await send(VITA_KEY, { platform: "vita", id: "PCSE00001" });
  assert.equal(whole.status, 200);
  const listed = await fetch(`${base}/api/device/sends`, { headers: VITA });
  assert.equal(listed.status, 200, await listed.clone().text());
  const items = (await listed.json()).items;
  assert.equal(items.length, 2);
  const file = items.find((i) => i.kind === "dlc");
  assert.equal(file.platform, "vita");
  assert.equal(file.titleId, "PCSE00001");
  assert.match(file.url, /\/api\/vita\/library\/PCSE00001\/dlc$/);
  const game = items.find((i) => !i.kind);
  assert.equal(game.titleId, "PCSE00001");
  assert.equal(game.url, undefined, "the whole game has no single address: the Vita lists the library");
  assert.equal((await send(VITA_KEY, { platform: "vita", id: "PCSE00001", kind: "dlc" })).status, 200, "the same file twice is one item");
  assert.equal((await (await fetch(`${base}/api/device/sends`, { headers: VITA })).json()).items.length, 2);
});

test("sends: each platform's console takes only its own games, and bad asks are refused", async () => {
  assert.equal((await send(SWITCH_KEY, { platform: "vita", id: "PCSE00001" })).status, 400, "a Switch takes no Vita game");
  assert.equal((await send(VITA_KEY, { path: "Game/Some Game [0100000000010000][v0].nsp" })).status, 400, "a Vita takes no Switch file");
  assert.equal((await send(VITA_KEY, { platform: "vita", id: "PCSE99999" })).status, 404);
  assert.equal((await send(VITA_KEY, { platform: "vita", id: "PCSE00001", kind: "patch" })).status, 404, "this game has no patch");
  assert.equal((await send(VITA_KEY, { platform: "vita", id: "PCSE00001", kind: "zip" })).status, 400);
  assert.equal((await send(VITA_KEY, { platform: "vita", id: "../x" })).status, 400);
});
