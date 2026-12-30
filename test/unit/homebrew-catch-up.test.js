import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freePort } from "../support/free-port.js";
import { webSession } from "../support/web-session.js";

// The list is kept over a restart, and what changed meanwhile told no watch of it.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cf-hb-catch-"));
const dirs = Object.fromEntries(["data", "games", "homebrew"].map((d) => [d, path.join(root, d)]));
for (const d of Object.values(dirs)) fs.mkdirSync(d);
after(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (folder, category) => {
  fs.mkdirSync(path.join(dirs.homebrew, folder), { recursive: true });
  fs.writeFileSync(path.join(dirs.homebrew, folder, "a.foil"), Buffer.alloc(2048));
  fs.writeFileSync(path.join(dirs.homebrew, folder, ".cookingfoil.json"), JSON.stringify({ platform: "esp32", kind: "foil", file: "a.foil", name: folder, category }));
};

/** Runs the server until `done` holds of its { name: category } list, and gives that list. */
async function served(done) {
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["./src/index.js"], {
    cwd: path.join(import.meta.dirname, "../.."), stdio: "ignore",
    env: { ...process.env, COOK_STORAGE_DIR: "", COOK_PORT: String(port), COOK_DATA_DIR: dirs.data, COOK_GAMES_DIR: dirs.games, COOK_HOMEBREW_DIR: dirs.homebrew,
      COOK_AUTH_USERS: "alice:alice-password", COOK_ADMIN_PASSWORD: "admin-password-123", COOK_TITLEDB_AUTO_FETCH: "false" },
  });
  const pause = () => new Promise((r) => setTimeout(r, 250));
  try {
    for (let i = 0; !(await fetch(`${base}/healthz`).then((r) => r.ok, () => false)); i++) {
      assert.ok(i < 240 && child.exitCode === null, "server did not start");
      await pause();
    }
    const headers = await webSession(base, "alice", "alice-password");
    let list = {};
    for (let i = 0; i < 120 && !done(list); i++) {
      const r = await fetch(`${base}/api/homebrew?platform=esp32`, { headers });
      list = r.ok ? Object.fromEntries((await r.json()).homebrew.map((a) => [a.name, a.category])) : {};
      if (!done(list)) await pause();
    }
    return list;
  } finally {
    child.kill("SIGKILL");
    await new Promise((r) => (child.exitCode === null && child.signalCode === null ? child.once("exit", r) : r()));
  }
}

test("an app that changed or came while the server was down is read again when it starts", { timeout: 150_000 }, async () => {
  put("dots", "learn");
  put("still", "life");
  assert.deepEqual(await served((l) => Object.keys(l).length === 2), { dots: "learn", still: "life" });
  put("dots", "pet");
  put("maps", "explore");
  assert.deepEqual(await served((l) => l.dots === "pet" && l.maps), { dots: "pet", still: "life", maps: "explore" });
});
