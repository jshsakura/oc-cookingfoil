import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import { zipStore } from "../../src/helpers/zip-store.js";
import { sfo } from "./fixtures/vita-card.js";

// The PS Vita list as an agent reads it: every game reachable page by page, searchable, one in full.
const base = fs.mkdtempSync(path.join(os.tmpdir(), "cook-mcp-vita-"));
after(() => fs.rmSync(base, { recursive: true, force: true }));
for (const d of ["data", "games", "vita"]) fs.mkdirSync(path.join(base, d));
process.env.COOK_DATA_DIR = path.join(base, "data");
process.env.COOK_GAMES_DIR = path.join(base, "games");
process.env.COOK_VITA_DIR = path.join(base, "vita");
process.env.COOK_TITLEDB_AUTO_FETCH = "false";

const MANY = 130;
const idOf = (i) => `PCSE${String(i).padStart(5, "0")}`;
const icon = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("icon")]);
for (let i = 1; i <= MANY; i++) {
  const id = idOf(i);
  const file = i === 7 ? `한글 이름 [${id}].vpk` : `Game ${i} [${id}].vpk`;
  fs.writeFileSync(path.join(base, "vita", file), zipStore([
    { name: "sce_sys/param.sfo", data: sfo([["TITLE", `Game number ${i} ${"with a long title ".repeat(4)}`], ["TITLE_ID", id], ["APP_VER", "01.00"], ["CONTENT_ID", `UP0001-${id}_00-0000000000000000`]]) },
    { name: "sce_sys/icon0.png", data: icon },
  ], new Date(2024, 0, 1)));
}

const { registry } = await import("../../src/capabilities/registry.js");
const { fitJson } = await import("../../src/mcp/envelope.js");
const cap = registry.byId("vita_library_list");
const call = async (input = {}) => {
  const out = await cap.handler({}, input);
  assert.equal(fromJsonSchema(cap.output)["~standard"].validate(out).issues?.length ?? 0, 0);
  return out;
};

test("every Vita game is reached by following next, and no answer is cut", async () => {
  const seen = new Set();
  let offset = 0;
  let rounds = 0;
  while (offset !== null && rounds++ < 30) {
    const out = await call({ offset, limit: 100 });
    assert.equal(out.total, MANY);
    assert.equal("truncated" in JSON.parse(fitJson(out)), false);
    for (const g of out.games) seen.add(g.id);
    offset = out.next;
  }
  assert.deepEqual([seen.size, rounds > 1], [MANY, true]);
});

test("a search finds a game by its title id or by the Korean name its file carries", async () => {
  assert.deepEqual((await call({ q: "pcse00012" })).games.map((g) => g.id), [idOf(12)]);
  assert.deepEqual((await call({ q: "한글".normalize("NFD") })).games.map((g) => g.id), [idOf(7)]);
  assert.deepEqual([(await call({ q: "nothing" })).total, (await call({ q: "nothing" })).next], [0, null]);
});

test("one game in full has its files and its icon, and an unknown one is a 404 naming where to look", async () => {
  const { game } = await call({ id: idOf(3) });
  assert.deepEqual([game.files.length, game.icon_url], [1, `/api/vita/library/${idOf(3)}/icon`]);
  await assert.rejects(cap.handler({}, { id: "PCSE99999" }), (err) => err.status === 404 && /vita_library_list/.test(err.message));
});

test("a long Korean description is cut before the game's file list is", async () => {
  const dir = path.join(base, "data", "vita-meta");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${idOf(4)}.json`), JSON.stringify({ description: "가".repeat(3990) }));
  const sent = JSON.parse(fitJson(await call({ id: idOf(4) })));
  assert.deepEqual([sent.game.files.length, sent.game.description.endsWith("…"), sent.truncated], [1, true, undefined]);
});
