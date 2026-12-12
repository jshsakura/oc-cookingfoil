/**
 * The Vita taiHEN plugins the server follows on GitHub (routes/admin/vita-plugins-api.js) as tools: which repositories, under
 * which config.txt sections each is added, and what its last check found. They are the admin page's alone (token: false):
 * a plugin is code a console runs with full rights, so no agent token adds or removes one.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, obj, str } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });

const SOURCE = obj({
  repo: str("owner/name on GitHub"),
  asset: nullable(str("the release file pattern, null lets the server choose")),
  sections: arr(str(), "the config.txt sections the plugin is added under, as *main or *KERNEL"),
  kernel: bool("a kernel plugin (.skprx), added under *KERNEL only"),
  required: bool("a console installs it with the others and does not ask"),
  installPath: nullable(str("where the console writes it, null for ur0:tai/<file>")),
  name: nullable(str()),
  description: nullable(str()),
  addedAt: nullable(int("epoch milliseconds")),
  tag: nullable(str("the release in place")),
  checked_at: nullable(int("epoch milliseconds of the last check")),
  error: nullable(str("why the last check failed")),
  file: nullable(str("the plugin file in place")),
});

const RULES = {
  repo: { type: "string", description: "The GitHub repository to follow, as owner/name or its github.com address" },
  sections: { type: "array", items: { type: "string" }, description: "The config.txt sections to add the plugin under, such as *main or *NPXS10015; a kernel plugin takes *KERNEL only" },
  asset: { type: "string", description: "Which release file to use, a pattern such as *.suprx or plug-*.zip; leave out to let the server choose" },
  kernel: { type: "boolean", description: "Whether it is a kernel plugin (.skprx); leave out to follow the file's extension" },
  required: { type: "boolean", description: "Whether a console installs it without asking; leave out for false" },
  installPath: { type: "string", description: "Where the console writes the file, under ur0:tai/ or ux0:tai/; leave out for ur0:tai/<file>" },
  name: { type: "string", description: "The name a console shows; leave out to use the repository's name" },
  description: { type: "string", description: "A short description a console shows; leave out for none" },
};

const lazy = async () => ({ ...(await import("../meta/vita-plugins-follow.js")), ...(await import("../routes/homebrew.js")) });

export const vitaPluginsCapabilities = [
  defineCapability({
    id: "vita_plugin_list",
    area: "homebrew",
    title: "List followed Vita plugins",
    description: "The GitHub repositories followed for PS Vita plugins: the config.txt sections each is added under, the release in place and what its last check found.",
    input: { type: "object", properties: {} },
    output: obj({ sources: arr(SOURCE, "in the order they were added") }),
    safety: "read",
    token: false,
    http: { method: "GET", path: "/admin/api/vita-plugins" },
    handler: async () => ({ sources: await (await lazy()).statuses() }),
  }),
  defineCapability({
    id: "vita_plugin_follow",
    area: "homebrew",
    title: "Follow a Vita plugin",
    description: "Follows a GitHub repository for a PS Vita plugin, or replaces the rules of one already followed. Its newest release is fetched in the background and listed as a plugin.",
    input: { type: "object", properties: RULES, required: ["repo", "sections"] },
    output: obj({ source: SOURCE }),
    preview: async (_ctx, input) => {
      const { cleanSource } = await import("../meta/vita-plugin-sources.js");
      const { sources } = await lazy();
      const entry = (() => {
        try {
          return cleanSource(input);
        } catch (err) {
          throw fail(400, err.message);
        }
      })();
      return { repo: entry.repo, sections: entry.sections, replaces: Boolean(sources.find(entry.repo)), changes: "Saves the rules, then fetches the newest release from GitHub in the background and lists its plugin file." };
    },
    previewOutput: obj({ repo: str(), sections: arr(str()), replaces: bool("the repository was already followed"), changes: str() }),
    safety: "write",
    token: false,
    http: { method: "POST", path: "/admin/api/vita-plugins" },
    handler: async (_ctx, input) => {
      const { cleanSource } = await import("../meta/vita-plugin-sources.js");
      const f = await lazy();
      try {
        cleanSource(input);
      } catch (err) {
        throw fail(400, err.message);
      }
      const entry = f.sources.set(input);
      f.checkNow(entry.repo).then(() => f.refreshManual()).catch(() => {});
      return { source: await f.statusOf(entry) };
    },
  }),
  defineCapability({
    id: "vita_plugin_check",
    area: "homebrew",
    title: "Check followed Vita plugins now",
    description: "Asks GitHub now for the newest release of one followed Vita plugin, or of all of them, ignoring the check interval. A new release replaces the file in place.",
    input: { type: "object", properties: { repo: { type: "string", description: "The followed repository to check, as owner/name; leave out to check every one" } } },
    output: obj({ sources: arr(SOURCE) }),
    preview: async (_ctx, input) => {
      const { sources } = await lazy();
      if (input.repo && !sources.find(input.repo)) throw fail(404, "The server does not follow that repository");
      return { repos: input.repo ? [sources.find(input.repo).repo] : sources.list().map((s) => s.repo), changes: "Makes one request to GitHub per repository and replaces a plugin file whose release is newer." };
    },
    previewOutput: obj({ repos: arr(str()), changes: str() }),
    safety: "write",
    token: false,
    http: { method: "POST", path: "/admin/api/vita-plugins/check" },
    handler: async (_ctx, input) => {
      const f = await lazy();
      if (input.repo && !f.sources.find(input.repo)) throw fail(404, "The server does not follow that repository");
      await f.checkNow(input.repo ?? null);
      await f.refreshManual();
      return { sources: await f.statuses() };
    },
  }),
  defineCapability({
    id: "vita_plugin_unfollow",
    area: "homebrew",
    title: "Stop following a Vita plugin",
    description: "Stops following a PS Vita plugin repository and removes the plugin file and manifest it placed. Consoles that already have it keep it; they stop being offered updates.",
    input: { type: "object", properties: { repo: { type: "string", description: "The followed repository to stop following, as owner/name" } }, required: ["repo"] },
    output: obj({ removed: str("the repository") }),
    preview: async (_ctx, input) => {
      const { sources } = await lazy();
      const have = sources.find(input.repo);
      if (!have) throw fail(404, "The server does not follow that repository");
      return { repo: have.repo, changes: "Removes the rules and the plugin folder the server placed from the homebrew folder. The release on GitHub is untouched." };
    },
    previewOutput: obj({ repo: str(), changes: str() }),
    safety: "destructive",
    token: false,
    http: { method: "POST", path: "/admin/api/vita-plugins/remove" },
    handler: async (_ctx, input) => {
      const f = await lazy();
      const have = f.sources.find(input.repo);
      if (!have) throw fail(404, "The server does not follow that repository");
      f.sources.remove(have.repo);
      await f.forget(have.repo);
      await f.refreshManual().catch(() => {});
      return { removed: have.repo };
    },
  }),
];
