/**
 * Songs and .foil apps for the ESP32 consoles, put up from the web page itself by an admin account: the page's
 * ESP32 tabs and the admin dashboard open one window for it (views/assets/esp32-upload.js). What happens to a file is
 * admin/esp32-place.js, as from the admin's ESP32 pages; throwing one away stays there, behind the admin sign-in.
 *
 *   POST /api/esp32/chunks, PUT /api/esp32/chunks/:id   a song, an app or a picture in resumable pieces (routes/web-chunks.js)
 *   POST /api/esp32/upload     { id, picture?, name?, author?, shared? }   id and picture name finished chunk uploads. A song
 *                              becomes a small Opus file; the picture is its cover or the app's icon, cut square and made small.
 *                              201 { placed: [...], shared }
 *   GET  /api/esp32/:id        { id, kind, category?, name, author, version, description, shared }   category: "play", "learn" or "tool", of an app
 *   POST /api/esp32/:id        only what is given of those changes (kind and id never do)
 *   POST /api/esp32/:id/icon   X-Chunk-Id names the picture, X-Crop the area of it { x, y, w, h }
 *
 * Admin accounts only (adminOnly in index.js).
 */
import express from "express";
import fs from "fs";
import path from "path";
import debug from "../debug.js";
import { homebrewDir, uploadsEnabled } from "../helpers/envs.js";
import { CropError, parseCrop } from "../meta/art-crop.js";
import { UploadError } from "../meta/library-upload.js";
import { isMetaCode, metaError } from "../meta/meta-messages.js";
import * as chunks from "../meta/upload-chunks.js";
import { hasValidSession } from "../security/admin-session.js";
import { approverName } from "../security/link-identity.js";
import * as users from "../security/users.js";
import { apiWord } from "./admin/api-words.js";
import { aboutEsp32, changeEsp32, pictureEsp32, placeEsp32, squarePicture, takesEsp32 } from "./admin/esp32-place.js";
import { HomebrewUploadError } from "./admin/homebrew-upload.js";
import { withWork } from "./admin/upload-api.js";
import { chunkErrorBody, mountWebChunks } from "./web-chunks.js";

const PURPOSE = "esp32";
const MAX_PICTURE_BYTES = 16 * 1024 * 1024;

export default function esp32SiteRouter() {
  const router = express.Router();
  // A server with no accounts lets every visitor through as admin, so there this waits for the admin sign-in or the uploads switch.
  router.use((req, res, next) => {
    if (users.hasUsers() || uploadsEnabled || hasValidSession(req)) return next();
    res.status(503).json({ error: "uploading needs an admin account or uploads turned on" });
  });
  mountWebChunks(router, { purpose: PURPOSE, account: chunks.accountOf });

  const take = (req, id, opts) => chunks.takeFile(String(id ?? ""), { account: chunks.accountOf(req), dir: chunks.webChunksDir(PURPOSE), ...opts });
  const takePicture = async (req, id) => (await take(req, id, { limit: MAX_PICTURE_BYTES })).bytes;

  const handle = (fn) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof HomebrewUploadError) return void res.status(400).json({ error: apiWord(req, err.key, err.vars) });
      if (err instanceof UploadError && isMetaCode(err.code)) return void res.status(err.status).json(metaError(req, err));
      if (err instanceof chunks.ChunkError) return void res.status(err.status).json(chunkErrorBody(req, err));
      if (err instanceof CropError) return void res.status(400).json({ error: apiWord(req, "image.unreadable") });
      debug.error("esp32: %s", err.message);
      res.status(500).json({ error: apiWord(req, "failed") });
    }
  };
  const json = express.json({ limit: "64kb" });

  router.post("/upload", json, handle(async (req, res) => {
    if (!fs.existsSync(homebrewDir)) throw new HomebrewUploadError("upload.readOnly", "upload.readOnly");
    const { id, picture, name, author, shared } = req.body ?? {};
    const said = (v) => (typeof v === "string" ? v.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 80).trim() : "");
    const typed = { name: said(name), author: said(author) };
    const body = await withWork("homebrew", async (work) => {
      const abs = path.join(work, "in", "f0");
      const sent = await take(req, id, { dest: abs });
      const item = { abs, rel: path.posix.basename(sent.name) };
      if (!takesEsp32([item])) throw new HomebrewUploadError("esp32.badKind", "esp32.badKind", { name: item.rel });
      const song = !/\.foil$/i.test(item.rel);
      // Read before anything is placed: a picture that cannot be read leaves nothing half done.
      const raw = picture ? await takePicture(req, picture) : null;
      if (raw) typed.picture = await squarePicture(raw, { song });
      const done = await placeEsp32([item], work, { by: approverName(req), owner: shared === true ? null : approverName(req), typed });
      if (!song) {
        const [app] = done.placed;
        if (typed.name || typed.author) await changeEsp32(app.id, { ...(typed.name ? { name: typed.name } : {}), ...(typed.author ? { author: typed.author } : {}) }, work);
        if (raw) await pictureEsp32(app.id, raw, work);
      }
      return done;
    });
    res.status(201).json({ placed: body.placed, shared: body.shared });
  }));

  router.get("/:id", handle(async (req, res) => {
    const about = await aboutEsp32(req.params.id);
    if (!about) return void res.status(404).json({ error: apiWord(req, "homebrew.noApp") });
    res.json(about);
  }));

  router.post("/:id", json, handle(async (req, res) => {
    await withWork("homebrew", (work) => changeEsp32(req.params.id, req.body ?? {}, work, { owner: approverName(req) }));
    res.json(await aboutEsp32(req.params.id));
  }));

  router.post("/:id/icon", handle(async (req, res) => {
    const crop = parseCrop(req.get("X-Crop"));
    const raw = await takePicture(req, req.get("X-Chunk-Id"));
    await withWork("homebrew", (work) => pictureEsp32(req.params.id, raw, work, { crop }));
    res.json({ ok: true });
  }));

  return router;
}
