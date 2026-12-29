/**
 * Every homebrew app in one list for the admin page, each with its own patches
 * and saves, and the changes that list allows.
 *
 *   GET  /admin/api/homebrew/apps          { apps: [{ id, app, name, version, author, size, kind, cores, verified, source, repo_url, replaceable,
 *                                            patches: [{ id, name, size, files, verified, ko, description, version, author, game_version }],
 *                                            saves: [{ id, name, size, files, verified }] }],
 *                                            held: [{ folder, reason }] }  hand-placed apps kept off the list, and why
 *   POST /admin/api/homebrew/extra/remove  { type: "patch" | "save", id }  moves a homebrew app's patch or save folder to the trash
 *                                          (the 검수됨 mark and the votes go; a patch's information goes with it into the trash)
 *
 * A homebrew app's patch has its information edited with the game patches' dialog
 * (POST /admin/api/content/patch/meta).
 *   POST /admin/api/homebrew/manual/remove { id }  moves a hand-placed app's folder to the trash and forgets what was added to it
 *                                          by hand (its patches and saves stay)
 *
 * An app's pictures, laid out as a game's (meta/homebrew-media.js); apps carry banner_url, screenshots
 * and media: { banner, shots } (where each came from):
 *   GET  /admin/api/homebrew/banner/candidates?id=&q=   { q, items: [{ game, url, thumb }] } from SteamGridDB
 *   POST /admin/api/homebrew/banner        { id, url, game? }  saves one SteamGridDB picture
 *   POST /admin/api/homebrew/banner/upload?id=   an image body (image/*, at most 15 MB)
 *   POST /admin/api/homebrew/banner/remove { id }  removes it; ports are not filled in again
 *   POST /admin/api/homebrew/shots/upload?id=    one image body, added after the screenshots it has (8 at most)
 *   POST /admin/api/homebrew/shots/remove  { id, n? }  one screenshot (n from 1), or all of them without n
 */
import { rawOrChunk } from "../../meta/upload-chunks.js";
import path from "path";
import * as userPatches from "../../meta/user-patches.js";
import * as patchInfo from "../../meta/patch-info.js";
import { patchesDir, savesDir, homebrewDir } from "../../helpers/envs.js";
import { savesCatalog, savesEnabled } from "../saves.js";
import { defaultService, manualApps, platformOfApp, refreshManual } from "../homebrew.js";
import { forgetZipCopies, heldManual, installPathFor } from "../../meta/homebrew.js";
import * as media from "../../meta/homebrew-media.js";
import * as integrations from "../../security/integrations.js";
import { forgetExtras } from "../../meta/homebrew-forget.js";
import * as itemVerified from "../../meta/item-verified.js";
import debug from "../../debug.js";
import * as trashService from "../../library/trash-service.js";
import { forgetMarks, marksOf } from "../../library/trash-marks.js";
import { apiWord } from "./api-words.js";
import { metaErrorText } from "../../meta/meta-messages.js";
import { requestLang } from "../../meta/langs.js";
import { sameOrigin } from "../../security/same-origin.js";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

const brief = ({ id, name, size, files, verified }) => ({ id, name, size, files, verified: verified === true });
// A patch also carries what the edit dialog shows.
const patchBrief = (p) => ({ ...brief(p), homebrew: p.homebrew, ko: p.ko ?? null, description: p.description ?? null, version: p.version ?? null,
  author: p.author ?? null, game_version: p.game_version ?? null });

/** `rel` under `root`, or null when it would leave it. Pure. */
export function inside(root, ...rel) {
  const base = path.resolve(root);
  const target = path.resolve(base, ...rel);
  return target.startsWith(base + path.sep) ? target : null;
}

/** Groups homebrew patches and saves by their app. Pure. */
export function extrasByApp(patches, saves) {
  const out = new Map();
  const add = (app, type, item) => {
    if (!out.has(app)) out.set(app, { patches: [], saves: [] });
    out.get(app)[type].push(type === "patches" ? patchBrief(item) : brief(item));
  };
  for (const p of patches) if (p.homebrew) add(p.homebrew, "patches", p);
  for (const s of saves) if (s.homebrew) add(s.homebrew, "saves", s);
  return out;
}

/** A removal that names nothing here: `status`, and `word`, the admin page's phrase for it (api-words.js). */
export class RemoveError extends Error {
  constructor(status, word) {
    super(word);
    this.status = status;
    this.word = word;
  }
}

const relOf = (rootDir, dir) => path.relative(rootDir, dir).split(path.sep).join("/");

/** Where a homebrew app's patch or save folder is ({ where, dir, root }), or null: only homebrew/<app>/<name> counts. */
export async function locateExtra(type, id) {
  const where = type === "patch" ? userPatches.locate(id) : savesEnabled() ? await savesCatalog().locate(id) : null;
  const root = type === "patch" ? patchesDir : savesDir;
  const dir = where && where.dir.startsWith("homebrew/") ? inside(root, where.dir, where.folder) : null;
  return dir ? { where, dir, root } : null;
}

/**
 * Moves a homebrew app's patch or save folder to the trash, its marks and a patch's information
 * with it. Returns the trash entry's id. Throws RemoveError or trashService.TrashError.
 */
export async function removeExtra(type, id, by) {
  if (type !== "patch" && type !== "save") throw new RemoveError(400, "content.badKind");
  const found = await locateExtra(type, id);
  if (!found) throw new RemoveError(404, "content.noItem");
  const { where, dir, root } = found;
  const marks = marksOf(type, id);
  const out = await trashService.trash(type === "patch" ? "patches" : "saves", [{ rel: relOf(root, dir) }], {
    kind: type, action: `homebrew-${type}-remove`, by, name: where.folder,
    extra: { ...(type === "patch" && where.key && patchInfo.has(where.key) ? { patchInfo: { key: where.key, info: patchInfo.get(where.key) } } : {}), ...(marks ? { marks } : {}) },
  });
  if (type === "patch") {
    patchInfo.remove(where.key);
    await userPatches.scan();
  }
  else savesCatalog().invalidate();
  forgetMarks(type, id);
  debug.log("admin: homebrew %s %s/%s moved to the trash", type, where.dir, where.folder);
  return out.id;
}

/** A hand-placed app and its own folder directly under the homebrew folder ({ app, dir }), or null. */
export async function locateManual(id) {
  const app = (await manualApps()).find((m) => m.id === id);
  const dir = app ? (app.folder ?? path.dirname(app.path)) : null;
  return dir && path.dirname(dir) === path.resolve(homebrewDir) ? { app, dir } : null;
}

/**
 * Moves a hand-placed app's folder to the trash; what was added to it by hand goes into the trash
 * entry and is forgotten here. Returns the trash entry's id. Throws RemoveError or trashService.TrashError.
 */
export async function removeManual(id, by) {
  const found = await locateManual(id);
  if (!found) throw new RemoveError(404, "fileReplace.unknown");
  const { app, dir } = found;
  const out = await trashService.trash("homebrew", [{ rel: relOf(homebrewDir, dir) }], { kind: "homebrew", action: "homebrew-remove", by, name: app.name ?? path.basename(dir) });
  await forgetZipCopies(id);
  // Pictures, description, choices and marks go into the trash entry first; only then are they forgotten here.
  try {
    await trashService.keepHomebrewExtras(out, id);
    await forgetExtras(id);
  } catch (err) {
    debug.error("admin: homebrew %s: extras not kept with the trash entry, so left as they are: %s", id, err.message);
  }
  await refreshManual();
  debug.log("admin: hand-placed homebrew %s moved to the trash", path.basename(dir));
  return out.id;
}

/** Every app with its patches and saves, and the hand-placed folders kept off the list with the reason in `lang`. */
export async function appsView(lang) {
  const [apps, patches, saves] = await Promise.all([
    defaultService.list("ko"),
    userPatches.list(),
    savesEnabled() ? savesCatalog().list() : [],
  ]);
  const mark = (kind) => (x) => ({ ...x, verified: itemVerified.verifiedAt(kind, x.id) !== null });
  const extras = extrasByApp(patches.map(mark("patch")), saves.map(mark("save")));
  // A hand-placed .nro or .nsp takes a new build in place; a kept release zip does not.
  const manual = await manualApps();
  const replaceable = new Set(manual.filter((m) => !m.archive).map((m) => m.id));
  const pictured = new Set(manual.filter((m) => m.icon_path).map((m) => m.id));
  return {
    apps: apps.map(({ id, name, version, display_version, author, size, kind, chip, board, files, forwarder_cores, verified, enabled, source, repo_url, install_path, file_name, install_type, title_id, description, accounts, sections, kernel, required }) => {
      // The switch/<app>/ folder name, as the public listing gives it; an installable title (.nsp) has none.
      const title = install_type === "title";
      const platform = platformOfApp({ install_type });
      // A Vita's app and plugin have no switch/<app>/ folder, and only a plugin has its sections.
      if (platform === "vita") {
        const plugin = install_type === "plugin";
        return {
          id, platform, name, version, display_version: display_version ?? null, size, source, title_id: title_id ?? null, file_name,
          plugin, ...(plugin ? { sections, kernel: kernel === true, required: required === true, install_path } : {}),
        };
      }
      if (platform === "esp32") {
        return {
          id, platform, name, version: version ?? null, size, source, kind, chip: chip ?? null, board: board ?? null, file_name,
          files: (files ?? []).map((f) => ({ path: f.path, role: f.role, size: f.size, sha256: f.sha256 })),
          enabled: enabled !== false, verified: verified === true,
          author: author ?? null, description: description ?? null, shared: !accounts,
          ...media.urls(id),
          icon_url: media.urls(id).icon_url ?? (pictured.has(id) ? `/admin/api/homebrew/esp32/icon?id=${id}` : null),
        };
      }
      const app = title ? null : (install_path ?? installPathFor(file_name)).split("/")[1];
      return {
        platform,
        id, app, name, version, author, size, kind, cores: forwarder_cores ?? 3, verified: verified === true, enabled: enabled !== false, source, repo_url,
        install_type: title ? "title" : "file", title_id: title ? title_id : null, replaceable: replaceable.has(id),
        ...media.urls(id), media: { banner: media.record(id).banner?.source ?? null, shots: media.record(id).shots?.source ?? null },
        patches: (app && extras.get(app)?.patches) || [],
        saves: (app && extras.get(app)?.saves) || [],
      };
    }),
    // Each held app's reason in the request's language; its code stays for the page to branch on.
    held: heldManual().map(({ folder, reason, code, vars }) => ({ folder, reason: metaErrorText(lang, { message: reason, code, vars }), ...(code ? { code } : {}) })),
  };
}


export function mountHomebrewAppsApi(router, requireSession) {
  const handle = (fn) => async (req, res) => {
    if (!requireSession(req, res)) return;
    res.set("Cache-Control", "no-store");
    try {
      await fn(req, res);
    } catch (err) {
      debug.error("admin: homebrew apps: %s", err.message);
      res.status(500).json({ error: apiWord(req, "failed") });
    }
  };

  router.get("/api/homebrew/apps", handle(async (req, res) => res.json(await appsView(requestLang(req)))));

  // The app must be on the list: a picture is never written for an id that names nothing.
  const appOf = async (id) => (await defaultService.list("ko")).find((e) => e.id === String(id ?? "")) ?? null;
  const imageError = (res, err) => {
    if (err instanceof media.MediaImageError) return res.status(400).json({ error: err.message });
    throw err;
  };

  router.get("/api/homebrew/banner/candidates", handle(async (req, res) => {
    const { apiKey } = integrations.get("steamgriddb");
    if (!apiKey) return res.status(409).json({ error: apiWord(req, "homebrew.noSgdbKey") });
    const app = await appOf(req.query.id);
    if (!app) return res.status(404).json({ error: apiWord(req, "homebrew.noApp") });
    const q = String(req.query.q ?? "").trim().slice(0, 100) || media.searchNames(app)[0] || app.name;
    res.json({ q, items: await media.bannerCandidates(q, apiKey) });
  }));

  router.post("/api/homebrew/banner", handle(async (req, res) => {
    const app = await appOf(req.body?.id);
    if (!app) return res.status(404).json({ error: apiWord(req, "homebrew.noApp") });
    const g = req.body?.game;
    const game = g && Number.isSafeInteger(Number(g.id)) ? { id: Number(g.id), name: String(g.name ?? "").slice(0, 200) } : null;
    try {
      await media.saveBannerFromSgdb(app.id, String(req.body?.url ?? ""), game);
    } catch (err) {
      if (/SteamGridDB 이미지 주소가 아닙니다/.test(err.message)) return res.status(400).json({ error: err.message });
      return imageError(res, err);
    }
    debug.log("admin: homebrew %s banner from SteamGridDB", app.id);
    res.json({ ok: true });
  }));

  const imageBody = rawOrChunk({ type: "image/*", limit: MAX_IMAGE_BYTES });
  /** The app and the image body of an upload, or null once an answer has gone out. The session is checked first. */
  const readUpload = async (req, res) => {
    if (!sameOrigin(req)) return void res.status(403).json({ error: "origin mismatch" });
    const app = await appOf(req.query.id);
    if (!app) return void res.status(404).json({ error: apiWord(req, "homebrew.noApp") });
    const bad = await new Promise((resolve) => imageBody(req, res, resolve));
    if (bad) return void res.status(bad.type === "entity.too.large" ? 413 : 400).json({ error: bad.type === "entity.too.large" ? apiWord(req, "image.tooLarge") : apiWord(req, "image.unreadable") });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return void res.status(415).json({ error: apiWord(req, "image.missing") });
    return { app, raw: req.body };
  };

  router.post("/api/homebrew/banner/upload", handle(async (req, res) => {
    const up = await readUpload(req, res);
    if (!up) return;
    try {
      const bytes = await media.saveBanner(up.app.id, up.raw, { source: "upload" });
      debug.log("admin: homebrew %s banner uploaded (%d → %d bytes)", up.app.id, up.raw.length, bytes);
      res.json({ ok: true, bytes });
    } catch (err) {
      imageError(res, err);
    }
  }));

  router.post("/api/homebrew/shots/upload", handle(async (req, res) => {
    const up = await readUpload(req, res);
    if (!up) return;
    try {
      res.json({ ok: true, count: await media.addShots(up.app.id, [up.raw]) });
    } catch (err) {
      imageError(res, err);
    }
  }));

  router.post("/api/homebrew/shots/remove", handle(async (req, res) => {
    const app = await appOf(req.body?.id);
    if (!app) return res.status(404).json({ error: apiWord(req, "homebrew.noApp") });
    const n = req.body?.n == null ? null : Number(req.body.n);
    if (n !== null && !Number.isInteger(n)) return res.status(400).json({ error: apiWord(req, "homebrew.noShot") });
    try {
      res.json({ ok: true, count: await media.removeShots(app.id, n) });
    } catch (err) {
      imageError(res, err);
    }
  }));

  router.post("/api/homebrew/banner/remove", handle(async (req, res) => {
    const app = await appOf(req.body?.id);
    if (!app) return res.status(404).json({ error: apiWord(req, "homebrew.noApp") });
    await media.removeBanner(app.id);
    res.json({ ok: true });
  }));

  const refused = (req, res, err) => {
    if (err instanceof trashService.TrashError) return res.status(err.status).json({ error: err.message });
    if (err instanceof RemoveError) return res.status(err.status).json({ error: apiWord(req, err.word) });
    throw err;
  };

  router.post("/api/homebrew/extra/remove", handle(async (req, res) => {
    try {
      res.json({ ok: true, trash: await removeExtra(req.body?.type, String(req.body?.id ?? ""), trashService.actorOf(req)) });
    } catch (err) {
      refused(req, res, err);
    }
  }));

  router.post("/api/homebrew/manual/remove", handle(async (req, res) => {
    try {
      res.json({ ok: true, trash: await removeManual(String(req.body?.id ?? ""), trashService.actorOf(req)) });
    } catch (err) {
      refused(req, res, err);
    }
  }));
}
