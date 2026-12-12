/**
 * Vita taiHEN plugins the server follows on GitHub, managed from the admin page.
 *
 *   GET  /admin/api/vita-plugins                 { sources: [status] }
 *   POST /admin/api/vita-plugins  { repo, sections, asset?, kernel?, required?, installPath?, name?, description? }
 *        follows a repository, or replaces the rules of one already followed; it is checked in the background
 *   POST /admin/api/vita-plugins/check  { repo? }  check now, ignoring the check interval (all when no repo)
 *   POST /admin/api/vita-plugins/remove { repo }   stop following it and remove the plugin it placed
 *
 * status = { repo, asset, sections, kernel, required, installPath, name, description, addedAt, tag, checked_at, error, file }
 * `sections` are the config.txt sections the plugin is added under (*main, *KERNEL, *NPXS10015, a title id).
 */
import { PluginSourceError } from "../../meta/vita-plugin-sources.js";
import * as follow from "../../meta/vita-plugins-follow.js";
import { refreshManual } from "../homebrew.js";
import debug from "../../debug.js";
import { apiWord } from "./api-words.js";

export function mountVitaPluginsApi(router, requireSession) {
  const write = (handler) => async (req, res) => {
    if (!requireSession(req, res)) return;
    res.set("Cache-Control", "no-store");
    try {
      await handler(req, res);
    } catch (err) {
      if (err instanceof PluginSourceError) return res.status(400).json({ error: err.message, code: err.code });
      debug.error("admin: vita plugin change failed: %s", err.message);
      res.status(500).json({ error: apiWord(req, "failed") });
    }
  };
  // A first download can take a while: the page polls the list, and the folder is read again when it lands.
  const checkLater = (repo) => follow.checkNow(repo).then(() => refreshManual()).catch((err) => debug.error("vita plugins: check of %s failed: %s", repo ?? "all", err.message));

  router.get("/api/vita-plugins", write(async (req, res) => res.json({ sources: await follow.statuses() })));

  router.post("/api/vita-plugins", write(async (req, res) => {
    const entry = follow.sources.set(req.body ?? {});
    checkLater(entry.repo);
    debug.log("admin: following Vita plugin %s", entry.repo);
    res.status(201).json(await follow.statusOf(entry));
  }));

  router.post("/api/vita-plugins/check", write(async (req, res) => {
    const repo = req.body?.repo ? String(req.body.repo) : null;
    if (repo && !follow.sources.find(repo)) return res.status(404).json({ error: apiWord(req, "homebrew.noRepo") });
    await checkLater(repo);
    res.json({ sources: await follow.statuses() });
  }));

  router.post("/api/vita-plugins/remove", write(async (req, res) => {
    const have = follow.sources.find(req.body?.repo);
    if (!have) return res.status(404).json({ error: apiWord(req, "homebrew.noRepo") });
    follow.sources.remove(have.repo);
    await follow.forget(have.repo);
    await refreshManual().catch((err) => debug.error("homebrew: manual rescan failed: %s", err.message));
    res.json({ ok: true });
  }));
}
