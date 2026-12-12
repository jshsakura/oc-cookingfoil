/**
 * The followed Vita plugins as the server runs them: the admin's list, the syncer that places each newest release in the
 * homebrew folder, and the periodic check. The placed folders are read like hand-placed ones (routes/homebrew.js).
 */
import path from "path";
import { dataDir, homebrewCheckHours, homebrewDir } from "../helpers/envs.js";
import * as integrations from "../security/integrations.js";
import debug from "../debug.js";
import { createVitaPluginSources, createVitaPluginSync } from "./vita-plugin-sources.js";

const POLL_MS = 15 * 60 * 1000;
const store = createVitaPluginSources(path.join(dataDir, "homebrew", "vita-plugins.json"));
let syncer = null;
const sync = () => (syncer ??= createVitaPluginSync({
  root: homebrewDir,
  stateDir: path.join(dataDir, "homebrew", "vita-plugins"),
  token: () => integrations.get("github").token,
  checkIntervalMs: homebrewCheckHours * 60 * 60 * 1000,
}));

export const sources = store;

/** One source with what its last check found. */
export async function statusOf(source) {
  const { tag = null, checked_at = null, error = null, file = null } = await sync().stateOf(source.repo);
  return { ...source, tag, checked_at, error: error?.message ?? null, file };
}

export const statuses = () => Promise.all(store.list().map(statusOf));

/** Checks one source (all when none), keeping a failure as its error so one bad repository stops no other. */
export async function checkNow(repo = null, force = true) {
  for (const s of repo ? [store.find(repo)].filter(Boolean) : store.list()) {
    await sync().check(s, { force }).catch(() => {});
  }
}

export const forget = (repo) => sync().forget(repo);

let timer = null;
/** Checks the followed plugins now and every 15 minutes; each repository asks GitHub at most once per COOK_HOMEBREW_CHECK_HOURS. */
export function start() {
  if (timer) return;
  const run = () => checkNow(null, false).catch((err) => debug.error("vita plugins: check failed: %s", err.message));
  run();
  timer = setInterval(run, POLL_MS);
  timer.unref();
}
