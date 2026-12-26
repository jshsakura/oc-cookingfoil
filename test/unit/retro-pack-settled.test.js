import { test } from "node:test";
import assert from "node:assert/strict";
import { readSettled } from "../../src/retro/base-pack.js";

// The base pack's file list takes a while to build: a file removed meanwhile must not stay in it.
test("a list read while the pack changed is read again", async () => {
  let files = ["a", "font"];
  let changes = 0;
  let reads = 0;
  const read = async () => {
    const listed = [...files];
    if (++reads === 1) {
      files = ["a"];
      changes++;
    }
    return listed;
  };
  assert.deepEqual(await readSettled(read, () => changes), { value: ["a"], state: 1 });
  assert.equal(reads, 2);
});

test("a pack that changes all the time still gets an answer, and an unchanged one is read once", async () => {
  let n = 0;
  assert.equal((await readSettled(async () => ++n, () => n, 3)).value, 3);
  let reads = 0;
  await readSettled(async () => { reads++; }, () => "same");
  assert.equal(reads, 1);
});
