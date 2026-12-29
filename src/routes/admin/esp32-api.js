/**
 * What the admin's ESP32 pages change about a song, an app or a firmware (esp32-place.js). They are listed by
 * GET /admin/api/homebrew/apps and uploaded through POST /admin/api/upload/homebrew; the trash, 켜기 and the rest
 * are every homebrew app's own.
 *
 *   POST /admin/api/homebrew/esp32/info   { id, name?, author?, version?, description?, shared? }  only what is given changes;
 *                                         a song's title and artist are written into its file too
 *   POST /admin/api/homebrew/esp32/icon?id=   an image body (at most 15 MB): a song's cover or an app's icon
 *   GET  /admin/api/homebrew/esp32/icon?id=   that picture, whoever the app is for
 *   GET  /admin/api/homebrew/esp32/file?id=   its file under a name a person can read, hidden ones too
 *   POST /admin/api/homebrew/esp32/convert    X-Chunk-Id names an uploaded song: answers it as an Opus file and keeps nothing.
 *                                             X-File-Name is its name, percent-encoded
 */
import path from "path";
import debug from "../../debug.js";
import { UploadError } from "../../meta/library-upload.js";
import { isMetaCode, metaError } from "../../meta/meta-messages.js";
import { ChunkError, accountOf, rawOrChunk, takeFile } from "../../meta/upload-chunks.js";
import { approverName } from "../../security/link-identity.js";
import { sameOrigin } from "../../security/same-origin.js";
import { apiWord } from "./api-words.js";
import { changeEsp32, convertSong, fileOf, iconPathOf, pictureEsp32 } from "./esp32-place.js";
import { HomebrewUploadError } from "./homebrew-upload.js";
import { withWork } from "./upload-api.js";

const imageBody = rawOrChunk({ type: "image/*", limit: 15 * 1024 * 1024 });

export function mountEsp32Api(router, requireSession) {
  const handle = (fn) => async (req, res) => {
    if (!requireSession(req, res)) return;
    res.set("Cache-Control", "no-store");
    if (req.method !== "GET" && !sameOrigin(req)) return void res.status(403).json({ error: "origin mismatch" });
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof HomebrewUploadError) return void res.status(400).json({ error: apiWord(req, err.key, err.vars) });
      if (err instanceof UploadError && isMetaCode(err.code)) return void res.status(err.status).json(metaError(req, err));
      if (err instanceof ChunkError) return void res.status(err.status).json({ error: apiWord(req, err.key, err.vars) });
      debug.error("admin: esp32: %s", err.message);
      if (res.headersSent) return void res.destroy();
      res.status(500).json({ error: apiWord(req, "failed") });
    }
  };

  router.post("/api/homebrew/esp32/info", handle(async (req, res) => {
    const { id, ...fields } = req.body ?? {};
    await withWork("homebrew", (work) => changeEsp32(id, fields, work, { owner: approverName(req) }));
    res.json({ ok: true });
  }));

  router.post("/api/homebrew/esp32/icon", handle(async (req, res) => {
    const bad = await new Promise((resolve) => imageBody(req, res, resolve));
    if (bad) return void res.status(bad.type === "entity.too.large" ? 413 : 400).json({ error: apiWord(req, bad.type === "entity.too.large" ? "image.tooLarge" : "image.unreadable") });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return void res.status(415).json({ error: apiWord(req, "image.missing") });
    await withWork("homebrew", (work) => pictureEsp32(req.query.id, req.body, work));
    res.json({ ok: true });
  }));

  router.get("/api/homebrew/esp32/file", handle(async (req, res) => {
    const file = await fileOf(req.query.id);
    if (!file) return void res.status(404).json({ error: apiWord(req, "homebrew.noApp") });
    res.attachment(file.name);
    res.sendFile(file.path, { dotfiles: "allow", cacheControl: false });
  }));

  router.post("/api/homebrew/esp32/convert", handle(async (req, res) => {
    await withWork("homebrew", async (work) => {
      const sent = path.join(work, "in", "song");
      const { name } = await takeFile(req.get("X-Chunk-Id") ?? "", { account: accountOf(req), dest: sent });
      const song = await convertSong(sent, name, work);
      res.attachment(song.name);
      res.set("X-File-Name", encodeURIComponent(song.name));
      // The work folder goes when this ends, so the file has to be out first; a person who left is no error.
      await new Promise((resolve, reject) => res.sendFile(song.path, { dotfiles: "allow", cacheControl: false }, (err) => (err && !req.destroyed && !res.destroyed ? reject(err) : resolve())));
    });
  }));

  router.get("/api/homebrew/esp32/icon", handle(async (req, res) => {
    const file = await iconPathOf(req.query.id);
    if (!file) return void res.status(404).json({ error: apiWord(req, "homebrew.noApp") });
    // Asked again each time and answered by its ETag; dotfiles: the library may sit under one.
    res.set("Cache-Control", "private, no-cache");
    res.sendFile(file, { dotfiles: "allow", cacheControl: false });
  }));
}
