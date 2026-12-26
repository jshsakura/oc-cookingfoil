import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

// What library_browse says about damaged and modified files: each file's own facts stay with that file.
const base = fs.mkdtempSync(path.join(os.tmpdir(), "cook-mcp-findings-"));
after(() => fs.rmSync(base, { recursive: true, force: true }));
for (const d of ["data", "games"]) fs.mkdirSync(path.join(base, d));
process.env.COOK_DATA_DIR = path.join(base, "data");
process.env.COOK_GAMES_DIR = path.join(base, "games");
process.env.COOK_TITLEDB_AUTO_FETCH = "false";

const { mountLibraryBrowseApi } = await import("../../src/routes/admin/library-browse-api.js");
const { INTEGRITY_WORDS } = await import("../../src/meta/integrity-help-words.js");
const { namesTheFile } = await import("../../src/meta/integrity-help.js");
const { registry } = await import("../../src/capabilities/registry.js");

const cut = (present, type) => ({ verdict: "damaged", reason: "truncated", detail: { present, ncas: [{ type }] } });
const FOUND = {
  "a.nsp": cut(0.12, "Program"),
  "b.nsp": cut(0.97, "Data"),
  "c.nsp": { verdict: "modified", reason: "signature-fail" },
  "d.nsp": { verdict: "modified", reason: "signature-fail" },
};
const none = async () => [];
mountLibraryBrowseApi(express.Router(), () => true, {
  sources: {
    games: async () => Object.entries(FOUND).map(([rel, f]) => ({ kind: "base", name: rel, rel, size: 1, mtime: 1, ext: "nsp", integrity: f.verdict })),
    patches: none, saves: none, homebrew: none,
  },
  other: { list: none, invalidate() {} },
  onLibraryUpdate: null,
  verify: { get: (rel) => FOUND[rel] },
});
const browse = (input) => registry.byId("library_browse").handler({}, input);

test("two cut-off files each say how much of that file is there", async () => {
  const { items, reasons } = await browse({ kind: ["base"] });
  const [a, b, c, d] = ["a.nsp", "b.nsp", "c.nsp", "d.nsp"].map((rel) => items.find((i) => i.rel === rel));
  assert.match(a.finding.body, /12%.*game program/s);
  assert.match(b.finding.body, /97%/);
  assert.deepEqual([a.why, b.why], ["truncated", "truncated"]);
  assert.deepEqual([c.why, d.why, c.finding, d.finding], ["signature-fail", "signature-fail", undefined, undefined]);
  assert.deepEqual(Object.keys(reasons), ["signature-fail"], "words that hold for every such file are said once");
});

test("the reasons told are of the files in this answer alone", async () => {
  const out = await browse({ kind: ["base"], limit: 1 });
  assert.deepEqual([out.items.length, out.reasons, out.next], [1, undefined, 1]);
});

test("which reasons name the file's own facts is read from the words", () => {
  assert.deepEqual(Object.keys(INTEGRITY_WORDS.en.help).filter(namesTheFile).sort(), ["hash-mismatch", "missing-content", "truncated"]);
  assert.equal(namesTheFile("nothing"), false);
});
