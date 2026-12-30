import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.COOK_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "rating-sync-test-"));
const {
  normalizeName, similarity, bestMatch, steamRating, dueTitles, ratingOf, reset, runBatch,
} = await import("../../src/meta/rating-sync.js");

beforeEach(() => reset());

test("names lose marks, bracketed tags and edition words before they are compared", () => {
  assert.equal(normalizeName("Hollow Knight™ [NSW] (Deluxe Edition)"), "hollow knight");
  assert.equal(normalizeName("No Man's Sky Nintendo Switch 2 Edition"), "no man s sky");
  assert.equal(normalizeName("Pokémon Legends: Z-A"), "pokemon legends z a");
});

test("similarity is 1 for the same game and low for a different one", () => {
  assert.equal(similarity("Hollow Knight", "Hollow Knight™"), 1);
  assert.ok(similarity("Hollow Knight", "Hollow Knight: Silksong") < 0.9);
  // a sequel is a different game even when the names are nearly the same
  assert.equal(similarity("Darkest Dungeon II", "Darkest Dungeon"), 0);
  assert.equal(similarity("Darkest Dungeon 2", "Darkest Dungeon II"), 1);
  assert.equal(similarity("Cyberpunk 2077", "Cyberpunk 2078"), 0);
});

test("the closest candidate wins", () => {
  const best = bestMatch(["Darkest Dungeon II"], [{ name: "Darkest Dungeon" }, { name: "Darkest Dungeon® II" }]);
  assert.equal(best.item.name, "Darkest Dungeon® II");
  assert.equal(best.confidence, 1);
});

function fakeSteam(items, summary) {
  return async (url) => ({
    ok: true,
    json: async () => (String(url).includes("storesearch") ? { items } : { success: 1, query_summary: summary }),
  });
}

test("a near-exact Steam match reads its review summary", async () => {
  const r = await steamRating(["Darkest Dungeon II"], {
    fetchImpl: fakeSteam([{ id: 1940340, name: "Darkest Dungeon® II" }],
      { total_reviews: 25575, total_positive: 19180, review_score_desc: "Mostly Positive" }),
  });
  assert.equal(r.id, 1940340);
  assert.equal(r.count, 25575);
  assert.equal(r.percent, 75);
  assert.equal(r.label, "Mostly Positive");
});

test("a loose match or a game without reviews is a miss", async () => {
  assert.deepEqual(await steamRating(["Hollow Knight"], { fetchImpl: fakeSteam([{ id: 1, name: "Hollow Knight: Silksong" }], {}) }), { miss: true });
  assert.deepEqual(await steamRating(["Tiny Game"], { fetchImpl: fakeSteam([{ id: 2, name: "Tiny Game" }], { total_reviews: 0 }) }), { miss: true });
});

test("never-looked-up titles come first, then results past a month", () => {
  const day = 24 * 60 * 60 * 1000, now = 100 * day;
  const wanted = new Map([
    ["A", { names: ["A game"] }], ["B", { names: ["B game"] }], ["C", { names: ["C game"] }], ["D", { names: ["D game"] }], ["E", { names: [] }],
  ]);
  const store = {
    B: { steam: { at: now - 31 * day, percent: 90, count: 500 } }, // hit, a month old: due
    C: { steam: { at: now - 3 * day, miss: true } },               // recent miss: not due
    D: { steam: { at: now - 32 * day, miss: true } },              // old miss: due
  };
  assert.deepEqual(dueTitles(wanted, store, now).map((d) => d.tid), ["A", "D", "B"]);
  assert.deepEqual(dueTitles(wanted, store, now, { refresh: false }).map((d) => d.tid), ["A"], "between refreshes only the new game");
});

const three = ["A", "B", "C"].map((titleId) => ({ titleId, names: [`${titleId} game`] }));

for (const [what, answer] of [
  ["429", { ok: false, status: 429 }],
  ["a web page", { ok: true, json: async () => JSON.parse("<!DOCTYPE html>") }],
]) {
  test(`${what} from Steam ends the batch, marks no game and keeps Steam alone for six hours`, async () => {
    reset({}, three);
    let asked = 0, clock = 1e12;
    const run = () => runBatch({ now: () => clock, pauseMs: 0, fetchImpl: async () => { asked++; return answer; } });
    await run();
    assert.equal(asked, 1);
    clock += 5 * 3_600_000;
    await run();
    assert.equal(asked, 1, "five hours later");
    clock += 3_600_000;
    await run();
    assert.equal(asked, 2, "six hours later the same games are asked for again");
  });
}

test("a kept score is refreshed in four batches a day at most, a new game at once", async () => {
  const store = () => Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`T${i}`, { steam: { at: 1, percent: 90, count: 500 } }]));
  const list = Array.from({ length: 50 }, (_, i) => ({ titleId: `T${i}`, names: [`Game number ${i}`] }));
  reset(store(), list);
  let asked = 0, clock = 1e12;
  const run = () => runBatch({ now: () => clock, pauseMs: 0, fetchImpl: async () => { asked++; return { ok: true, json: async () => ({ items: [] }) }; } });
  await run();
  assert.equal(asked, 40);
  clock += 600_000;
  await run();
  assert.equal(asked, 40, "ten minutes later the other ten wait");
  clock += 6 * 3_600_000;
  await run();
  assert.equal(asked, 50);
});

test("a failed lookup waits a day, then a week, and keeps its old score", () => {
  const hour = 60 * 60 * 1000, now = 1000 * hour;
  const wanted = new Map([["A", { names: ["A game"] }], ["B", { names: ["B game"] }], ["C", { names: ["C game"] }]]);
  const store = {
    A: { steam: { failAt: now - 20 * hour, fails: 1 } },                             // first failure, 20 hours ago: waits a day
    B: { steam: { failAt: now - 25 * hour, fails: 1 } },                             // first failure, 25 hours ago: due
    C: { steam: { at: now - 30 * 24 * hour, percent: 80, count: 900, failAt: now - 6 * 24 * hour, fails: 2 } }, // second failure waits a week
  };
  assert.deepEqual(dueTitles(wanted, store, now).map((d) => d.tid), ["B"]);
  assert.deepEqual(dueTitles(wanted, store, now + 25 * hour).map((d) => d.tid).sort(), ["A", "B", "C"]);
});

test("collected scores pass the vote floor and match confidence", () => {
  reset({
    T1: { steam: { at: 1, percent: 91.6, count: 1234, confidence: 1, label: "Very Positive" } },
    T2: { steam: { at: 1, percent: 99, count: 12, confidence: 1 } },
  });
  assert.deepEqual(ratingOf("t1"), { score: 92, count: 1234, source: "steam", label: "Very Positive" });
  assert.equal(ratingOf("T2"), null);
});
