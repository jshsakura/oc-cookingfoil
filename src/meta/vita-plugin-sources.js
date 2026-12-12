/**
 * The GitHub repositories the server follows for Vita taiHEN plugins, kept from the admin page:
 * ${COOK_DATA_DIR}/homebrew/vita-plugins.json.
 *
 *   { version: 1, sources: [{ repo, asset, sections, kernel, required, installPath, name, description, addedAt }] }
 *
 * A plugin's release does not say which config.txt sections it belongs under, so the admin says it once per
 * repository. Each check puts the newest release's .suprx/.skprx in its own folder of the homebrew folder with the
 * .cookingfoil.json that readPluginManifest reads, so a followed plugin is listed, served and verified as a hand-placed one.
 */
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import debug from "../debug.js";
import { MANIFEST, extractEntry, globRegExp, parseRepo, sha256File, zipEntries } from "./homebrew.js";
import { readPluginManifest } from "./homebrew-vita-plugin.js";

export const FOLDER_PREFIX = "vita-plugin-";
const MAX_SOURCES = 100;
const MAX_PLUGIN_BYTES = 16 * 1024 * 1024;
const MAX_ZIP_BYTES = 64 * 1024 * 1024;
const API_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const ERROR_RETRY_MS = 60 * 60 * 1000;
const DOWNLOAD_PREFIX = "https://github.com/";
const USER_AGENT = "oc-cookingfoil";
const PATTERN_RE = /^[A-Za-z0-9_.*?\- ]{1,100}$/;
const PLUGIN_RE = /\.(suprx|skprx)$/i;
const PLAIN_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\.(suprx|skprx)$/i;

/** A refusal with a short code and a plain message. */
export class PluginSourceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const folderOf = (repo) => `${FOLDER_PREFIX}${repo.replace("/", "-").toLowerCase()}`;

/**
 * A source as the admin typed it, checked and cleaned, or a PluginSourceError naming what is wrong. Pure.
 * The sections, kernel flag and install path go through the same check a hand-placed manifest does.
 */
export function cleanSource(raw) {
  const repo = parseRepo(raw?.repo);
  if (!repo) throw new PluginSourceError("repo", "not a GitHub repository");
  const asset = String(raw.asset ?? "").trim() || null;
  if (asset && (!PATTERN_RE.test(asset) || !/\.(suprx|skprx|zip)$/i.test(asset))) throw new PluginSourceError("asset", "the release file pattern must end in .suprx, .skprx or .zip");
  const installPath = raw.installPath ? String(raw.installPath).trim() : null;
  const ext = (installPath ?? asset ?? "").match(/\.(suprx|skprx)$/i)?.[1]?.toLowerCase() ?? (raw.kernel ? "skprx" : "suprx");
  const probe = `plugin.${ext}`;
  const checked = readPluginManifest({ file: probe, sections: raw.sections, install_path: installPath ?? undefined, kernel: raw.kernel ?? undefined, required: raw.required ?? undefined, name: raw.name, description: raw.description }, [probe]);
  if (checked.error) throw new PluginSourceError(checked.error, `the plugin's ${checked.error} is not one a console may take`);
  return {
    repo,
    asset,
    sections: checked.sections,
    kernel: checked.kernel,
    required: checked.required,
    installPath,
    name: checked.name,
    description: checked.description,
  };
}

/** The release file to use: the pattern's first match, else a plugin file, else a zip. Pure. */
export function pickPluginAsset(release, pattern = null) {
  const assets = (release?.assets ?? [])
    .filter((a) => /\.(suprx|skprx|zip)$/i.test(a?.name ?? "") && String(a.browser_download_url ?? "").startsWith(DOWNLOAD_PREFIX))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (pattern) {
    const re = globRegExp(pattern);
    return assets.find((a) => re.test(a.name)) ?? null;
  }
  return assets.find((a) => PLUGIN_RE.test(a.name)) ?? assets[0] ?? null;
}

/** The plugin entry of a zip listing: the one file with the source's extension, preferring the repository's name. Pure. */
export function pickZipPlugin(entries, source) {
  const want = source.kernel ? "skprx" : "suprx";
  const files = entries.filter((e) => !e.dir && !e.link && PLAIN_RE.test(path.posix.basename(e.name)) && e.name.toLowerCase().endsWith(`.${want}`));
  if (files.length === 1) return files[0];
  const repoName = source.repo.split("/")[1].toLowerCase();
  const named = files.filter((e) => path.posix.basename(e.name).toLowerCase() === `${repoName}.${want}`);
  return named.length === 1 ? named[0] : null;
}

/**
 * Follows the sources: `check(repo)` looks at one release and, when it is new, writes its plugin under `root`.
 * `fetchImpl`, `token` (a string or a function) and `now` are injected for tests and the admin's saved key.
 */
export function createVitaPluginSync({ root, stateDir, fetchImpl = fetch, token = "", now = Date.now, checkIntervalMs = 30 * 60 * 1000 }) {
  const stateFile = (repo) => path.join(stateDir, `${repo.replace("/", "-").toLowerCase()}.json`);
  const readState = async (repo) => JSON.parse(await fsp.readFile(stateFile(repo), "utf8").catch(() => "null")) ?? {};
  const saveState = async (repo, state) => {
    await fsp.mkdir(stateDir, { recursive: true });
    await fsp.writeFile(`${stateFile(repo)}.tmp`, JSON.stringify(state));
    await fsp.rename(`${stateFile(repo)}.tmp`, stateFile(repo));
  };
  const headers = (extra = {}) => {
    const auth = typeof token === "function" ? token() : token;
    return { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json", ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...extra };
  };

  async function fetchTo(asset, dest, maxBytes) {
    if (!(asset.size > 0) || asset.size > maxBytes) throw new Error(`${asset.name} is not between 1 and ${maxBytes} bytes`);
    const res = await fetchImpl(asset.browser_download_url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`download answered ${res.status}`);
    let received = 0;
    const capped = async function* (source) {
      for await (const chunk of source) {
        received += chunk.length;
        if (received > asset.size) throw new Error(`body is larger than the release's ${asset.size} bytes`);
        yield chunk;
      }
    };
    await pipeline(Readable.fromWeb(res.body), capped, fs.createWriteStream(dest));
    const sha = await sha256File(dest);
    if ((await fsp.stat(dest)).size !== asset.size) throw new Error("the size differs from the release's");
    if (asset.digest && asset.digest !== `sha256:${sha}`) throw new Error("the digest differs from the release's");
    return sha;
  }

  /** Puts the plugin file and its manifest in the source's folder; the manifest goes last so a scan never sees half. */
  async function place(source, release, file, from) {
    const dir = path.join(root, folderOf(source.repo));
    await fsp.mkdir(dir, { recursive: true });
    const part = path.join(dir, `.${file}.part`);
    await fsp.copyFile(from, part);
    await fsp.rename(part, path.join(dir, file));
    const manifest = {
      platform: "vita",
      kind: "plugin",
      file,
      sections: source.sections,
      kernel: source.kernel,
      required: source.required,
      ...(source.installPath ? { install_path: source.installPath } : {}),
      name: source.name ?? source.repo.split("/")[1],
      ...(source.description ? { description: source.description } : {}),
      display_version: String(release.tag_name ?? "").slice(0, 32) || null,
      source_url: release.html_url ?? `https://github.com/${source.repo}`,
    };
    const checked = readPluginManifest(manifest, [file]);
    if (checked.error) throw new Error(`the manifest's ${checked.error} is not one a console may take`);
    await fsp.writeFile(path.join(dir, `${MANIFEST}.tmp`), JSON.stringify(manifest));
    await fsp.rename(path.join(dir, `${MANIFEST}.tmp`), path.join(dir, MANIFEST));
    // A release that renamed its file leaves the old one behind: the folder holds exactly the file the manifest names.
    for (const name of await fsp.readdir(dir)) if (PLUGIN_RE.test(name) && name !== file) await fsp.rm(path.join(dir, name), { force: true });
  }

  /** Looks at `source`'s latest release. Returns "same", "updated" or "skipped"; throws on a failing check. */
  async function check(source, { force = false } = {}) {
    const prev = await readState(source.repo);
    if (!force && prev.error && now() - prev.error.at < ERROR_RETRY_MS) return "skipped";
    const sameRules = JSON.stringify(prev.rules ?? null) === JSON.stringify(rulesOf(source));
    if (!force && sameRules && !prev.error && prev.checked_at != null && now() - prev.checked_at < checkIntervalMs) return "skipped";
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${source.repo}/releases/latest`, {
        headers: headers(!force && sameRules && prev.etag ? { "If-None-Match": prev.etag } : {}),
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (res.status === 304) {
        await saveState(source.repo, { ...prev, checked_at: now(), error: null });
        return "same";
      }
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const release = await res.json();
      const asset = pickPluginAsset(release, source.asset);
      if (!asset) throw new Error(`release ${release.tag_name} has no ${source.asset ?? ".suprx, .skprx or .zip"} file`);
      await fsp.mkdir(stateDir, { recursive: true });
      const work = await fsp.mkdtemp(path.join(stateDir, "work-"));
      try {
        const zipped = /\.zip$/i.test(asset.name);
        const got = path.join(work, zipped ? "release.zip" : "plugin");
        const assetSha = await fetchTo(asset, got, zipped ? MAX_ZIP_BYTES : MAX_PLUGIN_BYTES);
        let file = asset.name;
        let from = got;
        if (zipped) {
          const entry = pickZipPlugin(await zipEntries(got), source);
          if (!entry) throw new Error(`${asset.name} does not hold exactly one ${source.kernel ? ".skprx" : ".suprx"} plugin`);
          file = path.posix.basename(entry.name);
          from = path.join(work, "inner");
          await extractEntry(got, entry.name, from, MAX_PLUGIN_BYTES);
        }
        if (!PLAIN_RE.test(file)) throw new Error(`${file} is not a plugin file name a console may take`);
        await place(source, release, file, from);
        await saveState(source.repo, { rules: rulesOf(source), etag: res.headers.get("etag"), checked_at: now(), tag: release.tag_name, asset: asset.name, sha256: assetSha, file, error: null });
      } finally {
        await fsp.rm(work, { recursive: true, force: true });
      }
      return "updated";
    } catch (err) {
      await saveState(source.repo, { ...prev, checked_at: now(), error: { at: now(), message: err.message } });
      debug.error("vita plugins: %s: %s", source.repo, err.message);
      throw err;
    }
  }

  /** What the placed manifest depends on besides the release: a changed rule is applied to the same release again. */
  const rulesOf = (s) => ({ asset: s.asset, sections: s.sections, kernel: s.kernel, required: s.required, installPath: s.installPath, name: s.name, description: s.description });

  /** The state the admin page shows for one source. */
  const stateOf = (repo) => readState(repo);

  /** Removes what a source placed. */
  async function forget(repo) {
    await fsp.rm(path.join(root, folderOf(repo)), { recursive: true, force: true });
    await fsp.rm(stateFile(repo), { force: true });
  }

  return { check, stateOf, forget };
}

// ─── the list the admin keeps ────────────────────────────────────────────

export function createVitaPluginSources(file) {
  let sources = null;
  const load = () => {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      return (saved.sources ?? []).map((s) => ({ ...cleanSource(s), addedAt: s.addedAt ?? null }));
    } catch (err) {
      if (err.code !== "ENOENT") debug.error("vita plugins: ignoring %s: %s", file, err.message);
      return [];
    }
  };
  const persist = (next) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ version: 1, sources: next }, null, 1)}\n`);
    fs.renameSync(`${file}.tmp`, file);
    sources = next;
  };
  const list = () => (sources ??= load()).map((s) => ({ ...s }));
  const find = (repo) => list().find((s) => s.repo.toLowerCase() === String(repo ?? "").toLowerCase());
  return {
    list,
    find,
    /** Adds or, for a repository already followed, replaces its rules. */
    set(raw) {
      const entry = cleanSource(raw);
      const have = find(entry.repo);
      if (!have && list().length >= MAX_SOURCES) throw new PluginSourceError("tooMany", `at most ${MAX_SOURCES} plugin sources`);
      const stored = { ...entry, addedAt: have?.addedAt ?? Date.now() };
      persist(have ? list().map((s) => (s.repo === have.repo ? stored : s)) : [...list(), stored]);
      return stored;
    },
    remove(repo) {
      const have = find(repo);
      if (!have) return false;
      persist(list().filter((s) => s.repo !== have.repo));
      return true;
    },
  };
}
