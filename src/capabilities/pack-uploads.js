/**
 * Two jobs that end with files landing in a served folder: filling the RetroArch pack in one go
 * (routes/admin/retro-pack-api.js), and the upload tray, where a game file someone uploaded waits
 * until it is applied to the games folder or dropped (routes/uploads.js). Sending the file itself
 * takes a file body, which a tool call does not carry.
 *
 * The tray's routes sit outside the paths a token may call at all (/api/uploads is the signed-in
 * admin's), so MCP serves the three tray actions alone, each write behind its preview.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, obj, str } from "./shape.js";

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const pack = () => import("../routes/admin/retro-pack-api.js");
const tray = async () => {
  const [api, envs] = await Promise.all([import("../routes/uploads.js"), import("../helpers/envs.js")]);
  if (!envs.uploadsEnabled) throw fail(409, "uploads are switched off; settings_set turns uploadsEnabled on");
  return api;
};
/** Runs a tray call; a refusal of the tray or of the trash keeps its status. */
async function trayCall(run) {
  const [{ UploadError }, { TrashError }] = await Promise.all([import("../routes/uploads.js"), import("../library/trash-service.js")]);
  try {
    return await run();
  } catch (err) {
    if (err instanceof UploadError || err instanceof TrashError) throw fail(err.status ?? 400, `${err.message}; uploads_list shows what waits`);
    throw err;
  }
}
const byState = (items) => items.reduce((n, i) => ({ ...n, [i.state]: (n[i.state] ?? 0) + 1 }), {});
const JOB = { type: ["object", "null"], description: "the last fill: startedAt, step (download, unpack, check, place, art), and once over finishedAt with result and art counts, or error" };
const UPLOAD = obj({ id: str("16 hex digits"), name: str("the file name it would get in the games folder"), size: int("bytes"), receivedAt: str("ISO time"), titleId: nullable(str()), baseTitleId: nullable(str()), kind: nullable(str("base, update or dlc, read from the name")) });
const ID = { type: "string", pattern: "^[0-9a-f]{16}$", description: "The upload's id from uploads_list, 16 lower-case hex digits" };
const WHY = { fillStuck: "an earlier fill left files it could not put back; read retro_pack's recovery note, then retro_pack_recovery_dismiss", fillRunning: "a fill is running; retro_pack shows its step", busyFill: "the core upkeep holds the pack; try again when jobs_list shows it done" };

export const packUploadCapabilities = [
  defineCapability({
    id: "retro_pack",
    area: "retro",
    title: "Show what filling the RetroArch pack would do",
    description: "What retro_pack_fill would download and place, nothing downloaded: the pinned version, bytes still to fetch, files by state, and the last fill's job and recovery note.",
    input: { type: "object", properties: { state: { type: "string", enum: ["install", "replace", "current", "operator", "modified"], description: "Only the files in this state; leave out for those a fill would place (install and replace)" } } },
    output: obj({
      version: str("the RetroArch version the server pins"),
      bundle: { type: "object", description: "the download: size, cached and remaining bytes" },
      states: { type: "object", description: "how many files are in each state" },
      items: arr({ type: "object", description: "one file: kind, rel, name, size and state" }),
      itemsLeft: int("files of that filter not shown"),
      kept: arr({ type: "object", description: "a file kept as the operator's own and not replaced: rel and state" }),
      keptLeft: int("kept files not shown"),
      needsBundle: bool("whether a fill has anything to download and place"),
      missing: { type: ["array", "object", "integer", "null"], description: "folder files the pack lacks, which also make a fill needed" },
      busy: bool("a fill runs now"),
      job: JOB,
      recovery: { type: ["object", "null"], description: "a note an interrupted fill left: the files it could not put back, in stuck" },
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/retro-pack" },
    handler: async (_ctx, { state } = {}) => {
      const v = await (await pack()).packView("en");
      const items = (v.items ?? []).filter((i) => (state ? i.state === state : i.state === "install" || i.state === "replace"));
      return {
        version: v.version, bundle: v.bundle, states: byState(v.items ?? []),
        items: items.slice(0, 40).map(({ kind, rel, name, size, state: st }) => ({ kind, rel, name, size, state: st })), itemsLeft: Math.max(0, items.length - 40),
        kept: (v.kept ?? []).slice(0, 40), keptLeft: Math.max(0, (v.kept ?? []).length - 40), needsBundle: v.needsBundle === true, missing: v.missing ?? null,
        busy: v.busy === true, job: v.job ?? null, recovery: v.recovery ? { stuck: v.recovery.stuck ?? [] } : null,
      };
    },
  }),
  defineCapability({
    id: "retro_pack_fill",
    area: "retro",
    title: "Fill the RetroArch pack",
    description: "Downloads the pinned RetroArch bundle and places its body, the cores for consoles that have ROMs and their files, then fetches missing covers and bezels, as one job.",
    input: { type: "object", properties: {} },
    output: obj({ started: bool(), job: JOB }),
    preview: async () => {
      const api = await pack();
      const v = await api.packView("en");
      const block = api.fillBlock("en");
      return {
        version: v.version, remaining: v.bundle?.remaining ?? null, states: byState(v.items ?? []), blocked: block?.code ?? null,
        changes: block ? `It cannot start now: ${WHY[block.code] ?? block.code}.` : v.needsBundle !== true ? "The pack is whole already: nothing is downloaded or placed; only missing covers and bezels are fetched." : "Downloads the bundle and places the files that are missing or the server's own to replace; files kept as the operator's stay. Then covers and bezels. Follow it with jobs_list or retro_pack.",
      };
    },
    previewOutput: obj({ version: str(), remaining: nullable(int("bytes still to download")), states: { type: "object", description: "how many files are in each state now" }, blocked: nullable(str("why it cannot start: fillStuck, fillRunning or busyFill")), changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-pack/fill" },
    handler: async () => {
      const { coreErrorText } = await import("../retro/core-messages.js");
      let out;
      try {
        out = await (await pack()).startFill("en");
      } catch (err) {
        throw fail(409, `the fill did not start: ${coreErrorText("en", err)}`);
      }
      if (out.block) throw fail(409, `the fill did not start: ${WHY[out.block.code] ?? out.block.code}`);
      const { startedAt, step } = out.job;
      return { started: true, job: { startedAt, step } };
    },
  }),
  defineCapability({
    id: "retro_pack_recovery_dismiss",
    area: "retro",
    title: "Clear a pack fill's recovery note",
    description: "Deletes the note an interrupted fill left, which blocks the next fill. Do it only after the files the note lists were looked at: no file is touched.",
    input: { type: "object", properties: {} },
    output: obj({ ok: bool() }),
    preview: async () => {
      const { recovery } = await (await pack()).packView("en");
      if (!recovery) return { stuck: [], changes: "No recovery note is left; nothing changes and retro_pack_fill can start." };
      return { stuck: (recovery.stuck ?? []).slice(0, 40), changes: "Deletes the note; these files stay as they are and a fill may start again." };
    },
    previewOutput: obj({ stuck: arr({ type: ["string", "object"], description: "a file the fill could not put back" }), changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-pack/recovery/dismiss" },
    handler: async () => {
      (await pack()).dismissRecovery();
      return { ok: true };
    },
  }),
  defineCapability({
    id: "uploads_list",
    area: "library",
    title: "List the upload tray",
    description: "The game files someone uploaded that wait in the tray, newest first: nothing reaches the games folder until uploads_apply moves it there.",
    input: { type: "object", properties: {} },
    output: obj({ enabled: bool("uploads are switched on; settings_set turns uploadsEnabled on"), uploads: arr(UPLOAD), maxBytes: int("the size limit of the tray") }),
    safety: "read",
    mcp: true,
    http: { method: "GET", path: "/api/uploads/" },
    handler: async () => {
      const [api, envs] = await Promise.all([import("../routes/uploads.js"), import("../helpers/envs.js")]);
      return { enabled: envs.uploadsEnabled === true, uploads: envs.uploadsEnabled ? await api.pendingUploads() : [], maxBytes: envs.uploadMaxBytes };
    },
  }),
  defineCapability({
    id: "uploads_apply",
    area: "library",
    title: "Move an upload into the games folder",
    description: "Moves one waiting upload into the games folder under its own name. A game file of that name already there refuses, unless replace is true: it then goes to the trash.",
    input: { type: "object", properties: { id: ID, replace: { type: "boolean", description: "true to take the place of a file of the same name, which goes to the games trash first" } }, required: ["id"] },
    output: obj({ applied: bool(), name: str(), size: int("bytes"), trash: str("the trash entry of the file it replaced") }, { optional: ["trash"] }),
    preview: async (_ctx, { id, replace }) => trayCall(async () => {
      const { desc, exists } = await (await tray()).checkApply(id);
      const { diskName: _disk, ...upload } = desc;
      return {
        upload, exists,
        changes: !exists ? "Moves the file into the games folder; the library picks it up." : replace === true ? "A file of this name is in the games folder: it goes to the trash and this one takes its place." : "Refused as asked: a file of this name is in the games folder. Pass replace true to send that one to the trash.",
      };
    }),
    previewOutput: obj({ upload: UPLOAD, exists: bool("a file of this name is in the games folder"), changes: str() }),
    safety: "write",
    mcp: true,
    http: { method: "POST", path: "/api/uploads/:id/apply" },
    handler: async (ctx, { id, replace }) => trayCall(async () => (await tray()).applyUpload(id, { force: replace === true, by: ctx?.by ?? { type: "token", name: "mcp" } })),
  }),
  defineCapability({
    id: "uploads_remove",
    area: "library",
    title: "Drop a waiting upload",
    description: "Drops one waiting upload without applying it: the file leaves the tray for the trash, where trash_restore brings it back.",
    input: { type: "object", properties: { id: ID }, required: ["id"] },
    output: obj({ deleted: bool() }),
    preview: async (_ctx, { id }) => trayCall(async () => {
      const { diskName: _disk, ...upload } = (await (await tray()).checkApply(id)).desc;
      return { upload, changes: "Moves this upload out of the tray to the trash; the games folder is not touched." };
    }),
    previewOutput: obj({ upload: UPLOAD, changes: str() }),
    safety: "write",
    mcp: true,
    http: { method: "DELETE", path: "/api/uploads/:id" },
    handler: async (ctx, { id }) => trayCall(async () => (await tray()).dropUpload(id, ctx?.by ?? { type: "token", name: "mcp" })),
  }),
];
