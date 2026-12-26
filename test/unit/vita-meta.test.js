import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { zipStore } from "../../src/helpers/zip-store.js";
import { sfo } from "./fixtures/vita-card.js";

// A Vita's list rows carry what this server knows about each game: when it came, how many consoles took it, and the
// facts kept as files under vita-meta/. Where nothing is kept the value is null and a console draws no row for it.
const data = mkdtempSync(path.join(tmpdir(), "cf-vita-meta-"));
const lib = mkdtempSync(path.join(tmpdir(), "cf-vita-meta-lib-"));
process.env.COOK_DATA_DIR = data;
process.env.COOK_SECRET_KEY ??= "dGVzdC1rZXktbm90LWEtc2VjcmV0LTAxMjM0NTY3ODk=";
after(() => { rmSync(data, { recursive: true, force: true }); rmSync(lib, { recursive: true, force: true }); });

const { cleanMeta } = await import("../../src/meta/vita-meta.js");
const { createVitaLibrary } = await import("../../src/library/vita-library.js");
const { vitaLibraryRouter } = await import("../../src/routes/vita-library.js");
const { recordVitaCompleted, completedCounts } = await import("../../src/meta/own-popularity.js");
const { appDb } = await import("../../src/db/database.js");

const vpk = (id, title) => zipStore([
  { name: "eboot.bin", data: Buffer.from(title) },
  { name: "sce_sys/param.sfo", data: sfo([["TITLE", title], ["TITLE_ID", id], ["APP_VER", "01.00"], ["CONTENT_ID", `UP0001-${id}_00-0000000000000000`]]) },
], new Date(2024, 0, 1));
mkdirSync(path.join(lib, "Alpha"), { recursive: true });
writeFileSync(path.join(lib, "Alpha", "Alpha [PCSE00001].vpk"), vpk("PCSE00001", "Alpha"));
mkdirSync(path.join(lib, "Beta"), { recursive: true });
writeFileSync(path.join(lib, "Beta", "Beta [PCSB00002].vpk"), vpk("PCSB00002", "Beta"));
const library = createVitaLibrary({ dir: () => lib, crcs: { get: () => undefined, set() {}, prune() {} } });

const put = (rel, body) => {
  mkdirSync(path.dirname(path.join(data, "vita-meta", rel)), { recursive: true });
  writeFileSync(path.join(data, "vita-meta", rel), body);
};
async function serve() {
  const app = express();
  app.use("/api/vita/library", vitaLibraryRouter({ library: () => library, platformOf: () => "vita" }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/api/vita/library`;
}

test("a fact that fails its check is null, and a date that is no date is dropped", () => {
  assert.deepEqual(cleanMeta({ release_date: 20130214, publisher: " Sony ", developer: 5, genres: ["RPG", "RPG", 3, ""], score: 87, players: 4, languages: ["ko", "en", "Korean"], description: "A game." }),
    { release_date: 20130214, publisher: "Sony", developer: null, genres: ["RPG"], score: 87, players: 4, languages: ["ko", "en"], description: "A game." });
  assert.deepEqual(Object.values(cleanMeta({ release_date: 20131340, score: 101, players: 0, genres: [], languages: "ko" })).filter((v) => v !== null), []);
  assert.deepEqual(Object.values(cleanMeta(null)).filter((v) => v !== null), []);
  assert.equal(cleanMeta({ description: "One.\nTwo." }).description, "One.\nTwo.");
  assert.equal(cleanMeta({ description: "One.\u0007" }).description, null);
});

test("a row says null for what is unknown, and the kept facts, the banner and the download count where they are", async () => {
  put("PCSE00001.json", JSON.stringify({ release_date: 20120215, publisher: "Pub", developer: "Dev", genres: ["Action"], score: 90, players: 2, languages: ["ko"], description: "Long text." }));
  put("PCSE00001/banner.jpg", "jpegbytes");
  put("PCSE00001/screenshots/2.png", "two");
  put("PCSE00001/screenshots/10.png", "ten");
  put("PCSE00001/screenshots/1.png", "one");
  await recordVitaCompleted({ complete: true, who: { kind: "console", id: "aaaa1111" }, file: { path: (await library.file("PCSE00001", "app")).abs }, endedAt: Date.now() }, { library });
  await recordVitaCompleted({ complete: true, who: { kind: "console", id: "bbbb2222" }, file: { path: (await library.file("PCSE00001", "app")).abs }, endedAt: Date.now() }, { library });
  await recordVitaCompleted({ complete: true, who: { kind: "console", id: "aaaa1111" }, file: { path: (await library.file("PCSE00001", "app")).abs }, endedAt: Date.now() }, { library });
  assert.equal(await recordVitaCompleted({ complete: true, who: { kind: "console", id: "cccc3333" }, file: { path: "/elsewhere/x.vpk" }, endedAt: Date.now() }, { library }), false);
  assert.equal(await recordVitaCompleted({ complete: false, who: { kind: "console", id: "dddd4444" }, file: { path: (await library.file("PCSE00001", "app")).abs } }, { library }), false);
  assert.equal(completedCounts({ days: 30 }).get("PCSE00001"), 2, "two consoles, one of them twice");
  appDb().prepare("DELETE FROM title_downloads WHERE title_id = ?").run("PCSE00001");

  const base = await serve();
  const [alpha, beta] = (await (await fetch(base)).json()).data.games;
  assert.equal(alpha.id, "PCSE00001");
  assert.ok(Number.isInteger(alpha.added_at) && alpha.added_at > 1_600_000_000 && alpha.added_at < 4_000_000_000, "unix seconds");
  assert.deepEqual([alpha.release_date, alpha.publisher, alpha.developer, alpha.genres, alpha.score, alpha.players, alpha.languages, alpha.banner_url],
    [20120215, "Pub", "Dev", ["Action"], 90, 2, ["ko"], "/api/vita/library/PCSE00001/banner"]);
  assert.equal("description" in alpha, false, "the list stays light");
  assert.deepEqual([beta.release_date, beta.publisher, beta.developer, beta.genres, beta.score, beta.players, beta.languages, beta.banner_url, beta.downloads],
    [null, null, null, null, null, null, null, null, 0]);
});

test("the detail adds the description and the screenshots in name order; the banner and a screenshot are served", async () => {
  const base = await serve();
  const detail = (await (await fetch(`${base}/PCSE00001`)).json()).data.game;
  assert.equal(detail.description, "Long text.");
  assert.deepEqual(detail.screenshots, [1, 2, 3].map((n) => `/api/vita/library/PCSE00001/screenshot/${n}`));
  assert.equal(await (await fetch(`${base}/PCSE00001/banner`)).text(), "jpegbytes");
  assert.equal(await (await fetch(`${base}/PCSE00001/screenshot/2`)).text(), "two");
  assert.equal(await (await fetch(`${base}/PCSE00001/screenshot/3`)).text(), "ten", "numeric name order, so 10 follows 2");
  assert.equal((await fetch(`${base}/PCSE00001/screenshot/4`)).status, 404);
  assert.equal((await fetch(`${base}/PCSE00001/screenshot/0`)).status, 404);
  assert.equal((await fetch(`${base}/PCSB00002/banner`)).status, 404);
  assert.equal((await fetch(`${base}/PCSE09999`)).status, 404);
  assert.equal((await fetch(`${base}/nope`)).status, 400);
  const none = (await (await fetch(`${base}/PCSB00002`)).json()).data.game;
  assert.deepEqual([none.description, none.screenshots], [null, []]);
});
