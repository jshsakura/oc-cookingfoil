import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import sharp from "sharp";
import { freePort } from "../support/free-port.js";
import { adminSession, webSession } from "../support/web-session.js";
import { readFoil } from "../../src/meta/foil-pack.js";
import { nameFromFile } from "../../src/meta/song.js";
import { downloadName, slugOf, takesEsp32 } from "../../src/routes/admin/esp32-place.js";
import { guessUpload } from "../../src/routes/admin/upload-guess.js";
import { splitUnits } from "../../src/routes/admin/upload-flow.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cf-esp32-up-"));
const noFfmpeg = spawnSync("ffmpeg", ["-version"]).error ? "ffmpeg is not installed" : false;

/** A .foil of these pieces, as tools/foil/build.py packs them. */
function foil(pieces) {
  const list = Object.entries(pieces).map(([name, data]) => [name, Buffer.from(data)]);
  const table = [], body = [];
  let at = 12 + 32 * list.length;
  for (const [name, data] of list) {
    const z = zlib.deflateSync(data);
    const packed = z.length < data.length ? z : data;
    const row = Buffer.alloc(32);
    row.write(name);
    [at, packed.length, data.length].forEach((v, i) => row.writeUInt32LE(v, 20 + i * 4));
    table.push(row);
    body.push(packed);
    at += packed.length;
  }
  const head = Buffer.alloc(12);
  head.write("FOILAPP1");
  head.writeUInt16LE(list.length, 8);
  return Buffer.concat([head, ...table, ...body]);
}
const app = (about) => foil({ ...(about ? { "app.json": JSON.stringify(about) } : {}), "app.wasm": "\0asm".padEnd(200, "x") });

test("a .foil says its id, name and version, and one that is cut short or no pack is refused", async () => {
  const at = path.join(root, "a.foil");
  const read = async (data) => { fs.writeFileSync(at, data); return readFoil(at); };
  assert.deepEqual(await read(app({ id: "clock", name: { ko: "시계", en: "Clock" }, version: "0.1.0", summary: "s".repeat(300) })), { id: "clock", name: "시계", version: "0.1.0", summary: "s".repeat(300), category: null });
  assert.equal((await read(app({ id: "reader", category: "learn" }))).category, "learn");
  assert.equal((await read(app({ id: "reader", category: "app" }))).category, "life");
  assert.equal((await read(app({ id: "reader", category: "toy" }))).category, null);
  assert.deepEqual(await read(app(null)), { id: null, name: null, version: null, summary: null, category: null });
  assert.equal((await read(app({ id: "../up" }))).id, null);
  assert.equal(await read(app({ id: "clock" }).subarray(0, -4)), null);
  assert.equal(await read(foil({ "app.json": "{}" })), null);
  assert.equal(await read(Buffer.from("FOILAPP1")), null);
  assert.equal(await read(Buffer.alloc(0)), null);
});

test("names out of file names, and which uploads are an ESP32 console's", () => {
  assert.deepEqual(nameFromFile("01. Some One - A - B.mp3"), { artist: "Some One", title: "A - B" });
  assert.deepEqual(nameFromFile("창가의_고양이.flac"), { artist: null, title: "창가의 고양이" });
  assert.equal(slugOf("Neon Lounge!!"), "neon-lounge");
  assert.equal(slugOf("고양이"), "");
  assert.equal(downloadName("AC/DC: 밤?", "Cat"), "Cat - AC_DC_ 밤_.opus");
  assert.equal(downloadName("..", null), "_.opus");
  assert.ok(takesEsp32([{ rel: "a.mp3" }, { rel: "x/b.FOIL" }]));
  assert.ok(!takesEsp32([{ rel: "a.mp3" }, { rel: "b.nro" }]));
  assert.ok(!takesEsp32([]));
  assert.deepEqual(guessUpload({ names: ["a.mp3", "b.foil"], systems: [] }), { kind: "esp32" });
  assert.equal(splitUnits({ kind: "esp32", names: ["a.mp3", "b.mp3"] }).length, 2);
});

test("songs and .foil apps are placed, changed, shared and replaced from the admin page", { skip: noFfmpeg, timeout: 120_000 }, async () => {
  const PORT = await freePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  const dirs = Object.fromEntries(["data", "games", "homebrew"].map((d) => [d, path.join(root, d)]));
  for (const d of Object.values(dirs)) fs.mkdirSync(d);
  const child = spawn(process.execPath, ["./src/index.js"], {
    cwd: path.join(import.meta.dirname, "../.."), stdio: "ignore",
    env: { ...process.env, COOK_STORAGE_DIR: "", COOK_PORT: String(PORT), COOK_DATA_DIR: dirs.data, COOK_GAMES_DIR: dirs.games, COOK_HOMEBREW_DIR: dirs.homebrew,
      COOK_AUTH_USERS: "alice:alice-password,bob:bob-password", COOK_ADMIN_PASSWORD: "admin-password-123", COOK_TITLEDB_AUTO_FETCH: "false" },
  });
  try {
    for (let i = 0; ; i++) {
      if (await fetch(`${BASE}/healthz`).then((r) => r.ok, () => false)) break;
      assert.ok(i < 240 && child.exitCode === null, "server did not start");
      await new Promise((r) => setTimeout(r, 250));
    }
    const admin = await adminSession(BASE, "alice", "alice-password", "admin-password-123");
    const bob = await webSession(BASE, "bob", "bob-password");
    const send = async (name, data, fields = {}) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      fd.append("files", new Blob([data]), name);
      const r = await fetch(`${BASE}/admin/api/upload/homebrew`, { method: "POST", headers: { ...admin, "Accept-Language": "en" }, body: fd });
      return { status: r.status, ...(await r.json()) };
    };
    const info = async (body) => {
      const r = await fetch(`${BASE}/admin/api/homebrew/esp32/info`, { method: "POST", headers: { ...admin, "Content-Type": "application/json", "Accept-Language": "en" }, body: JSON.stringify(body) });
      return { status: r.status, ...(await r.json()) };
    };
    const listed = async (id) => (await (await fetch(`${BASE}/admin/api/homebrew/apps`, { headers: admin })).json()).apps.find((a) => a.id === id);
    const seenBy = async (who) => (await (await fetch(`${BASE}/api/homebrew?platform=esp32`, { headers: who })).json()).homebrew.map((a) => a.name);
    const probe = (file) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", file]));

    // A stereo MP3 with tags and a cover becomes one small mono Opus file that keeps them.
    const cover = path.join(root, "c.png");
    await sharp({ create: { width: 640, height: 480, channels: 3, background: "#c33" } }).png().toFile(cover);
    const mp3 = path.join(root, "s.mp3");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=d=4", "-i", cover, "-map", "0", "-map", "1", "-ac", "2", "-b:a", "256k", "-c:v", "copy", "-disposition:v", "attached_pic", "-metadata", "title=밤 = 길; #1", "-metadata", "artist=Cat", mp3]);
    let r = await send("whatever.mp3", fs.readFileSync(mp3));
    assert.equal(r.status, 201, JSON.stringify(r));
    const song = r.placed[0];
    assert.equal(song.name, "밤 = 길; #1");
    assert.ok(song.size < song.before / 3, `${song.before} -> ${song.size}`);
    const dir = path.join(dirs.homebrew, song.folder);
    const manifest = () => JSON.parse(fs.readFileSync(path.join(dir, ".cookingfoil.json"), "utf8"));
    const opus = path.join(dir, manifest().file);
    let said = probe(opus);
    assert.equal(said.streams[0].codec_name, "opus");
    assert.equal(said.streams[0].channels, 1);
    assert.equal(said.streams[0].tags.title ?? said.streams[0].tags.TITLE, "밤 = 길; #1");
    assert.deepEqual([said.streams[1].width, said.streams[1].height], [300, 300]);

    // It is its uploader's alone, until it is shared.
    assert.deepEqual(manifest().accounts, ["alice"]);
    assert.deepEqual(await seenBy(admin), ["밤 = 길; #1"]);
    assert.deepEqual(await seenBy(bob), []);
    assert.equal((await listed(song.id)).shared, false);
    assert.equal((await fetch(`${BASE}${(await listed(song.id)).icon_url}`, { headers: admin })).status, 200);

    // The same file again is refused; a new title goes into the file and the sound stays as it is.
    assert.equal((await send("other-name.mp3", fs.readFileSync(mp3))).status, 409);
    const sound = () => execFileSync("ffmpeg", ["-v", "error", "-i", opus, "-map", "0:a", "-c", "copy", "-f", "md5", "-"]).toString();
    const before = sound();
    assert.equal((await info({ id: song.id, name: "새 제목", shared: true })).status, 200);
    said = probe(opus);
    assert.equal(said.streams[0].tags.title ?? said.streams[0].tags.TITLE, "새 제목");
    assert.equal(said.streams[0].tags.artist ?? said.streams[0].tags.ARTIST, "Cat");
    assert.equal(said.streams.length, 2);
    assert.equal(sound(), before);
    assert.deepEqual(await seenBy(bob), ["새 제목"]);
    assert.equal((await info({ id: song.id, name: "  " })).status, 400);
    assert.equal((await info({ id: "m-000000000000", name: "x" })).status, 400);

    // It is downloaded under a name a person can read.
    const got = await fetch(`${BASE}/admin/api/homebrew/esp32/file?id=${song.id}`, { headers: admin });
    assert.match(got.headers.get("content-disposition"), new RegExp(encodeURIComponent("새 제목")));
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), fs.readFileSync(opus));
    assert.notEqual((await fetch(`${BASE}/admin/api/homebrew/esp32/file?id=${song.id}`, { headers: bob })).status, 200);

    // Another cover, in the folder and in the file.
    const pic = await fetch(`${BASE}/admin/api/homebrew/esp32/icon?id=${song.id}`, { method: "POST", headers: { ...admin, "Content-Type": "image/png" }, body: await sharp({ create: { width: 400, height: 400, channels: 3, background: "#3c3" } }).png().toBuffer() });
    assert.equal(pic.status, 200);
    assert.equal(probe(opus).streams.length, 2);
    assert.equal((await fetch(`${BASE}/admin/api/homebrew/esp32/icon?id=${song.id}`, { method: "POST", headers: { ...admin, "Content-Type": "image/png" }, body: "no picture" })).status, 400);

    // What is no song says so, a playlist naming a file of the server among them.
    r = await send("bad.mp3", `#EXTM3U\n#EXTINF:1,\n${mp3}\n`);
    assert.equal(r.status, 400);
    assert.match(r.error, /bad\.mp3 is not a music file/);

    // An app, then its new version: what was typed stays, the old file is in the trash.
    r = await send("Clock Thing.foil", app({ id: "clock", name: "Clock", version: "1.0" }), { shared: "true" });
    assert.equal(r.status, 201, JSON.stringify(r));
    const clock = r.placed[0];
    assert.equal(clock.folder, "foil-clock");
    assert.equal((await info({ id: clock.id, name: "시계", description: "한 줄\n두 줄" })).status, 200);
    r = await send("clock-v2.foil", app({ id: "clock", name: "Clock", version: "1.1" }));
    assert.equal(r.placed?.[0].replaced, true, JSON.stringify(r));
    let now = await listed(clock.id);
    assert.deepEqual([now.name, now.version, now.description, now.shared], ["시계", "1.1", "한 줄\n두 줄", true]);
    r = await send("x.foil", app(null), { replace: clock.id });
    assert.equal(r.status, 201, JSON.stringify(r));
    now = await listed(clock.id);
    assert.deepEqual([now.name, now.version, now.file_name], ["시계", null, "clock-thing.foil"]);
    assert.deepEqual(fs.readdirSync(path.join(dirs.homebrew, "foil-clock")).sort(), [".cookingfoil.json", "clock-thing.foil"]);
    assert.equal((await send("x.foil", app(null), { replace: song.id })).status, 400);
    assert.equal((await send("broken.foil", "FOILAPP1")).status, 400);

    // The same from the web page: an admin's plain sign-in is enough, the picture and the typed names win over the file's own.
    const alice = await webSession(BASE, "alice", "alice-password");
    const site = async (who, url, body, headers = {}) => {
      const r = await fetch(`${BASE}/api/esp32${url}`, { method: body === undefined ? "GET" : "POST", headers: { ...who, "Accept-Language": "en", "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
      return { status: r.status, ...(await r.json()) };
    };
    const piece = async (name, data) => {
      const { id } = await site(alice, "/chunks", { name, size: data.length, lastModified: 1 });
      const r = await fetch(`${BASE}/api/esp32/chunks/${id}?offset=0`, { method: "PUT", headers: { ...alice, "Content-Type": "application/octet-stream" }, body: data });
      assert.equal(r.status, 200);
      return id;
    };
    const wide = await sharp({ create: { width: 200, height: 100, channels: 3, background: "#0a0" } }).composite([{ input: { create: { width: 50, height: 100, channels: 3, background: "#f00" } }, left: 0, top: 0 }]).png().toBuffer();
    const wav = path.join(root, "w.wav");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=600:d=2", wav]);
    r = await site(alice, "/upload", { id: await piece("tone.wav", fs.readFileSync(wav)), picture: await piece("p.png", wide), name: " 밤 산책 ", author: "Cat" });
    assert.equal(r.status, 201, JSON.stringify(r));
    const tone = r.placed[0];
    assert.equal(tone.name, "밤 산책");
    // The middle square of a wide picture, as the record's label.
    const label = await sharp(path.join(dirs.homebrew, tone.folder, "cover.jpg")).raw().toBuffer({ resolveWithObject: true });
    assert.equal(label.info.width, label.info.height);
    assert.ok(label.data[1] > 100 && label.data[0] < 60, "the red edge is cut off");
    assert.deepEqual(await site(alice, `/${tone.id}`), { status: 200, id: tone.id, kind: "music", name: "밤 산책", author: "Cat", version: "", description: "", shared: false });
    r = await site(alice, `/${tone.id}/icon`, {}, { "X-Chunk-Id": await piece("p.png", wide), "X-Crop": JSON.stringify({ x: 0, y: 0, w: 0.25, h: 0.5 }) });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.ok((await sharp(path.join(dirs.homebrew, tone.folder, "cover.jpg")).raw().toBuffer())[0] > 200, "the picked area");
    assert.equal((await site(alice, `/${tone.id}`, { shared: true })).shared, true);
    r = await site(alice, "/upload", { id: await piece("Dots.foil", app({ id: "dots", name: "Dots" })), picture: await piece("p.png", wide), name: "점", shared: true });
    assert.equal(r.status, 201, JSON.stringify(r));
    now = await listed(r.placed[0].id);
    assert.deepEqual([now.name, now.shared], ["점", true]);
    // For daily life until it is said to be of another kind; the devices' list says which.
    const dots = r.placed[0].id;
    const asListed = async () => (await (await fetch(`${BASE}/api/homebrew?platform=esp32`, { headers: alice })).json()).homebrew.find((a) => a.id === dots).category;
    assert.equal((await site(alice, `/${dots}`)).category, "life");
    assert.equal(await asListed(), "life");
    assert.equal((await site(alice, `/${dots}`, { category: "learn" })).category, "learn");
    assert.equal(await asListed(), "learn");
    assert.equal((await site(alice, `/${dots}`, { category: "toy" })).category, "learn", "an unknown one changes nothing");
    assert.equal((await site(alice, `/${dots}`, { category: "pet" })).category, "pet");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dirs.homebrew, "foil-dots", ".cookingfoil.json"), "utf8")).category, "pet");
    assert.equal((await site(alice, `/${tone.id}`, { category: "media" })).category, undefined, "a song has none");
    // One that says itself what it is is that from the start.
    r = await site(alice, "/upload", { id: await piece("Reader.foil", app({ id: "reader", name: "Reader", category: "media" })), shared: true });
    assert.equal(r.status, 201, JSON.stringify(r));
    assert.equal((await site(alice, `/${r.placed[0].id}`)).category, "media");
    assert.ok(fs.existsSync(path.join(dirs.homebrew, "foil-dots", "icon.webp")));
    assert.equal((await site(alice, "/upload", { id: await piece("a.nro", Buffer.from("x")) })).status, 400);
    // A picture that cannot be read leaves nothing behind.
    assert.equal((await site(alice, "/upload", { id: await piece("n.foil", app({ id: "none" })), picture: await piece("p.png", Buffer.from("x")) })).status, 400);
    assert.ok(!fs.existsSync(path.join(dirs.homebrew, "foil-none")));
    assert.equal((await site(alice, "/m-000000000000")).status, 404);
    for (const [url, body] of [[`/${tone.id}`], [`/${tone.id}`, { name: "x" }], ["/chunks", { name: "a.mp3", size: 1 }], ["/upload", { id: "0" }]]) assert.equal((await site(bob, url, body)).status, 403, url);

    // Nobody but an admin changes anything, and nothing is left behind in the staging folder.
    const no = await fetch(`${BASE}/admin/api/homebrew/esp32/info`, { method: "POST", headers: { ...bob, "Content-Type": "application/json" }, body: JSON.stringify({ id: clock.id, name: "x" }) });
    assert.ok([401, 403].includes(no.status), String(no.status));
    assert.deepEqual(fs.readdirSync(path.join(dirs.homebrew, ".upload-staging")).filter((n) => n !== "chunks"), []);
  } finally {
    child.kill("SIGKILL");
  }
});
