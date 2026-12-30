import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, stat, utimes, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mergedRecords, MERGED_FILE } from "../../src/meta/titledb-merged.js";
import { mergeRegions } from "../../src/meta/titledb-merge.js";
import { slimFromJson } from "../../src/meta/titledb-slim.js";
import { heavy } from "../../src/meta/titledb-worker.js";

const idOf = (i) => (0x0100000000010000 + i * 0x2000).toString(16).padStart(16, "0").toUpperCase();
const region = (n, word) => slimFromJson(Object.fromEntries(Array.from({ length: n }, (_, i) => [i, {
  id: idOf(i), name: `${word} ${i}`, description: "같은 글\nsame text", iconUrl: `https://img.example.com/${i}.jpg`, languages: ["en", "ko"],
}]))).slim;

async function folder() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "titledb-merged-"));
  await writeFile(path.join(dir, "KR.ko.slim.json"), JSON.stringify(region(300, "게임")));
  await writeFile(path.join(dir, "US.en.slim.json"), JSON.stringify(region(900, "Game")));
  return dir;
}
const LANGS = ["ko", "en"];
const read = async (dir, langs = LANGS, mergeFrom = 0) => mergedRecords(dir, await readdir(dir), langs, { mergeFrom });
const plain = ({ db, regions }) => ({ db: [...db], regions });

test("the merged file, made in a thread, gives the records a merge in place gives", async () => {
  const dir = await folder();
  const direct = await mergeRegions(dir, await readdir(dir), LANGS);
  assert.deepEqual(plain(await read(dir)), plain(direct));
  assert.equal(direct.db.size, 900);
  assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
});

test("it is read again as it is, and made again when a region file or the language order changes", async () => {
  const dir = await folder();
  const file = path.join(dir, MERGED_FILE);
  await read(dir);
  await utimes(file, 1, 1);
  await read(dir);
  assert.equal((await stat(file)).mtimeMs, 1000, "nothing changed: not written");
  assert.equal((await read(dir, ["en", "ko"])).db.get(idOf(1)).name, "Game 1");
  await writeFile(path.join(dir, "KR.ko.slim.json"), JSON.stringify(region(300, "새 게임")));
  assert.equal((await read(dir)).db.get(idOf(1)).name, "새 게임 1");
});

test("a cut-off or damaged merged file is made again", async () => {
  const dir = await folder();
  const file = path.join(dir, MERGED_FILE);
  await read(dir);
  const whole = await readFile(file);
  for (const bad of [whole.subarray(0, whole.length / 2), Buffer.from("nonsense\n"), Buffer.alloc(0)]) {
    await writeFile(file, bad);
    assert.equal((await read(dir)).db.size, 900);
    assert.deepEqual(await readFile(file), whole);
  }
});

test("where the file cannot be written the regions are merged in place", async () => {
  const dir = await folder();
  await mkdir(path.join(dir, MERGED_FILE));
  assert.equal((await read(dir)).db.size, 900);
});

test("small region files are merged without a file", async () => {
  const dir = await folder();
  await read(dir, LANGS, null);
  assert.equal((await readdir(dir)).includes(MERGED_FILE), false);
});

test("a refused download fails from a thread as it does in place", async () => {
  const dir = await folder();
  const tmpPath = path.join(dir, "x.tmp");
  await writeFile(tmpPath, "{}");
  const input = { tmpPath, finalPath: path.join(dir, "US.en.json"), slimPath: path.join(dir, "US.en.slim.json") };
  await assert.rejects(heavy("acceptRegion", input, 1, { threadFrom: 0 }), /refused, only 0 games/);
  await assert.rejects(heavy("acceptRegion", input, 1), /refused, only 0 games/);
});
