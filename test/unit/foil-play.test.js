import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Canvas, Sounds, openGame, openPack } from "../../src/views/assets/foil-play.js";

const pack = new Uint8Array(await readFile(new URL("../fixtures/touch.foil", import.meta.url)));
const red = 0xf800, green = 0x07e0, none = { x: -1, y: -1, pad: 0 };

test("a game draws, feels the finger, sounds, and begins with what it kept", async () => {
  let kept = null;
  const game = await openGame(await openPack(pack), { keep: (d) => { kept = d; } });
  assert.ok(game.frame(none).drew);
  assert.equal(game.canvas.px[0], red);
  const { sound } = game.frame({ x: 10, y: 10, pad: 0 });
  assert.equal(game.canvas.px[0], green);
  assert.ok(sound.some((v) => v !== 0));
  assert.equal(kept.length, 4);
  const again = await openGame(await openPack(pack), { kept });
  again.frame(none);
  assert.equal(again.canvas.px[0], green);
});

test("a file that is no pack, or is cut short, is refused", async () => {
  await assert.rejects(openPack(new Uint8Array(100)));
  await assert.rejects(openPack(pack.slice(0, 40)));
  await assert.rejects(openPack(pack.slice(0, pack.length - 200)));
});

test("drawing stays inside the clip box, whatever the numbers", () => {
  const c = new Canvas(20, 20);
  c.clip(5, 5, 10, 10);
  c.box(-99999, -99999, 999999, 999999, 0, 0xffff, 255);
  c.line(-50, -50, 90, 91, 9, 0xffff);
  assert.equal(c.px.filter(Boolean).length, 100);
});

test("a tone ends by itself", () => {
  const s = new Sounds();
  s.tone(440, 10, 100, 0);
  assert.ok(s.mix(320).some(Boolean));
  assert.ok(!s.mix(320).some(Boolean));
});
