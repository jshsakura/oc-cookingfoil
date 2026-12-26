/**
 * Authenticated, opt-in file upload → temp/ → apply flow.
 *
 * Concept (NsxLibraryManager-inspired): the games library is treated as
 * an authoritative, sanitized landing zone. Random uploads don't drop
 * straight into it. Instead:
 *
 *   1. POST /api/uploads
 *        multipart, single `file` field. Stored under
 *        `$COOK_DATA_DIR/uploads/<random-id>__<sanitized-filename>`.
 *        Server returns the upload id + parsed metadata if the filename
 *        carries a recognizable titleId.
 *
 *      Or in resumable pieces (routes/web-chunks.js): POST /api/uploads/chunks,
 *        PUT /api/uploads/chunks/:id?offset=N, then POST /api/uploads/finish
 *        { ids: [id] } places the file as the multipart request does.
 *
 *   2. GET /api/uploads
 *        Lists pending uploads (id, original name, size, parsed metadata,
 *        receivedAt). The dashboard renders these as an "Apply" tray.
 *
 *   3. POST /api/uploads/:id/apply
 *        Validates extension + final filename (no traversal, no overwrite
 *        of an existing game by default), then RENAMES from uploads/
 *        into the games library. With ?force=1 the file already there goes
 *        to the games folder's trash first; it is never written over. chokidar picks up the new file and the
 *        library cache rebuilds incrementally.
 *
 *   4. DELETE /api/uploads/:id
 *        Drop a pending upload without applying.
 *
 * Guarantees:
 *   - One-way flow: nothing in `uploads/` modifies the games library
 *     without an explicit Apply request.
 *   - Disabled by default. Flip COOK_UPLOADS_ENABLED=true to opt in.
 *   - Admin accounts only (index.js mounts adminOnly), behind the
 *     IP-lockout perimeter. At most MAX_PENDING_UPLOADS wait at once.
 *   - Filename sanitization rejects path separators, control chars, and
 *     anything that would shadow a dotfile.
 */
import express from "express";
import multer from "multer";
import path from "path";
import crypto from "crypto";
import fs from "fs/promises";

import {
  romsDirPath,
  uploadsDir,
  uploadMaxBytes,
  uploadsEnabled,
} from "../helpers/envs.js";
import { parseFromFilename } from "../meta/filename-parser.js";
import { moveFile } from "../meta/library-upload.js";
import * as trashService from "../library/trash-service.js";
import debug from "../debug.js";
import * as chunks from "../meta/upload-chunks.js";
import { WebRefusal, chunkErrorBody, mountWebChunks } from "./web-chunks.js";

const GAME_EXT_RE = /\.(nsp|nsz|xci|xcz|nro)$/i;
// Reject control chars, path separators, and dotfile-style names.
const UNSAFE_NAME_RE = /[\x00-\x1f\x7f/\\]/;
// Pending uploads sit on the data disk until applied or dropped: at most this
// many, and together no more than one upload may be (COOK_UPLOAD_MAX_BYTES).
export const MAX_PENDING_UPLOADS = 16;

function safeBaseName(name) {
  if (typeof name !== "string") return null;
  const base = path.basename(name); // strip any client-supplied directories
  if (!base || base === "." || base === ".." || base.startsWith(".")) return null;
  if (UNSAFE_NAME_RE.test(base)) return null;
  if (!GAME_EXT_RE.test(base)) return null;
  return base;
}

function newUploadId() {
  return crypto.randomBytes(8).toString("hex");
}

function makeStorage() {
  return multer.diskStorage({
    destination: async (_req, _file, cb) => {
      try {
        await fs.mkdir(uploadsDir, { recursive: true });
        cb(null, uploadsDir);
      } catch (err) {
        cb(err);
      }
    },
    filename: (_req, file, cb) => {
      const sanitized = safeBaseName(file.originalname);
      if (!sanitized) {
        cb(new Error("invalid filename or unsupported extension"));
        return;
      }
      cb(null, `${newUploadId()}__${sanitized}`);
    },
  });
}

function parseStoredName(diskName) {
  // "<id>__<original>"
  const split = diskName.indexOf("__");
  if (split < 0) return null;
  const id = diskName.slice(0, split);
  const original = diskName.slice(split + 2);
  if (!/^[0-9a-f]{16}$/.test(id)) return null;
  if (!safeBaseName(original)) return null;
  return { id, original };
}

async function describeUpload(diskName) {
  const parsed = parseStoredName(diskName);
  if (!parsed) return null;
  const fullPath = path.join(uploadsDir, diskName);
  let stat;
  try { stat = await fs.stat(fullPath); } catch { return null; }
  if (!stat.isFile()) return null;
  const meta = parseFromFilename(parsed.original);
  return {
    id: parsed.id,
    name: parsed.original,
    size: stat.size,
    receivedAt: stat.mtime.toISOString(),
    titleId: meta.titleId ?? null,
    baseTitleId: meta.groupTitleId ?? null,
    kind: meta.contentType ?? null,
    diskName,
  };
}

async function listUploads() {
  let entries;
  try { entries = await fs.readdir(uploadsDir); } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const out = [];
  for (const name of entries) {
    const desc = await describeUpload(name);
    if (desc) out.push(desc);
  }
  // Newest first.
  out.sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1));
  return out;
}

async function findUploadById(id) {
  if (!/^[0-9a-f]{16}$/.test(id)) return null;
  let entries;
  try { entries = await fs.readdir(uploadsDir); } catch { return null; }
  const match = entries.find((n) => n.startsWith(`${id}__`));
  if (!match) return null;
  return describeUpload(match);
}

/** A refusal of the tray: `status` is the HTTP status the route answers with. */
export class UploadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The files waiting in the tray, newest first, as the list shows them (no name on disk). */
export const pendingUploads = async () => (await listUploads()).map(({ diskName: _disk, ...shown }) => shown);

/** What applying upload `id` would do, nothing moved: the upload and whether a file of its name is in the games folder. */
export async function checkApply(id) {
  const desc = await findUploadById(String(id ?? ""));
  if (!desc) throw new UploadError(404, "upload not found");
  let exists = true;
  try { await fs.lstat(path.join(romsDirPath, desc.name)); } catch { exists = false; }
  return { desc, exists };
}

/**
 * Moves upload `id` into the games folder. A file of its name already there refuses (409) unless
 * `force`; forced, that file goes to the games folder's trash first and is never written over.
 */
export async function applyUpload(id, { force = false, by } = {}) {
  const { desc, exists } = await checkApply(id);
  if (exists && !force) throw new UploadError(409, "target exists; pass ?force=1 to overwrite");
  const target = path.join(romsDirPath, desc.name);
  let replaced = null;
  try {
    // The file it replaces waits in the trash, so a forced apply loses nothing.
    if (exists) replaced = await trashService.trash("games", [{ rel: desc.name }], { kind: "game", action: "upload-overwrite", by, name: desc.name });
    // A rename on the same disk; across disks a copy renamed into place, so a
    // link at the target is replaced rather than followed.
    await moveFile(path.join(uploadsDir, desc.diskName), target);
  } catch (err) {
    if (replaced) await trashService.restore([replaced.id]).catch(() => {});
    throw err;
  }
  debug.log("uploads: applied %s → games/", desc.name);
  return { applied: true, name: desc.name, size: desc.size, ...(replaced ? { trash: replaced.id } : {}) };
}

/** Drops upload `id` without applying it: the file goes to the trash of the folder it is in. */
export async function dropUpload(id, by) {
  const desc = await findUploadById(String(id ?? ""));
  if (!desc) throw new UploadError(404, "upload not found");
  await trashService.discard([path.join(uploadsDir, desc.diskName)], { kind: "upload", action: "delete", by, name: desc.diskName });
  return { deleted: true };
}

export default function uploadsRouter() {
  const router = express.Router();

  // Settings are live; a server started with uploads disabled can enable them here.
  router.use((_req, res, next) => {
    if (uploadsEnabled) return next();
    res.status(503).json({ error: "uploads disabled; enable uploads in server settings or set COOK_UPLOADS_ENABLED=true" });
  });

  // A file in resumable pieces (routes/web-chunks.js), then POST /finish { ids: [id] } places it in the tray as the
  // multipart request does. The tray's own limits are held against the announced size when the upload starts.
  const chunkDir = chunks.webChunksDir("uploads");
  /** Room in the tray for `size` more bytes, with every other partial's announced size held (not `except`'s). */
  const roomFor = async (size, except) => {
    const pending = await listUploads();
    if (pending.length >= MAX_PENDING_UPLOADS) throw new WebRefusal(409, "full", `${MAX_PENDING_UPLOADS} uploads are pending; apply or delete some first`);
    const held = await chunks.declaredBytes(chunkDir, except);
    if (pending.reduce((sum, u) => sum + u.size, 0) + held + size > uploadMaxBytes) throw new WebRefusal(413, "full", "pending uploads would pass the upload size limit; apply or delete some first");
  };
  mountWebChunks(router, {
    purpose: "uploads",
    account: chunks.accountOf,
    check: async (_req, { id, name, size }) => {
      if (!safeBaseName(name)) throw new WebRefusal(400, "bad-name", "invalid filename or unsupported extension");
      if (size > uploadMaxBytes) throw new WebRefusal(413, "too-big", "file is over the upload size limit");
      await roomFor(size, id);
    },
  });
  router.post("/finish", express.json({ limit: "16kb" }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (ids.length !== 1 || !chunks.ID_RE.test(ids[0])) return res.status(400).json({ error: "finish one upload", code: "ids" });
    const account = chunks.accountOf(req);
    let diskName = null;
    try {
      const done = await chunks.completed(chunkDir, ids[0], account);
      const name = safeBaseName(done.name);
      if (!name) throw new WebRefusal(400, "bad-name", "invalid filename or unsupported extension");
      // Its own announced size is not held on top of itself: the other partials are, as at the start.
      await roomFor(done.size, ids[0]);
      const part = await chunks.claim(chunkDir, ids[0], account);
      diskName = `${newUploadId()}__${name}`;
      try {
        await moveFile(part.path, path.join(uploadsDir, diskName));
      } finally {
        await fs.rm(part.path, { force: true });
      }
    } catch (err) {
      if (err instanceof WebRefusal) return res.status(err.status).json({ error: err.message, code: err.code });
      if (err instanceof chunks.ChunkError) return res.status(err.status).json(chunkErrorBody(req, err));
      debug.error("uploads: finish failed: %s", err.message);
      return res.status(500).json({ error: "upload failed" });
    }
    const desc = await describeUpload(diskName);
    if (!desc) {
      await fs.rm(path.join(uploadsDir, diskName), { force: true });
      return res.status(500).json({ error: "post-write describe failed" });
    }
    debug.log("uploads: received %s (%d bytes) in pieces", desc.name, desc.size);
    res.status(201).json(desc);
  });

  const storage = makeStorage();
  const upload = () => multer({
    storage,
    limits: { fileSize: uploadMaxBytes, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (!safeBaseName(file.originalname)) {
        cb(new Error("invalid filename or unsupported extension"));
        return;
      }
      cb(null, true);
    },
  });

  router.get("/", async (_req, res) => {
    try {
      const list = await listUploads();
      res.json({ enabled: true, maxBytes: uploadMaxBytes, uploads: list });
    } catch (err) {
      debug.error("uploads list: %s", err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // multer surfaces validation failures (bad filename, unsupported extension,
  // file too large) via the callback rather than throwing. Wrap it so the
  // user sees a clean 400 / 413 with the underlying reason instead of a
  // generic 500 from express's default error handler.
  router.post("/", async (req, res, next) => {
    let pending;
    try { pending = await listUploads(); } catch (err) { return next(err); }
    if (pending.length >= MAX_PENDING_UPLOADS) {
      return res.status(409).json({ error: `${MAX_PENDING_UPLOADS} uploads are pending; apply or delete some first` });
    }
    const pendingBytes = pending.reduce((sum, u) => sum + u.size, 0);
    if (pendingBytes + (Number(req.headers["content-length"]) || 0) > uploadMaxBytes) {
      return res.status(413).json({ error: "pending uploads would pass the upload size limit; apply or delete some first" });
    }
    next();
  }, (req, res, next) => {
    upload().single("file")(req, res, (err) => {
      if (!err) return next();
      const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      res.status(status).json({ error: err.message || "upload failed" });
    });
  }, async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: "missing file field" });
      return;
    }
    const desc = await describeUpload(req.file.filename);
    if (!desc) {
      // Couldn't describe what we just wrote — clean up to avoid orphans.
      try { await fs.unlink(req.file.path); } catch {}
      res.status(500).json({ error: "post-write describe failed" });
      return;
    }
    debug.log("uploads: received %s (%d bytes)", desc.name, desc.size);
    res.status(201).json(desc);
  });

  router.post("/:id/apply", async (req, res) => {
    try {
      res.json(await applyUpload(req.params.id, { force: req.query.force === "1" || req.query.force === "true", by: trashService.actorOf(req) }));
    } catch (err) {
      if (!(err instanceof UploadError)) debug.error("uploads apply failed: %s", err.message);
      res.status(err instanceof UploadError || err instanceof trashService.TrashError ? err.status : 500).json({ error: err.message });
    }
  });

  router.delete("/:id", async (req, res) => {
    try {
      res.json(await dropUpload(req.params.id, trashService.actorOf(req)));
    } catch (err) {
      if (!(err instanceof UploadError)) debug.error("uploads delete failed: %s", err.message);
      res.status(err instanceof UploadError ? err.status : 500).json({ error: err.message });
    }
  });

  return router;
}
