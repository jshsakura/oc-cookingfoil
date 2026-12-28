import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const text = await readFile(new URL("../../src/views/assets/esp32-flash.js", import.meta.url), "utf8");
const { flashBoard, fetchPart, firmwareImage, imageSizes } = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`);
const library = await readFile(new URL("../../src/views/assets/esptool.js", import.meta.url), "utf8");

const table = new Uint8Array(3072).fill(7);
const table16 = new Uint8Array(3072).fill(6);
const app = {
  id: "os", chip: "esp32s3", download_url: "app",
  files: [{ path: "b", url: "boot" }, { path: "p32", url: "table" }, { path: "p16", url: "table16" }, { path: "o", url: "ota" }, { path: "u", url: "updater" }],
  flash: {
    app_offset: "0x20000", bootloader: { file: "b", offset: "0x0" }, ota_data: { file: "o", offset: "0xf000" },
    updater: { file: "u", offset: "0x520000" }, partitions: { offset: "0x8000", "16mb": { file: "p16", label: "1.75" }, "32mb": { file: "p32", label: "1.75C" } },
  },
};

async function install({ chip = "ESP32-S3", size = "32MB", onBoard = table, allow = true, item = app } = {}) {
  const seen = { asked: 0, wrote: null, closed: false, reset: 0 };
  class Transport { async disconnect() { seen.closed = true; } }
  class ESPLoader {
    constructor() { this.chip = { CHIP_NAME: chip }; }
    async main() { return `${chip} (QFN56) (revision v0.2)`; }
    async detectFlashSize() { return size; }
    async readFlash() { return onBoard; }
    async writeFlash(o) { seen.wrote = o; o.reportProgress(0, 1, 1); }
    async after() { seen.reset++; }
  }
  const say = () => {};
  say.text = (key) => key;
  const label = await flashBoard({
    esptool: { ESPLoader, Transport }, port: {}, app: item, say,
    fetchFile: async (url) => ({ table, table16 }[url] ?? new Uint8Array(16)),
    mayErase: () => { seen.asked++; return allow; },
  }).catch((e) => { seen.error = e.message; });
  return { ...seen, label };
}

test("a board with the same partition table keeps its games", async () => {
  const r = await install();
  assert.equal(r.error, undefined);
  assert.equal(r.wrote.eraseAll, false);
  assert.equal(r.asked, 0);
  assert.equal(r.wrote.flashSize, "32MB");
  assert.deepEqual(r.wrote.fileArray.map((f) => f.address), [0, 0x8000, 0xf000, 0x520000, 0x20000]);
  assert.ok(r.wrote.fileArray.every((f) => f.data instanceof Uint8Array));
  assert.equal(r.label, "ESP32-S3 · 1.75C");
  assert.ok(r.closed && r.reset === 1);
});

test("a 16MB board gets the table for 16MB", async () => {
  const r = await install({ size: "16MB", onBoard: table16 });
  assert.equal(r.label, "ESP32-S3 · 1.75");
  assert.equal(r.wrote.flashSize, "16MB");
  assert.equal(r.wrote.eraseAll, false);
  assert.equal(r.wrote.fileArray.find((f) => f.address === 0x8000).data, table16);
});

test("another partition table is erased only after asking", async () => {
  const other = new Uint8Array(3072).fill(9);
  assert.equal((await install({ onBoard: other })).wrote.eraseAll, true);
  const no = await install({ onBoard: other, allow: false });
  assert.equal(no.wrote, null);
  assert.equal(no.label, null);
  assert.ok(no.closed && no.reset === 1);
  const blank = await install({ onBoard: new Uint8Array(3072).fill(0xff) });
  assert.equal(blank.asked, 0);
  assert.equal(blank.wrote.eraseAll, true);
});

test("another chip or an unknown size is refused before writing", async () => {
  for (const [how, why] of [[{ chip: "ESP32-C6" }, "esp32.flashWrongChip"], [{ size: "4MB" }, "esp32.flashUnknownSize"]]) {
    const r = await install(how);
    assert.equal(r.error, why);
    assert.equal(r.wrote, null);
    assert.ok(r.closed);
  }
});

test("the library has every function the installer calls", () => {
  for (const name of text.matchAll(/loader\.(\w+)\(/g)) assert.match(library, new RegExp(`async ${name[1]}\\(`), name[1]);
});

test("a server that is starting is waited out, a missing file is not", async (t) => {
  const answers = [503, 0, 200];
  const old = globalThis.fetch;
  t.after(() => { globalThis.fetch = old; });
  globalThis.fetch = async () => {
    const status = answers.shift();
    if (!status) throw new TypeError("Failed to fetch");
    return { ok: status === 200, status, arrayBuffer: async () => new ArrayBuffer(3) };
  };
  assert.equal((await fetchPart("x", { waitMs: 1 })).length, 3);
  answers.push(404, 200);
  await assert.rejects(fetchPart("x", { waitMs: 1 }), /HTTP 404/);
  answers.length = 0; answers.push(503, 503, 200);
  await assert.rejects(fetchPart("x", { waitMs: 1, tries: 2 }), /HTTP 503/);
});

test("one file holds what the USB install writes, with the bootloader told the board's flash size", async () => {
  const { createHash } = await import("node:crypto");
  const boot = new Uint8Array(64); boot[0] = 0xe9; boot[3] = 0x5f; boot[23] = 1;
  const parts = { boot, table, table16, ota: new Uint8Array(4).fill(3), updater: new Uint8Array(4).fill(4), app: new Uint8Array(4).fill(5) };
  assert.deepEqual(imageSizes(app), ["16mb", "32mb"]);
  const image = await firmwareImage(app, "16mb", async (url) => parts[url]);
  assert.equal(image.length, 0x520004);
  assert.equal(image[3], 0x4f);
  assert.deepEqual(Buffer.from(image.subarray(32, 64)), createHash("sha256").update(image.subarray(0, 32)).digest());
  assert.deepEqual([image[64], image[0x8000], image[0xf000], image[0x20000], image[0x520000]], [0xff, 6, 3, 5, 4]);
  assert.equal(boot[3], 0x5f);
});
