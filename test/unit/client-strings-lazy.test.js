import { test, mock } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";

// The first /api/library/info after a start asks only which languages there are. Packing every
// language's table for that answer held the whole server for three seconds.
test("the language list packs no table; a language is packed once, when first asked for", async () => {
  const br = mock.method(zlib, "brotliCompressSync");
  const gz = mock.method(zlib, "gzipSync");
  const { clientLanguages, clientStrings } = await import("../../src/meta/client-strings.js");

  const languages = clientLanguages();
  assert.ok(languages.length > 1);
  assert.ok(languages.some((l) => l.code === "ko"));
  assert.equal(br.mock.callCount() + gz.mock.callCount(), 0, "the list alone packs nothing");

  const ko = clientStrings("ko");
  assert.equal(br.mock.callCount(), 1);
  assert.equal(gz.mock.callCount(), 1);
  assert.equal(clientStrings("ko"), ko, "the same answer is kept");
  assert.equal(br.mock.callCount(), 1);

  const plain = ko.json.toString();
  assert.equal(zlib.gunzipSync(ko.gzip).toString() === plain, true, "gzip holds the same bytes");
  assert.equal(zlib.brotliDecompressSync(ko.br).toString() === plain, true, "brotli holds the same bytes");
  assert.ok(ko.br.length < ko.json.length / 2, "and is well under half the size");
  assert.equal(JSON.parse(plain).lang, "ko");

  const vita = clientStrings("ko", "vita");
  assert.notEqual(vita, ko);
  assert.equal(clientStrings("xx"), null);
  assert.equal(br.mock.callCount(), 2, "an unknown language packs nothing");
});
