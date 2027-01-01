import { test } from "node:test";
import assert from "node:assert/strict";
import { devicePace, readPace } from "../../src/helpers/device-pace.js";

const HEADER = "heartsping 1200 32 66 812 2 14;home 40 12 31 0 0 0";
const ask = (header, pairedDevice = "a".repeat(64)) => ({ pairedDevice, get: (name) => (name === "X-Device-Pace" ? header : undefined) });

test("what a device counted is read", () => {
  assert.deepEqual(readPace(HEADER)[0], { name: "heartsping", drawn: 1200, late: 32, worst: 66, open: 812, holes: 2, hole: 14 });
  assert.equal(readPace(HEADER).length, 2);
});

test("anything of another form is not", () => {
  for (const bad of [undefined, "", "x", "home 1 2 3 4 5", "home 1 2 3 4 5 6;", "a\nb 1 2 3 4 5 6", `${HEADER};${"x".repeat(900)}`]) assert.deepEqual(readPace(bad), []);
});

test("it is logged once for each new answer, and only for a device that proved itself", () => {
  const lines = [];
  const note = devicePace((line) => lines.push(line));
  note(ask(HEADER), "Round");
  note(ask(HEADER), "Round");
  note(ask(HEADER, null), "Nobody");
  note(ask("home 41 12 31 0 0 0"), "Round");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^device pace: Round: heartsping worst 66 ms, 1% 32 ms of 1200, opens in 812 ms, 2 sound gaps up to 14 ms \| home worst 31 ms/);
});
