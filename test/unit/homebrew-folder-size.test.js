import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A hand-placed app in folder mode is listed at the bytes it puts on the card, its .nro alone as nro_size.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cf-hb-folder-size-"));
const homebrew = path.join(root, "homebrew");
Object.assign(process.env, { COOK_DATA_DIR: path.join(root, "data"), COOK_HOMEBREW_DIR: homebrew, COOK_PORT: "0", COOK_TITLEDB_AUTO_FETCH: "false" });
after(() => { fs.rmSync(root, { recursive: true, force: true }); setTimeout(() => process.exit(), 100); });

function fakeNro(name) {
  const head = Buffer.alloc(0x100);
  head.write("NRO0", 0x10);
  head.writeUInt32LE(0x100, 0x18);
  const aset = Buffer.alloc(0x38);
  aset.write("ASET", 0);
  aset.writeBigUInt64LE(0x38n, 0x18);
  aset.writeBigUInt64LE(0x4000n, 0x20);
  const nacp = Buffer.alloc(0x4000);
  nacp.write(name, 0);
  nacp.write("1.0.0", 0x3060);
  return Buffer.concat([head, aset, nacp]);
}

function place(folder, manifest, data) {
  const dir = path.join(homebrew, folder);
  fs.mkdirSync(path.join(dir, "games"), { recursive: true });
  fs.writeFileSync(path.join(dir, "app.nro"), fakeNro(folder));
  fs.writeFileSync(path.join(dir, "games", "data.bin"), Buffer.alloc(data));
  fs.writeFileSync(path.join(dir, ".cookingfoil.json"), JSON.stringify({ nro: "app.nro", rules: [], excluded: [], own_metadata: false, ...manifest }));
}

test("a folder-mode app lists the size of every file it installs, a plain one its .nro", async () => {
  place("bigfolder", { mode: "folder", dir: "bigfolder" }, 300000);
  place("plainnro", {}, 300000);
  const { defaultService, refreshManual } = await import("../../src/routes/homebrew.js");
  await refreshManual();
  const list = await defaultService.list();
  const nro = fakeNro("x").length;
  const folder = list.find((e) => e.name === "bigfolder");
  assert.deepEqual([folder.size, folder.nro_size, folder.files.length], [nro + 300000, nro, 2]);
  const plain = list.find((e) => e.name === "plainnro");
  assert.deepEqual([plain.size, plain.nro_size, plain.files], [nro, undefined, null]);
});

test("two apps sharing one card folder list apart, each with its own total", async () => {
  place("pokoish", { mode: "folder", dir: "ounce2nx" }, 200000);
  place("tennisish", { mode: "folder", dir: "ounce2nx" }, 400000);
  const { defaultService, refreshManual } = await import("../../src/routes/homebrew.js");
  await refreshManual();
  const list = await defaultService.list();
  const [a, b] = ["pokoish", "tennisish"].map((n) => list.find((e) => e.name === n));
  assert.notEqual(a.id, b.id);
  assert.equal(b.size - a.size, 200000);
  assert.equal(a.install_dir, b.install_dir);
});
