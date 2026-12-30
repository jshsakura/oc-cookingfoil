/**
 * Putting songs and .foil apps on the ESP32 consoles from the admin page, and changing what they say.
 * Each is a folder of its own in the homebrew folder with a .cookingfoil.json (meta/homebrew-esp32.js),
 * exactly as one placed by hand, so everything here also works on those.
 *
 *   a song   <homebrew>/song-<name>-<8 of its sha256>/   the Opus file (meta/song.js), cover.jpg
 *   an app   <homebrew>/foil-<its id, else its file name>/   the .foil; the same app sent again is a new version of it
 *
 * What an upload replaces goes to the trash. A new one is its uploader's alone until it is shared.
 */
import crypto from "crypto";
import fsp from "fs/promises";
import path from "path";
import debug from "../../debug.js";
import { homebrewDir } from "../../helpers/envs.js";
import { moveNoClobber } from "../../library/safe-move.js";
import * as trashService from "../../library/trash-service.js";
import { cropOf, uprightSize } from "../../meta/art-crop.js";
import { ESP32_ICON, shrink } from "../../meta/art-ingest.js";
import { readFoil } from "../../meta/foil-pack.js";
import * as descriptions from "../../meta/homebrew-descriptions.js";
import * as media from "../../meta/homebrew-media.js";
import * as names from "../../meta/homebrew-names.js";
import { ESP32_CATEGORIES } from "../../meta/homebrew-esp32.js";
import { MANIFEST, idFor, noteManualHome, sha256File } from "../../meta/homebrew.js";
import { UploadError } from "../../meta/library-upload.js";
import { SONG_EXT_RE, SongError, coverJpeg, coverOf, nameFromFile, readSong, writeSong } from "../../meta/song.js";
import { manualApps, refreshManualApp } from "../homebrew.js";
import { HomebrewUploadError } from "./homebrew-upload.js";

const FOIL_EXT_RE = /\.foil$/i;
const LIMITS = { name: 80, author: 80, version: 32, description: 2000 };
const refuse = (key, vars) => new HomebrewUploadError(key, key, vars);

/** Whether an upload is songs and .foil apps and nothing else. Pure. */
export const takesEsp32 = (items) => items.length > 0 && items.every((i) => SONG_EXT_RE.test(i.rel) || FOIL_EXT_RE.test(i.rel));

/** A folder or file name out of what something is called: small letters, digits, - and _; "" when none are left. Pure. */
export const slugOf = (name) => String(name ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9_]+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 40).replace(/[-_]+$/, "");

const readManifest = async (dir) => JSON.parse(await fsp.readFile(path.join(dir, MANIFEST), "utf8"));
async function writeManifest(dir, manifest) {
  const waiting = path.join(dir, `${MANIFEST}.new`);
  await fsp.writeFile(waiting, JSON.stringify(manifest, null, 1));
  await fsp.rename(waiting, path.join(dir, MANIFEST));
}

// One change at a time, so two never read and write the same manifest around each other.
let last = Promise.resolve();
const inTurn = (fn) => (last = last.catch(() => {}).then(fn));

const songFailed = (err, name) => {
  if (!(err instanceof SongError)) return err;
  debug.error("esp32: %s: %s", name, err.message);
  return err.code === "missing" ? refuse("esp32.noFfmpeg") : refuse("esp32.badSong", { name });
};

/** Moves a finished folder into the homebrew folder and lists it. */
async function placeFolder(built, folder) {
  const dest = path.join(homebrewDir, folder);
  noteManualHome(folder, dest, false);
  if (!(await moveNoClobber(built, dest))) throw UploadError.of(409, "upload.exists", { name: folder });
  await refreshManualApp(folder);
  return { id: idFor("manual", folder), folder };
}

/** Converts `abs`, sent as `fileName`, to the Opus file `to`: { title, artist, cover } as its tags have them now. What `typed` gives wins over the file's own. */
async function convert(abs, fileName, to, work, typed = {}) {
  try {
    const song = await readSong(abs);
    const byName = nameFromFile(fileName);
    const title = typed.name || (song.title ?? byName.title ?? "song");
    const artist = typed.author || (song.artist ?? (song.title ? null : byName.artist));
    const cover = typed.picture ?? (song.cover ? await coverOf(abs, work) : null);
    await writeSong(abs, to, { title, artist, cover, copy: song.codec === "opus" }, work);
    return { title, artist, cover };
  } catch (err) {
    throw songFailed(err, fileName);
  }
}

/** What a song's file is called on a person's own disk. Pure. */
export const downloadName = (title, artist) => `${[artist, title].filter(Boolean).join(" - ").replace(/[\\/:*?"<>|\p{Cc}]+/gu, "_").replace(/^\.+/, "_")}.opus`;

/** A song converted for its sender alone, listed nowhere: { path, name }, the file being in `work`. */
export async function convertSong(abs, fileName, work) {
  const out = path.join(work, "converted.opus");
  const { title, artist } = await convert(abs, fileName, out, work);
  return { path: out, name: downloadName(title, artist) };
}

/** An app's own file and the name to save it under, or null. */
export async function fileOf(id) {
  const app = await esp32App(id);
  return app ? { path: app.path, name: /\.opus$/i.test(app.path) ? downloadName(app.name, app.author) : path.basename(app.path) } : null;
}

async function placeSong(item, work, accounts, typed) {
  const fileName = path.posix.basename(item.rel);
  // The same file twice is the same folder, so it is said before the long part.
  const mark = (await sha256File(item.abs)).slice(0, 8);
  const had = (await manualApps()).find((m) => m.kind === "music" && path.basename(path.dirname(m.path)).endsWith(`-${mark}`));
  if (had) throw UploadError.of(409, "upload.exists", { name: had.name });
  const sound = path.join(work, "placed.opus");
  const { title, artist, cover } = await convert(item.abs, fileName, sound, work, typed);
  const stem = `${slugOf(title) || "song"}-${mark}`;
  const built = path.join(work, `song-${stem}`);
  await fsp.mkdir(built);
  if (cover) await fsp.writeFile(path.join(built, "cover.jpg"), cover);
  await fsp.rename(sound, path.join(built, `${stem}.opus`));
  await writeManifest(built, {
    platform: "esp32", kind: "music", file: `${stem}.opus`, name: title, ...(artist ? { author: artist } : {}), ...accounts,
    ...(cover ? { icon: "cover.jpg" } : {}), own_metadata: false,
  });
  const { size } = await fsp.stat(path.join(built, `${stem}.opus`));
  return { ...(await placeFolder(built, `song-${stem}`)), kind: "music", name: title, before: (await fsp.stat(item.abs)).size, size };
}

async function placeFoil(item, work, accounts, by) {
  const fileName = path.posix.basename(item.rel);
  const about = await readFoil(item.abs);
  if (!about) throw refuse("esp32.badFoil", { name: fileName });
  const stem = slugOf(fileName.replace(FOIL_EXT_RE, "")) || (await sha256File(item.abs)).slice(0, 8);
  const folder = `foil-${about.id ?? stem}`;
  const app = (await manualApps()).find((m) => m.id === idFor("manual", folder));
  if (app) return replaceFoil(app, item, about, by);
  const built = path.join(work, folder);
  await fsp.mkdir(built);
  const { size } = await fsp.stat(item.abs);
  await fsp.rename(item.abs, path.join(built, `${stem}.foil`));
  const name = (about.name ?? fileName.replace(FOIL_EXT_RE, "")).slice(0, LIMITS.name);
  await writeManifest(built, {
    platform: "esp32", kind: "foil", ...(about.category ? { category: about.category } : {}), file: `${stem}.foil`, name, ...(about.version ? { version: about.version.slice(0, LIMITS.version) } : {}),
    ...(about.summary ? { description: about.summary.slice(0, LIMITS.description) } : {}), ...accounts, own_metadata: false,
  });
  return { ...(await placeFolder(built, folder)), kind: "foil", name, size };
}

/** A new version of a .foil app: its name, picture, words and who sees it stay, the old file goes to the trash. */
async function replaceFoil(app, item, about, by) {
  const dir = path.dirname(app.path);
  const folder = path.basename(dir);
  const file = path.basename(app.path);
  // It waits in the app's folder under a name the scan skips, so a failure never leaves the app with no file.
  const waiting = path.join(dir, `.${file}.replacing`);
  if (!(await moveNoClobber(item.abs, waiting))) throw refuse("fileReplace.taken", { name: file });
  try {
    await trashService.trash("homebrew", [{ rel: `${folder}/${file}` }], { kind: "homebrew", action: "homebrew-file-replace", by, name: app.name });
  } catch (err) {
    await fsp.rename(waiting, item.abs);
    throw refuse("upload.replaceToTrash", { name: file, why: err.message });
  }
  await fsp.rename(waiting, app.path);
  const manifest = await readManifest(dir);
  // The old number would call the new file old; a pack that gives none leaves none.
  const { version: _old, ...rest } = manifest;
  await writeManifest(dir, { ...rest, ...(about.version ? { version: about.version.slice(0, LIMITS.version) } : {}) });
  await refreshManualApp(folder);
  return { id: app.id, folder, kind: "foil", name: app.name, size: (await fsp.stat(app.path)).size, replaced: true };
}

/**
 * items: songs and .foil files as received. `owner` alone sees what is new; null shares it. `typed` { name, author, picture }
 * is what the sender said of the one item, picture being what squarePicture made. Returns what upload-api.js answers.
 */
export async function placeEsp32(items, work, { by = null, owner = null, typed = {} } = {}) {
  const accounts = owner ? { accounts: [owner] } : {};
  return inTurn(async () => {
    const placed = [];
    for (const item of items) placed.push(FOIL_EXT_RE.test(item.rel) ? await placeFoil(item, work, accounts, by) : await placeSong(item, work, accounts, typed));
    debug.log("esp32: placed %s", placed.map((p) => p.folder).join(", "));
    return { where: placed.map((p) => `homebrew/${p.folder}`).join(", "), files: placed.length, placed, shared: !owner };
  });
}

/** The ESP32 app of this id in a folder of its own, or null. */
async function esp32App(id) {
  const app = (await manualApps()).find((m) => m.id === String(id ?? "") && m.install_type === "esp32");
  return app && path.dirname(path.dirname(app.path)) === path.resolve(homebrewDir) ? app : null;
}

/** One .foil as the new version of the app `id`, whatever the file is called. */
export async function replaceEsp32File(items, id, _work, { by = null } = {}) {
  return inTurn(async () => {
    const app = await esp32App(id);
    if (!app) throw refuse("fileReplace.unknown");
    if (items.length !== 1 || app.kind !== "foil" || !FOIL_EXT_RE.test(items[0].rel)) throw refuse("fileReplace.kind", { name: app.name, want: `.${app.kind === "foil" ? "foil" : path.extname(app.path).slice(1)}` });
    const about = await readFoil(items[0].abs);
    if (!about) throw refuse("esp32.badFoil", { name: path.posix.basename(items[0].rel) });
    const placed = await replaceFoil(app, items[0], about, by);
    return { where: `homebrew/${placed.folder}`, files: 1, placed: [placed] };
  });
}

/** A song's file again with other tags or another cover; its sound is not touched. Only Opus files are written to. */
async function retag(app, dir, manifest, work, cover) {
  if (manifest.kind !== "music" || !/\.opus$/i.test(manifest.file)) return;
  const out = path.join(work, "song.opus");
  try {
    await writeSong(app.path, out, { title: manifest.name, artist: manifest.author ?? null, cover, copy: true }, work);
  } catch (err) {
    throw songFailed(err, manifest.file);
  }
  await fsp.rename(out, path.join(dir, manifest.file));
}

const line = (v, max) => String(v ?? "").replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, max).trim();

/**
 * Changes what an app says of itself. `fields`: name, author, version, description (empty clears it; a name cannot be),
 * shared (true: every account, false: `owner` alone, unless it names accounts already). Only what is given changes.
 * A firmware's version is what its devices compare, so it is never typed here.
 */
export async function changeEsp32(id, fields, work, { owner = null } = {}) {
  return inTurn(async () => {
    const app = await esp32App(id);
    if (!app) throw refuse("homebrew.noApp");
    const dir = path.dirname(app.path);
    const before = await readManifest(dir);
    const manifest = { ...before };
    for (const key of ["name", "author", "version"]) {
      if (typeof fields[key] !== "string" || (key === "version" && app.kind === "firmware")) continue;
      manifest[key] = line(fields[key], LIMITS[key]) || undefined;
    }
    if (typeof fields.description === "string") manifest.description = fields.description.replace(/[^\P{Cc}\n]/gu, "").trim().slice(0, LIMITS.description) || undefined;
    if (ESP32_CATEGORIES.includes(fields.category) && (app.kind === "foil" || app.kind === "wasm")) manifest.category = fields.category === "app" ? "app" : undefined;
    if (!manifest.name) throw refuse("esp32.noName");
    if (fields.shared === true) manifest.accounts = undefined;
    else if (fields.shared === false && !before.accounts) {
      if (!owner) throw refuse("esp32.noAccount");
      manifest.accounts = [owner];
    }
    if (manifest.name !== before.name || manifest.author !== before.author) {
      const cover = manifest.icon ? await fsp.readFile(path.join(dir, manifest.icon)).then(coverJpeg).catch(() => null) : null;
      await retag(app, dir, manifest, work, cover);
    }
    await writeManifest(dir, manifest);
    // Names and descriptions set elsewhere would go on hiding what was just typed.
    if (typeof fields.name === "string") names.reset(app.id);
    if (typeof fields.description === "string") descriptions.reset(app.id);
    await refreshManualApp(path.basename(dir));
  });
}

/** `raw` as a song's cover or an app's icon: the area `crop` picks, else the middle square, made small. */
export async function squarePicture(raw, { song, crop = null }) {
  try {
    let area = crop;
    if (!area) {
      const { width, height } = await uprightSize(raw, "none");
      const side = Math.min(width, height);
      area = { x: (width - side) / 2 / width, y: (height - side) / 2 / height, w: side / width, h: side / height };
    }
    const cut = await cropOf(raw, area, { failOn: "none" });
    return await (song ? coverJpeg(cut) : shrink(cut, ESP32_ICON));
  } catch {
    throw refuse("image.unreadable");
  }
}

/** What an app says of itself now, for the site's edit page, or null. */
export async function aboutEsp32(id) {
  const app = await esp32App(id);
  if (!app) return null;
  const { name, author, version, description, accounts } = await readManifest(path.dirname(app.path));
  return { id: app.id, kind: app.kind, ...(app.category ? { category: app.category } : {}), name: name ?? app.name, author: author ?? "", version: version ?? "", description: description ?? "", shared: !accounts };
}

/** Another picture: a song's cover, in its file too, or an app's icon. */
export async function pictureEsp32(id, raw, work, { crop = null } = {}) {
  return inTurn(async () => {
    const app = await esp32App(id);
    if (!app) throw refuse("homebrew.noApp");
    const dir = path.dirname(app.path);
    const manifest = await readManifest(dir);
    const song = app.kind === "music";
    const picture = await squarePicture(raw, { song, crop });
    if (song) await retag(app, dir, manifest, work, picture);
    const icon = song ? "cover.jpg" : "icon.webp";
    const waiting = path.join(dir, `.${icon}.new`);
    await fsp.writeFile(waiting, picture);
    await fsp.rename(waiting, path.join(dir, icon));
    await writeManifest(dir, { ...manifest, icon });
    // One the site's picture editor put over it would go on hiding this one.
    if (media.iconPath(app.id)) await media.removeIcon(app.id);
    await refreshManualApp(path.basename(dir));
  });
}

/** The path of an app's own picture, or null. */
export const iconPathOf = async (id) => (await esp32App(id))?.icon_path ?? null;
