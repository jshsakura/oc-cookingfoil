import { test } from "node:test";
import { freePort } from "../support/free-port.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adminSession } from "../support/web-session.js";

// The admin follows Vita plugins from GitHub; a rule a console could not take is refused before anything is saved.
// A followed repository is never added here: it would start a real request to GitHub.
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;

async function boot() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cf-vita-plugins-"));
  fs.mkdirSync(path.join(data, "games"));
  fs.mkdirSync(path.join(data, "hb"));
  const child = spawn(process.execPath, ["./src/index.js"], {
    cwd: path.join(import.meta.dirname, "../.."),
    env: { ...process.env, COOK_PORT: String(PORT), COOK_DATA_DIR: data, COOK_GAMES_DIR: path.join(data, "games"), COOK_HOMEBREW_DIR: path.join(data, "hb"),
      COOK_HOMEBREW_REPOS: "", COOK_RETRO_DIR: path.join(data, "retro"), COOK_RETRO_META: "false", COOK_AUTH_USERS: "alice:alice-password",
      COOK_ADMIN_PASSWORD: "admin-password-123", COOK_TITLEDB_AUTO_FETCH: "false" },
    stdio: "ignore",
  });
  for (let i = 0; i < 240; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return { child, data };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill("SIGKILL");
  throw new Error("server did not start");
}

test("the plugin list starts empty and refuses a repository, section or path a console could not take", async () => {
  const { child, data } = await boot();
  try {
    const A = { ...(await adminSession(BASE, "alice", "alice-password", "admin-password-123")), "Content-Type": "application/json" };
    const call = async (method, url, body) => {
      const r = await fetch(`${BASE}${url}`, { method, headers: A, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    assert.deepEqual(await call("GET", "/admin/api/vita-plugins"), { status: 200, body: { sources: [] } });
    for (const [bad, code] of [[{ repo: "nope", sections: ["*main"] }, "repo"], [{ repo: "o/p", sections: [] }, "sections"], [{ repo: "o/p", sections: ["*KERNEL"] }, "sections"],
      [{ repo: "o/p", sections: ["*main"], installPath: "ur0:../x.suprx" }, "install_path"]]) {
      const r = await call("POST", "/admin/api/vita-plugins", bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.body.code, code, JSON.stringify(bad));
    }
    assert.equal((await call("POST", "/admin/api/vita-plugins/check", { repo: "o/p" })).status, 404);
    assert.equal((await call("POST", "/admin/api/vita-plugins/remove", { repo: "o/p" })).status, 404);
    assert.deepEqual((await call("GET", "/admin/api/vita-plugins")).body, { sources: [] });
    assert.equal((await fetch(`${BASE}/admin/api/vita-plugins`)).status === 200, false, "a visitor without a session reads nothing");
  } finally {
    child.kill("SIGKILL");
    fs.rmSync(data, { recursive: true, force: true });
  }
});
