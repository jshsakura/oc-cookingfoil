import { test } from "node:test";
import { freePort } from "../support/free-port.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adminSession } from "../support/web-session.js";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;

function fakeNro(name, version) {
  const head = Buffer.alloc(0x100);
  head.write("NRO0", 0x10);
  head.writeUInt32LE(0x100, 0x18);
  const aset = Buffer.alloc(0x38);
  aset.write("ASET", 0);
  aset.writeBigUInt64LE(0x38n, 0x18);
  aset.writeBigUInt64LE(0x4000n, 0x20);
  const nacp = Buffer.alloc(0x4000);
  nacp.write(name, 0);
  nacp.write(version, 0x3060);
  return Buffer.concat([head, aset, nacp]);
}

async function boot() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "cf-hblist-"));
  fs.mkdirSync(path.join(data, "games"));
  fs.mkdirSync(path.join(data, "hb", "tool"), { recursive: true });
  fs.writeFileSync(path.join(data, "hb", "tool", "tool.nro"), fakeNro("Tool", "1.4.0"));
  const child = spawn(process.execPath, ["./src/index.js"], {
    cwd: path.join(import.meta.dirname, "../.."),
    env: { ...process.env, COOK_PORT: String(PORT), COOK_DATA_DIR: data, COOK_GAMES_DIR: path.join(data, "games"), COOK_HOMEBREW_DIR: path.join(data, "hb"),
      COOK_AUTH_USERS: "alice:alice-password", COOK_ADMIN_PASSWORD: "admin-password-123", COOK_TITLEDB_AUTO_FETCH: "false" },
    stdio: "ignore",
  });
  for (let i = 0; i < 240; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return child;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill("SIGKILL");
  throw new Error("server did not start");
}

/** The ids of the homebrew folder scans the activity list knows, running or finished. */
function scanIds(node, out = new Set()) {
  if (Array.isArray(node)) for (const n of node) scanIds(n, out);
  else if (node && typeof node === "object") {
    if (node.kind === "scan:homebrew") out.add(node.id);
    for (const v of Object.values(node)) scanIds(v, out);
  }
  return out;
}

test("the admin's homebrew list is answered from the last scan, without reading the folder again", async () => {
  const child = await boot();
  try {
    const A = await adminSession(BASE, "alice", "alice-password", "admin-password-123");
    const list = async () => (await (await fetch(`${BASE}/admin/api/homebrew`, { headers: A })).json()).manual.map((m) => m.name);
    const scans = async () => scanIds(await (await fetch(`${BASE}/api/activity`, { headers: A })).json()).size;

    // The scan made on start lists the app.
    let names = [];
    for (let i = 0; i < 40 && !names.length; i++) {
      names = await list();
      if (!names.length) await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(names.join(), "Tool");
    const before = await scans();
    assert.ok(before >= 1, "the scan on start is in the activity list");

    for (let i = 0; i < 3; i++) assert.equal((await list()).join(), "Tool");
    assert.equal(await scans(), before, "opening the list starts no scan");

    // Asked for by name, the folder is still read again.
    assert.equal((await fetch(`${BASE}/admin/api/homebrew/rescan`, { method: "POST", headers: A })).status, 200);
    let after = before;
    for (let i = 0; i < 40 && after === before; i++) {
      await new Promise((r) => setTimeout(r, 100));
      after = await scans();
    }
    assert.equal(after, before + 1);
  } finally {
    child.kill("SIGKILL");
  }
});
