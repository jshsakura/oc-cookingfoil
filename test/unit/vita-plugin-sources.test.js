import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { PluginSourceError, cleanSource, createVitaPluginSources, createVitaPluginSync, folderOf, pickPluginAsset, pickZipPlugin } from "../../src/meta/vita-plugin-sources.js";
import { readPluginManifest } from "../../src/meta/homebrew-vita-plugin.js";

// Followed Vita plugins: a release's plugin lands in its own homebrew folder with the manifest a hand-placed one has.
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cook-vps-"));
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const URL_BASE = "https://github.com/owner/plug/releases/download/v1";

function release(tag, assets) {
  return { tag_name: tag, html_url: `https://github.com/owner/plug/releases/tag/${tag}`, assets: assets.map(({ name, body }) => ({ name, size: body.length, digest: `sha256:${sha(body)}`, browser_download_url: `${URL_BASE}/${name}` })) };
}

function fakeGithub(state) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, headers: opts.headers });
    if (url.endsWith("/releases/latest")) {
      if (opts.headers?.["If-None-Match"] === state.etag) return new Response(null, { status: 304 });
      return new Response(JSON.stringify(state.release), { status: 200, headers: { etag: state.etag } });
    }
    const body = state.files[url.split("/").pop()];
    return body ? new Response(body, { status: 200 }) : new Response("nope", { status: 404 });
  };
  return { fetchImpl, calls };
}

const source = (over = {}) => cleanSource({ repo: "owner/plug", sections: ["*main"], ...over });

test("a source goes through the manifest's own checks, and a bad one is refused with what is wrong", () => {
  assert.deepEqual(source(), { repo: "owner/plug", asset: null, sections: ["*main"], kernel: false, required: false, installPath: null, name: null, description: null });
  assert.equal(source({ repo: "https://github.com/owner/plug.git" }).repo, "owner/plug");
  assert.equal(source({ sections: ["*KERNEL"], kernel: true }).kernel, true);
  for (const [bad, code] of [[{ repo: "nope" }, "repo"], [{ sections: [] }, "sections"], [{ sections: ["main"] }, "sections"], [{ sections: ["*KERNEL"] }, "sections"],
    [{ installPath: "ur0:../x.suprx" }, "install_path"], [{ asset: "plug.exe" }, "asset"]]) {
    assert.throws(() => source(bad), (e) => e instanceof PluginSourceError && e.code === code, JSON.stringify(bad));
  }
});

test("the release file is the pattern's, else a plugin file, else a zip", () => {
  const r = release("v1", [{ name: "a.zip", body: Buffer.from("z") }, { name: "plug.suprx", body: Buffer.from("p") }, { name: "notes.txt", body: Buffer.from("n") }]);
  assert.equal(pickPluginAsset(r).name, "plug.suprx");
  assert.equal(pickPluginAsset(r, "*.zip").name, "a.zip");
  assert.equal(pickPluginAsset(r, "x*.suprx"), null);
  assert.equal(pickPluginAsset(release("v1", [{ name: "a.zip", body: Buffer.from("z") }])).name, "a.zip");
});

test("a zip's plugin is the one file of the source's kind, or the one named after the repository", () => {
  const e = (name) => ({ name, dir: false, link: false });
  assert.equal(pickZipPlugin([e("README.md"), e("bin/x.suprx")], source()).name, "bin/x.suprx");
  assert.equal(pickZipPlugin([e("a.suprx"), e("plug.suprx")], source()).name, "plug.suprx");
  assert.equal(pickZipPlugin([e("a.suprx"), e("b.suprx")], source()), null);
  assert.equal(pickZipPlugin([e("a.skprx")], source()), null);
  assert.equal(pickZipPlugin([{ name: "a.suprx", dir: false, link: true }], source()), null);
});

test("a new release is placed with a manifest a hand-placed plugin has, and the same release is not fetched twice", async () => {
  const root = tmp();
  const stateDir = tmp();
  try {
    const body = Buffer.from("plugin bytes");
    const gh = fakeGithub({ etag: '"e1"', release: release("v1.2", [{ name: "plug.suprx", body }]), files: { "plug.suprx": body } });
    const clock = { t: 1_000_000 };
    const sync = createVitaPluginSync({ root, stateDir, fetchImpl: gh.fetchImpl, now: () => clock.t });
    const s = source({ name: "Plug", description: "Does a thing" });
    assert.equal(await sync.check(s), "updated");
    const dir = path.join(root, folderOf("owner/plug"));
    assert.deepEqual(fs.readFileSync(path.join(dir, "plug.suprx")), body);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, ".cookingfoil.json"), "utf8"));
    assert.deepEqual(readPluginManifest(manifest, ["plug.suprx"]), { file: "plug.suprx", sections: ["*main"], install_path: "ur0:tai/plug.suprx", kernel: false, required: false, name: "Plug", description: "Does a thing", display_version: "v1.2", source_url: "https://github.com/owner/plug/releases/tag/v1.2" });
    assert.deepEqual(fs.readdirSync(dir).sort(), [".cookingfoil.json", "plug.suprx"]);
    // Within the interval nothing is asked; after it, a 304 asks GitHub once and downloads nothing.
    assert.equal(await sync.check(s), "skipped");
    clock.t += 31 * 60 * 1000;
    const before = gh.calls.length;
    assert.equal(await sync.check(s), "same");
    assert.equal(gh.calls.length, before + 1);
    assert.equal(gh.calls.at(-1).headers["If-None-Match"], '"e1"');
    // Changed rules apply to the same release at once.
    assert.equal(await sync.check({ ...s, sections: ["*main", "*NPXS10015"] }), "updated");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, ".cookingfoil.json"), "utf8")).sections, ["*main", "*NPXS10015"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a zip release gives its one plugin, and a renamed file replaces the old one", async () => {
  const root = tmp();
  const stateDir = tmp();
  const work = tmp();
  try {
    fs.writeFileSync(path.join(work, "plug.suprx"), "v2 bytes");
    fs.writeFileSync(path.join(work, "README.md"), "hi");
    execFileSync("zip", ["-q", path.join(work, "r.zip"), "plug.suprx", "README.md"], { cwd: work });
    const zip = fs.readFileSync(path.join(work, "r.zip"));
    const gh = fakeGithub({ etag: '"e2"', release: release("v2", [{ name: "r.zip", body: zip }]), files: { "r.zip": zip } });
    const sync = createVitaPluginSync({ root, stateDir, fetchImpl: gh.fetchImpl });
    const dir = path.join(root, folderOf("owner/plug"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "old.suprx"), "old");
    assert.equal(await sync.check(source()), "updated");
    assert.deepEqual(fs.readdirSync(dir).sort(), [".cookingfoil.json", "plug.suprx"]);
    assert.equal(fs.readFileSync(path.join(dir, "plug.suprx"), "utf8"), "v2 bytes");
    await sync.forget("owner/plug");
    assert.equal(fs.existsSync(dir), false);
  } finally {
    for (const d of [root, stateDir, work]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("a failing check leaves what was placed, is kept as the error, and is retried only after an hour", async () => {
  const root = tmp();
  const stateDir = tmp();
  try {
    const body = Buffer.from("ok");
    const state = { etag: '"e3"', release: release("v1", [{ name: "plug.suprx", body }]), files: { "plug.suprx": body } };
    const gh = fakeGithub(state);
    const clock = { t: 5_000_000 };
    const sync = createVitaPluginSync({ root, stateDir, fetchImpl: gh.fetchImpl, now: () => clock.t });
    await sync.check(source());
    state.release = release("v2", [{ name: "plug.suprx", body: Buffer.from("tampered!") }]);
    state.files["plug.suprx"] = Buffer.from("different");
    state.etag = '"e4"';
    clock.t += 31 * 60 * 1000;
    await assert.rejects(() => sync.check(source()), /size|digest/);
    assert.equal(fs.readFileSync(path.join(root, folderOf("owner/plug"), "plug.suprx"), "utf8"), "ok");
    assert.match((await sync.stateOf("owner/plug")).error.message, /size|digest/);
    const calls = gh.calls.length;
    assert.equal(await sync.check(source()), "skipped");
    assert.equal(gh.calls.length, calls);
    assert.deepEqual(fs.readdirSync(stateDir).filter((n) => n.startsWith("work-")), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("the list keeps its rules across a restart and a second add of a repository replaces them", () => {
  const dir = tmp();
  try {
    const file = path.join(dir, "vita-plugins.json");
    const a = createVitaPluginSources(file);
    a.set({ repo: "owner/plug", sections: ["*main"] });
    a.set({ repo: "OWNER/plug", sections: ["*NPXS10015"], required: true });
    const b = createVitaPluginSources(file);
    assert.equal(b.list().length, 1);
    assert.deepEqual([b.list()[0].sections, b.list()[0].required], [["*NPXS10015"], true]);
    assert.equal(b.remove("owner/plug"), true);
    assert.equal(b.remove("owner/plug"), false);
    assert.equal(createVitaPluginSources(file).list().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
