import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The bell's list: one entry a game, newest first, started from the files' own dates and never
// naming a file that has left the library.
const dir = mkdtempSync(path.join(tmpdir(), "cook-added-log-"));
process.env.COOK_DATA_DIR = dir;
const { createAddedLog, KEEP } = await import("../../src/meta/added-log.js");

const DAY = 86400_000;
const NOW = 1_800_000_000_000;
const ZELDA = "0100AAAA00000000";
const MARIO = "0100BBBB00000000";
const file = (base, kind, mtime, extra = {}) => ({
  rel: `${base}-${kind}.nsp`, name: `${base} ${kind}`, size: 10, kind, version: kind === "update" ? 65536 : 0, mtime: Math.floor(mtime / 1000), baseTitleId: base,
  titleId: kind === "base" ? base : `${base.slice(0, 13)}${kind === "update" ? "800" : "001"}`, ...extra,
});
let n = 0;
const logOver = (files) => {
  const library = { files };
  library.log = createAddedLog({ file: path.join(dir, `log-${++n}.json`), catalog: () => library.files });
  return library;
};

test("a server with no log starts with its newest games, and a date in the future is not news", () => {
  const { log } = logOver([
    file(ZELDA, "base", NOW - 90 * DAY), file(ZELDA, "update", NOW - DAY),
    file(MARIO, "base", NOW - 2 * DAY), file(MARIO, "dlc", NOW + 9999 * DAY),
  ]);
  log.seed(NOW);
  const items = log.list();
  assert.deepEqual(items.map((e) => e.titleId), [ZELDA, MARIO]);
  assert.deepEqual(items.map((e) => e.at), [NOW - DAY, NOW - 2 * DAY], "the library's seconds are told in milliseconds");
  // Only what arrived with the newest file: the old base is not told as new again.
  assert.deepEqual(items[0].files.map((f) => f.kind), ["update"]);
  assert.deepEqual(items[1].files.map((f) => f.kind), ["base"]);
});

test("an empty library starts no log, and a started log is not started again", () => {
  const library = logOver([]);
  library.log.seed(NOW);
  library.files = [file(ZELDA, "base", NOW - DAY)];
  library.log.seed(NOW);
  library.files.push(file(MARIO, "base", NOW));
  library.log.seed(NOW);
  assert.deepEqual(library.log.list().map((e) => e.titleId), [ZELDA]);
});

test("new entries come first, one a game, and the log keeps only the newest", () => {
  const files = [file(ZELDA, "base", 1), file(ZELDA, "update", 1), file(MARIO, "base", 1)];
  const { log } = logOver(files);
  for (let i = 0; i < KEEP + 5; i++) log.add([[files[2]]], NOW + i);
  log.add([[files[0], files[1]], []], NOW + DAY);
  const items = log.list();
  assert.equal(items[0].titleId, ZELDA);
  assert.equal(items[0].files.length, 2);
  assert.equal(new Set(items.map((e) => e.id)).size, items.length);
  assert.equal(log.list(3).length, 3);
});

test("a file that left the library is no longer listed", () => {
  const library = logOver([file(ZELDA, "base", 1), file(MARIO, "base", 1)]);
  library.log.add([[library.files[0]], [library.files[1]]], NOW);
  library.files = [library.files[1]];
  assert.deepEqual(library.log.list().map((e) => e.titleId), [MARIO]);
});
