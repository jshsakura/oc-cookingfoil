/**
 * Which core a console plays with, and moving a core to the retro trash.
 *
 * Swapping a user's core for the official one and back, and patching a ROM or putting its original
 * back, are opted out of tools (opt-out.js): a person decides those on the admin page.
 */
import { defineCapability } from "./define.js";
import { int, nullable, obj, str } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const CORE = { type: "string", description: "The core's id as retro_cores lists it, such as mgba or snes9x" };
const view = async () => (await import("../routes/admin/retro-cores-api.js")).retroCoresView();
const env = async () => {
  const [retroCatalog, { retroDir }] = await Promise.all([import("../retro/catalog.js"), import("../helpers/envs.js")]);
  return { retroCatalog, retroDir, catalog: await retroCatalog.current(retroDir) };
};
/** Runs a core call; a refusal the admin page would show keeps its status and English words. */
async function cores(run) {
  const [{ CoreError }, { PackError }] = await Promise.all([import("../retro/core-files.js"), import("../retro/pack-bundle.js")]);
  try {
    return await run();
  } catch (err) {
    if (err instanceof CoreError || (err instanceof PackError && err.status < 500)) throw fail(err.status ?? 400, `${err.message}; retro_cores shows the cores and what each console plays with`);
    throw err;
  }
}
async function coreRow(core) {
  const row = (await view()).cores.find((c) => c.core === String(core ?? ""));
  if (!row) throw fail(404, `no core ${core} in the pack; retro_cores lists them`);
  return row;
}

export const retroCoresAdminCapabilities = [
  defineCapability({
    id: "retro_core_system_set",
    area: "retro",
    title: "Pick the core a console plays with",
    description: "Sets which RetroArch core one console's games start with, from the cores in the pack; core null goes back to the server's default for that console.",
    input: {
      type: "object",
      properties: {
        system: { type: "string", description: "The console's id as retro_cores lists it, such as gba, snes or arcade" },
        core: { ...CORE, type: ["string", "null"], description: "A core id from retro_cores that is in the pack; null for the server's default" },
      },
      required: ["system", "core"],
    },
    output: obj({ system: str(), core: nullable(str("the core it plays with now")), tableCore: nullable(str("the server's default")) }),
    preview: async (_ctx, { system, core }) => {
      const { catalog } = await env();
      const s = catalog.systems[String(system)];
      if (!s) throw fail(404, `no console ${system}; retro_cores lists them`);
      if (core !== null) await coreRow(core);
      const tableCore = s.tableCore ?? s.core ?? null;
      return { system: String(system), from: s.core ?? null, to: core ?? tableCore, changes: (core ?? tableCore) === s.core ? "It plays with this core already; nothing changes." : "Every game of this console starts with the new core from the next launch." };
    },
    previewOutput: obj({ system: str(), from: nullable(str()), to: nullable(str()), changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-cores/system" },
    handler: async (_ctx, { system, core }) => {
      const { catalog, retroCatalog, retroDir } = await env();
      const s = catalog.systems[String(system)];
      if (!s) throw fail(404, `no console ${system}; retro_cores lists them`);
      if (core !== null) await coreRow(core);
      const tableCore = s.tableCore ?? s.core ?? null;
      (await import("../retro/system-cores.js")).set(String(system), core === tableCore ? null : core);
      await retroCatalog.rescan(retroDir);
      return { system: String(system), core: core ?? tableCore, tableCore };
    },
  }),
  defineCapability({
    id: "retro_core_remove",
    area: "retro",
    title: "Trash a core",
    description: "Moves one core out of the pack to the retro trash. A core that games use is refused unless force is true; those games then have no core until one is set.",
    input: { type: "object", properties: { core: CORE, force: { type: "boolean", description: "true to move it although games use it; they then do not start until a core is set" } }, required: ["core"] },
    output: obj({ core: str(), using: int("games that used it"), entry: str("the retro trash entry, for retro_trash_restore") }, { description: "also what the retro trash recorded: id and files" }),
    preview: async (_ctx, { core, force }) => {
      const row = await coreRow(core);
      const { catalog } = await env();
      const using = catalog.games.filter((g) => g.core === row.core).length;
      return { core: row.core, origin: row.origin ?? null, using, changes: using && force !== true ? `Refused as asked: ${using} games use it. Pass force true to move it anyway.` : `Moves the core to the retro trash${using ? `; ${using} games then have no core` : ""}.` };
    },
    previewOutput: obj({ core: str(), origin: nullable(str("official, modified or extra")), using: int("games that use it"), changes: str() }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/retro-cores/remove" },
    handler: async (_ctx, { core, force }) => {
      const { catalog, retroDir } = await env();
      return cores(async () => (await import("../retro/core-files.js")).removeCore(retroDir, core, catalog.games, { force: force === true }));
    },
  }),
];
