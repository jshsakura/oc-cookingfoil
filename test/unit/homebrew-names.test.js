import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "cf-homebrew-names-"));
const hbDir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-homebrew-apps-"));
Object.assign(process.env, {
  COOK_DATA_DIR: data,
  COOK_GAMES_DIR: path.join(data, "games"),
  COOK_HOMEBREW_DIR: hbDir,
  COOK_TITLEDB_AUTO_FETCH: "false",
});

const names = await import("../../src/meta/homebrew-names.js");
const { forgetExtras } = await import("../../src/meta/homebrew-forget.js");

after(() => {
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(hbDir, { recursive: true, force: true });
});

test("homebrew names store { ko, en } overrides, pick by lang with fallback, and reset cleanly", () => {
  const id = "m-c7192fffea0a";
  assert.equal(names.get(id), null);
  assert.equal(names.nameOf(id, "ko", "Soulcalibur II HD"), "Soulcalibur II HD");

  assert.equal(names.set("bad-id", { ko: "잘못됨" }), false);
  assert.equal(names.set(id, { ko: "  소울칼리버   II HD  ", en: "Soulcalibur II HD" }), true);
  assert.deepEqual(names.get(id), { ko: "소울칼리버 II HD", en: "Soulcalibur II HD" });
  assert.equal(names.nameOf(id, "ko", "Fallback"), "소울칼리버 II HD");
  assert.equal(names.nameOf(id, "en", "Fallback"), "Soulcalibur II HD");
  assert.equal(names.nameOf(id, "ja", "Fallback"), "Soulcalibur II HD");

  // Korean-only override still falls back to built-in NRO/repo name for non-Korean readers.
  const id2 = "m-2d38089296ec";
  names.set(id2, { ko: "구완게" });
  assert.equal(names.nameOf(id2, "ko", "Guwange"), "구완게");
  assert.equal(names.nameOf(id2, "en", "Guwange"), "Guwange");

  // Setting both empty or calling reset removes the override.
  assert.equal(names.set(id2, { ko: "", en: "" }), true);
  assert.equal(names.get(id2), null);
  assert.equal(names.reset(id), true);
  assert.equal(names.get(id), null);
  assert.equal(names.reset(id), false);
});

test("forgetExtras removes saved homebrew names along with other per-app overrides", async () => {
  const id = "m-fcda15ca493d";
  names.set(id, { ko: "버추어 파이터 2" });
  assert.deepEqual(names.get(id), { ko: "버추어 파이터 2" });
  await forgetExtras(id);
  assert.equal(names.get(id), null);
});

test("homebrew API serves localized Korean names while keeping English fallback, and admin routes set/reset them", async () => {
  const express = (await import("express")).default;
  const http = await import("node:http");
  const { homebrewRouter, defaultService } = await import("../../src/routes/homebrew.js");
  const { mountHomebrewApi } = await import("../../src/routes/admin/homebrew-api.js");
  const { registry } = await import("../../src/capabilities/registry.js");

  const folder = path.join(hbDir, "guwange");
  fs.mkdirSync(folder, { recursive: true });
  // Minimal valid NRO NACP header isn't needed if we test defaultService + admin routes + router via a stub or real empty list,
  // and capability handler directly against registry.
  const cap = registry.all.find((c) => c.id === "homebrew_name_set");
  assert.ok(cap, "homebrew_name_set is registered");
  assert.equal(cap.http.path, "/admin/api/homebrew/name");

  const app = express();
  app.use(express.json());
  const adminRouter = express.Router();
  mountHomebrewApi(adminRouter, () => true);
  app.use("/admin", adminRouter);
  app.use("/api/homebrew", homebrewRouter({
    service: {
      ...defaultService,
      async list(lang) {
        return [{
          id: "m-2d38089296ec",
          name: names.nameOf("m-2d38089296ec", lang, "Guwange"),
          version: "1.0.1",
          author: "Test",
          size: 100,
          hash: "0".repeat(64),
          file_name: "guwange.nro",
          source: "manual",
          install_type: "file",
        }];
      },
    },
  }));

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    names.set("m-2d38089296ec", { ko: "구완게", en: "Guwange" });
    const koList = await (await fetch(`${base}/api/homebrew`, { headers: { "Accept-Language": "ko" } })).json();
    assert.equal(koList.homebrew[0].name, "구완게");

    const enList = await (await fetch(`${base}/api/homebrew`, { headers: { "Accept-Language": "en" } })).json();
    assert.equal(enList.homebrew[0].name, "Guwange");

    // Admin unknown id returns 404.
    const missing = await fetch(`${base}/admin/api/homebrew/name`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "m-000000000000", ko: "없는앱" }),
    });
    assert.equal(missing.status, 404);

    // Admin reset drops override cleanly.
    const resetRes = await fetch(`${base}/admin/api/homebrew/name/reset`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "m-2d38089296ec" }),
    });
    assert.equal(resetRes.status, 200);
    assert.equal(names.get("m-2d38089296ec"), null);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
