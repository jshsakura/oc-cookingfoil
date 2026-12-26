import { test } from "node:test";
import { freePort } from "../support/free-port.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NONCE, NONCE_SLOT, policy, scriptHashes, withNonce } from "../../src/security/csp.js";
import { webSession } from "../support/web-session.js";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;

let data;
async function boot() {
  data = fs.mkdtempSync(path.join(os.tmpdir(), "cf-csp-"));
  fs.mkdirSync(path.join(data, "games"));
  fs.writeFileSync(path.join(data, "games", "kept.js"), "window.ran = true");
  const child = spawn(process.execPath, ["./src/index.js"], {
    cwd: path.join(import.meta.dirname, "../.."),
    env: { ...process.env, COOK_PORT: String(PORT), COOK_DATA_DIR: data, COOK_GAMES_DIR: path.join(data, "games"),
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

/** Every inline script of a page that the browser would run: { nonce, body }. */
function inlineScripts(html) {
  const out = [];
  for (const [, attrs, body] of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script/gi)) {
    if (/application\/(ld\+)?json/.test(attrs)) continue;
    out.push({ nonce: attrs.match(/nonce="([^"]+)"/)?.[1] ?? null, body });
  }
  return out;
}

const sha = (text) => `'sha256-${crypto.createHash("sha256").update(text).digest("base64")}'`;

test("a page's marked scripts get one fresh nonce; a page with none gets no inline allowance", () => {
  const page = `<p>hi</p><script${NONCE}>a()</script><script${NONCE}>b()</script>`;
  const first = withNonce(page);
  const second = withNonce(page);
  const nonces = [...first.html.matchAll(/nonce="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(nonces.length, 2);
  assert.equal(nonces[0], nonces[1]);
  assert.ok(first.policy.includes(`'nonce-${nonces[0]}'`));
  assert.equal(first.html.includes(NONCE_SLOT), false);
  assert.notEqual(first.policy, second.policy);
  assert.equal(withNonce("<p>no script</p>"), null);
  assert.equal(policy().includes("unsafe-inline'; style"), false);
  assert.ok(/script-src 'self';/.test(policy()));
});

test("hashes cover the scripts a browser runs and skip data blocks and files", () => {
  const html = `<script src="/a.js"></script><script type="application/json">{"a":1}</script><script>run()</script><SCRIPT>two()</SCRIPT>`;
  const hashes = scriptHashes(html);
  assert.equal(hashes.length, 2);
  assert.ok(hashes.includes(sha("run()")));
  assert.ok(hashes.includes(sha("two()")));
});

test("the server sends a policy with every answer, and each page's own scripts pass it", async () => {
  const child = await boot();
  try {
    const session = await webSession(BASE, "alice", "alice-password");
    const gate = await fetch(`${BASE}/admin`, { headers: { ...session, Accept: "text/html" } });
    const gateCsp = gate.headers.get("content-security-policy");
    const gateHtml = await gate.text();
    const gateScripts = inlineScripts(gateHtml);
    assert.ok(gateScripts.length > 0, "the admin sign-in page has a script");
    assert.equal(gateHtml.includes(NONCE_SLOT), false);
    for (const [i, s] of gateScripts.entries()) assert.ok(s.nonce && gateCsp.includes(`'nonce-${s.nonce}'`), `admin sign-in script ${i} carries the answer's nonce`);
    const again = await fetch(`${BASE}/admin`, { headers: { ...session, Accept: "text/html" } });
    assert.notEqual(again.headers.get("content-security-policy"), gateCsp);

    const health = await fetch(`${BASE}/healthz`);
    const plain = health.headers.get("content-security-policy");
    assert.ok(plain.includes("script-src 'self';"));
    assert.ok(plain.includes("object-src 'none'"));
    assert.ok(plain.includes("frame-ancestors 'none'"));

    const home = await fetch(`${BASE}/`, { headers: { ...session, Accept: "text/html" } });
    assert.equal(home.status, 200);
    const homeCsp = home.headers.get("content-security-policy");
    const homeHtml = await home.text();
    const homeScripts = inlineScripts(homeHtml);
    assert.ok(homeScripts.length > 0, "the home page has scripts");
    for (const [i, s] of homeScripts.entries()) assert.ok(homeCsp.includes(sha(s.body)), `home script ${i} is listed by hash`);
    assert.equal(/\son[a-z]+="/.test(homeHtml.replace(/<script[\s\S]*?<\/script>/gi, "")), false, "no inline event handler in the home page's markup");


    const kept = await fetch(`${BASE}/kept.js`, { headers: session });
    assert.equal(kept.status, 200);
    assert.equal(kept.headers.get("content-type"), "application/octet-stream");
    assert.equal(kept.headers.get("x-content-type-options"), "nosniff");
  } finally {
    child.kill("SIGKILL");
    fs.rmSync(data, { recursive: true, force: true });
  }
});
