/**
 * Homebrew as tools: the apps the server lists (followed on GitHub or put in the homebrew folder
 * by hand), the repositories it follows, an app's description and banner, and the removals.
 * The switches of one app (shown, verified, tool or port, shortcut cores) are item_fields and
 * item_field_set (items.js), the same store the admin page and an admin console write.
 *
 * Which repository is followed, and which of its release files, decides a binary consoles install,
 * so those two routes refuse tokens; MCP serves them alone, behind their preview, as it does
 * account_set and server_restart.
 *
 * Uploading a picture or a build takes a file body, which a tool call does not carry; those stay
 * on the admin page.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, obj, str } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const CHANGES = str("what approving would do, in one line");
const APP_ID = { type: "string", description: "The app's id from homebrew_list, such as gh-0123456789ab or m-0123456789ab" };
const REPO = { type: "string", description: "The GitHub repository as owner/name, as homebrew_sources lists it" };
const actor = (ctx) => ctx?.by ?? { type: "token", name: "mcp" };

const appsApi = () => import("../routes/admin/homebrew-apps-api.js");
const sourcesApi = () => import("../routes/admin/homebrew-api.js");
const sources = () => import("../meta/homebrew-sources.js");
const media = () => import("../meta/homebrew-media.js");

const apps = async () => (await (await appsApi()).appsView("en"));
async function appOf(id) {
  const app = (await apps()).apps.find((a) => a.id === String(id ?? ""));
  if (!app) throw fail(404, `no app ${id}; homebrew_list shows them`);
  return app;
}
async function followed(repo) {
  const s = (await sources()).list().find((x) => x.repo.toLowerCase() === String(repo ?? "").toLowerCase());
  if (!s) throw fail(404, `${repo} is not followed; homebrew_sources lists the repositories`);
  return s;
}
const brief = (a) => ({
  id: a.id, platform: a.platform, name: a.name, version: a.version ?? null, size: a.size ?? 0, source: a.source ?? null,
  kind: a.kind ?? null, enabled: a.platform === "vita" ? null : a.enabled !== false, verified: a.verified === true, patches: a.patches?.length ?? 0, saves: a.saves?.length ?? 0,
});
const sourceBrief = ({ id, repo, pattern, tag, released_at, checked_at, chosen, cached, error, kind }) =>
  ({ id, repo, pattern: pattern ?? null, tag: tag ?? null, released_at: released_at ?? null, checked_at: checked_at ?? null, chosen: chosen ?? null, cached: cached === true, error: error ?? null, kind });
const SOURCE = { type: "object", description: "one repository: id, repo, pattern, tag, released_at, checked_at, chosen (the release file in use), cached, error and kind" };
const APP = { type: "object", description: "the app as the admin page lists it: id, platform, name, version, size, kind, cores, enabled, verified, source, its pictures, and its patches and saves" };

/** Refuses a release-file pattern the store would refuse, before anything is asked of it. */
async function pattern(asset) {
  const src = await sources();
  try {
    src.cleanPattern(asset);
  } catch (err) {
    if (err instanceof src.SourceError) throw fail(400, `${err.message}; give a file name or a pattern with * that ends in .nro or .zip`);
    throw err;
  }
}

/** Turns a refusal of the shared removal into one that says where to look. */
async function removal(run) {
  const { RemoveError } = await appsApi();
  const { TrashError } = await import("../library/trash-service.js");
  try {
    return await run();
  } catch (err) {
    if (err instanceof RemoveError) throw fail(err.status, err.status === 404 ? "nothing with that id; homebrew_list shows the ids" : "type is patch or save");
    if (err instanceof TrashError) throw fail(err.status, err.message);
    throw err;
  }
}

export const homebrewCapabilities = [
  defineCapability({
    id: "homebrew_list",
    area: "homebrew",
    title: "List the homebrew apps",
    description: "Every homebrew app and port the server offers, Switch and PS Vita, with version, size, kind and whether consoles see it. q filters by name. With id: that one app in full.",
    input: {
      type: "object",
      properties: {
        id: { ...APP_ID, description: "One app's id from this list: the answer then adds app, source and description for it" },
        q: { type: "string", description: "Part of the app's name, any letter case; leave it out for every app" },
        platform: { type: "string", enum: ["switch", "vita"], description: "Only the apps of one console; leave it out for both" },
        offset: { type: "integer", minimum: 0, description: "How many apps to skip, for the next page of a long list" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many apps to return at most; 40 when left out" },
      },
    },
    output: obj({
      apps: arr(obj({
        id: str(), platform: str("switch or vita"), name: str(), version: nullable(str()), size: int("bytes"), source: nullable(str("github or manual")),
        kind: nullable(str("tool or port; null on a Vita app")), enabled: nullable(bool("consoles see it; null on a Vita app, which has no such switch")), verified: bool(), patches: int(), saves: int(),
      })),
      total: int("apps that match, before offset and limit"),
      held: arr({ type: "object", description: "a hand-placed folder kept off the list: folder and reason" }),
      app: APP,
      source: nullable({ type: "object", description: "with id, for a followed app: repo, tag, checked_at, assets (the release's files), chosen, cached and error" }),
      description: obj({ custom: nullable({ type: "object", description: "what the admin wrote: en and ko" }), github: nullable(str("the repository's own")) }),
    }, { optional: ["app", "source", "description"] }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/homebrew/apps" },
    handler: async (_ctx, input = {}) => {
      const view = await apps();
      if (input.id != null) {
        const app = await appOf(input.id);
        const source = (await sourcesApi()).statuses().find((s) => s.id === app.id) ?? null;
        const custom = (await import("../meta/homebrew-descriptions.js")).get(app.id);
        return { apps: [brief(app)], total: 1, held: [], app, source, description: { custom, github: source?.description?.github ?? null } };
      }
      const q = String(input.q ?? "").trim().toLowerCase();
      const hits = view.apps.filter((a) => (!input.platform || a.platform === input.platform) && (!q || String(a.name ?? "").toLowerCase().includes(q)));
      const offset = input.offset ?? 0;
      return { apps: hits.slice(offset, offset + (input.limit ?? 40)).map(brief), total: hits.length, held: view.held };
    },
  }),
  defineCapability({
    id: "homebrew_sources",
    area: "homebrew",
    title: "List the followed repositories",
    description: "The GitHub repositories the server follows for homebrew, each with its latest release, the file in use, when it was checked and any error, and the recommended list.",
    input: { type: "object", properties: {} },
    output: obj({
      sources: arr(SOURCE),
      recommended: arr({ type: "object", description: "one recommended repository: repo, purpose (what it is for, by language) and added (followed already)" }),
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/homebrew" },
    handler: async () => {
      const [{ statuses }, { RECOMMENDED }, src] = await Promise.all([sourcesApi(), import("../meta/homebrew-recommended.js"), sources()]);
      const have = new Set(src.list().map((s) => s.repo.toLowerCase()));
      return { sources: statuses().map(sourceBrief), recommended: RECOMMENDED.map((r) => ({ ...r, added: have.has(r.repo.toLowerCase()) })) };
    },
  }),
  defineCapability({
    id: "homebrew_follow",
    area: "homebrew",
    title: "Follow a repository",
    description: "Follows a GitHub repository: the server fetches its latest release now and keeps it current, and consoles see the app. asset picks the release file when it has several.",
    input: {
      type: "object",
      properties: {
        repo: { type: "string", description: "The GitHub repository as owner/name, or its github.com address" },
        asset: { type: "string", description: "A release file's name or a pattern with * to pick it; leave it out to let the server choose" },
      },
      required: ["repo"],
    },
    output: obj({ source: nullable(SOURCE) }),
    preview: async (_ctx, { repo, asset }) => {
      const name = String(repo ?? "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name)) throw fail(400, "repo is owner/name or a github.com address");
      await pattern(asset);
      const has = (await sources()).list().some((s) => s.repo.toLowerCase() === name.toLowerCase());
      return { repo: name, followed: has, changes: has ? "It is followed already: this checks it for a new release and changes nothing else. homebrew_asset picks its release file." : "Follows the repository, downloads its latest release now and shows the app to consoles." };
    },
    previewOutput: obj({ repo: str(), followed: bool("followed already"), changes: CHANGES }),
    safety: "write",
    mcp: true,
    http: { method: "POST", path: "/admin/api/homebrew" },
    handler: async (_ctx, { repo, asset }) => {
      const src = await sources();
      let entry;
      try {
        entry = src.add(repo, asset);
      } catch (err) {
        if (err instanceof src.SourceError) throw fail(400, err.message);
        throw err;
      }
      await (await import("../routes/homebrew.js")).sourcesChanged(entry.repo);
      const status = (await sourcesApi()).statusOf(entry.repo);
      return { source: status ? sourceBrief(status) : null };
    },
  }),
  defineCapability({
    id: "homebrew_follow_recommended",
    area: "homebrew",
    title: "Follow recommended repositories",
    description: "Follows several repositories from the recommended list at once; their first releases download in the background. Without repos it follows the whole list.",
    input: { type: "object", properties: { repos: { type: "array", items: { type: "string" }, maxItems: 100, description: "Repositories from homebrew_sources' recommended list, as owner/name; names not on that list are skipped" } } },
    output: obj({ added: arr(str("owner/name")) }),
    preview: async (_ctx, input = {}) => {
      const [{ RECOMMENDED }, src] = await Promise.all([import("../meta/homebrew-recommended.js"), sources()]);
      const have = new Set(src.list().map((s) => s.repo.toLowerCase()));
      const wanted = Array.isArray(input.repos) ? input.repos : RECOMMENDED.map((r) => r.repo);
      const known = new Set(RECOMMENDED.map((r) => r.repo));
      const add = wanted.filter((r) => known.has(r) && !have.has(r.toLowerCase()));
      return { add, skipped: wanted.filter((r) => !known.has(r)), changes: add.length ? `Follows ${add.length} repositories and downloads their releases in the background.` : "Every one is followed already or not on the list; nothing changes." };
    },
    previewOutput: obj({ add: arr(str()), skipped: arr(str("not on the recommended list")), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/homebrew/recommended" },
    handler: async (_ctx, input = {}) => {
      const [{ RECOMMENDED }, src, hb, { default: debug }] = await Promise.all([import("../meta/homebrew-recommended.js"), sources(), import("../routes/homebrew.js"), import("../debug.js")]);
      const wanted = Array.isArray(input.repos) ? input.repos : RECOMMENDED.map((r) => r.repo);
      const known = new Set(RECOMMENDED.map((r) => r.repo));
      const added = [];
      try {
        for (const r of wanted) if (known.has(r)) added.push(src.add(r).repo);
      } catch (err) {
        if (!(err instanceof src.SourceError)) throw err;
        await hb.sourcesChanged();
        throw fail(400, `${err.message}; ${added.length} were followed before it stopped, and homebrew_sources shows them`);
      }
      await hb.sourcesChanged();
      (async () => { for (const repo of added) await hb.githubTracker().checkNow(repo); })().catch((err) => debug.error("homebrew: check of new repos failed: %s", err.message));
      return { added };
    },
  }),
  defineCapability({
    id: "homebrew_asset",
    area: "homebrew",
    title: "Pick a repository's release file",
    description: "Sets which file of a followed repository's release the server offers, for a release with several builds. An empty asset lets the server choose again.",
    input: {
      type: "object",
      properties: { repo: REPO, asset: { type: "string", description: "A release file's name or a pattern with *, from homebrew_list with id; empty for the server's choice" } },
      required: ["repo", "asset"],
    },
    output: obj({ source: nullable(SOURCE) }),
    preview: async (_ctx, { repo, asset }) => {
      const s = await followed(repo);
      await pattern(asset);
      const status = (await sourcesApi()).statusOf(s.repo);
      return { repo: s.repo, chosen: status?.chosen ?? null, assets: (status?.assets ?? []).map((a) => (typeof a === "string" ? a : a.name)).filter(Boolean), changes: asset ? `Uses the release file matching ${asset} and fetches it now.` : "Lets the server choose the release file again and fetches it now." };
    },
    previewOutput: obj({ repo: str(), chosen: nullable(str("the file in use now")), assets: arr(str("a file of the latest release")), changes: CHANGES }),
    safety: "write",
    mcp: true,
    http: { method: "POST", path: "/admin/api/homebrew/asset" },
    handler: async (_ctx, { repo, asset }) => {
      const s = await followed(repo);
      const src = await sources();
      try {
        src.setAsset(s.repo, asset);
      } catch (err) {
        if (err instanceof src.SourceError) throw fail(400, err.message);
        throw err;
      }
      await (await import("../routes/homebrew.js")).sourcesChanged(s.repo);
      const status = (await sourcesApi()).statusOf(s.repo);
      return { source: status ? sourceBrief(status) : null };
    },
  }),
  defineCapability({
    id: "homebrew_check",
    area: "homebrew",
    title: "Check for new releases now",
    description: "Asks GitHub for new releases now instead of waiting for the scheduled check, for one followed repository or for all of them. A new release is downloaded at once.",
    input: { type: "object", properties: { repo: { ...REPO, description: "One followed repository as owner/name; leave it out to check every one" } } },
    output: obj({ sources: arr(SOURCE, "the repositories checked, as they are now") }),
    preview: async (_ctx, input = {}) => {
      if (input.repo) return { repos: 1, changes: `Checks ${(await followed(input.repo)).repo} now and downloads a new release if there is one.` };
      const n = (await sources()).list().length;
      return { repos: n, changes: `Checks all ${n} followed repositories now and downloads any new release.` };
    },
    previewOutput: obj({ repos: int("repositories it would check"), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/homebrew/check" },
    handler: async (_ctx, input = {}) => {
      const tracker = (await import("../routes/homebrew.js")).githubTracker();
      const api = await sourcesApi();
      if (input.repo) {
        const s = await followed(input.repo);
        await tracker.checkNow(s.repo);
        const status = api.statusOf(s.repo);
        return { sources: status ? [sourceBrief(status)] : [] };
      }
      await tracker.checkAll({ force: true });
      return { sources: api.statuses().map(sourceBrief) };
    },
  }),
  defineCapability({
    id: "homebrew_description_set",
    area: "homebrew",
    title: "Write an app's description",
    description: "Writes the description consoles show for one app, in English and Korean, over the repository's own. reset drops what was written and shows the repository's again.",
    input: {
      type: "object",
      properties: {
        id: APP_ID,
        en: { type: "string", maxLength: 4000, description: "The description in English; empty or left out for none in this language" },
        ko: { type: "string", maxLength: 4000, description: "The description in Korean; empty or left out for none in this language" },
        reset: { type: "boolean", description: "true drops the written description, and en and ko are then not read" },
      },
      required: ["id"],
    },
    output: obj({ ok: bool(), custom: nullable({ type: "object", description: "what is written now: en and ko" }) }),
    preview: async (_ctx, { id, reset }) => {
      const app = await appOf(id);
      const custom = (await import("../meta/homebrew-descriptions.js")).get(app.id);
      return { id: app.id, name: app.name, custom, changes: reset ? "Drops the written description; consoles show the repository's own again." : "Replaces the written description in both languages with en and ko as given." };
    },
    previewOutput: obj({ id: str(), name: str(), custom: nullable({ type: "object", description: "what is written now: en and ko" }), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/homebrew/description" },
    also: ["POST /admin/api/homebrew/description/reset"],
    handler: async (_ctx, { id, en, ko, reset }) => {
      const app = await appOf(id);
      const descriptions = await import("../meta/homebrew-descriptions.js");
      if (reset === true) descriptions.reset(app.id);
      else descriptions.set(app.id, { en, ko });
      return { ok: true, custom: descriptions.get(app.id) };
    },
  }),
  defineCapability({
    id: "homebrew_name_set",
    area: "homebrew",
    title: "Set an app's display name",
    description: "Sets custom English and Korean display names for one homebrew app or port without modifying its binary. reset drops the override.",
    input: {
      type: "object",
      properties: {
        id: APP_ID,
        en: { type: "string", maxLength: 120, description: "Display name in English; empty or left out keeps the built-in name" },
        ko: { type: "string", maxLength: 120, description: "Display name in Korean; empty or left out for none in this language" },
        reset: { type: "boolean", description: "true drops the custom display name override so the built-in name returns" },
      },
      required: ["id"],
    },
    output: obj({ ok: bool(), custom: nullable({ type: "object", description: "what is set now: en and ko" }) }),
    preview: async (_ctx, { id, reset }) => {
      const app = await appOf(id);
      const custom = (await import("../meta/homebrew-names.js")).get(app.id);
      return { id: app.id, name: app.name, custom, changes: reset ? "Drops the custom name; clients show the built-in NRO or repository name again." : "Updates the custom display name override for this app." };
    },
    previewOutput: obj({ id: str(), name: str(), custom: nullable({ type: "object", description: "what is set now: en and ko" }), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/homebrew/name" },
    also: ["POST /admin/api/homebrew/name/reset"],
    handler: async (_ctx, { id, en, ko, reset }) => {
      const app = await appOf(id);
      const names = await import("../meta/homebrew-names.js");
      if (reset === true) names.reset(app.id);
      else names.set(app.id, { en, ko });
      return { ok: true, custom: names.get(app.id) };
    },
  }),
  defineCapability({
    id: "homebrew_adopt",
    area: "homebrew",
    title: "Register hand-placed folders",
    description: "Registers the folders someone put in the homebrew folder by hand, so each shows as an app. Folders it cannot read as an app are skipped with the reason.",
    input: { type: "object", properties: {} },
    output: obj({ registered: arr(str("folder")), skipped: arr({ type: "object", description: "a folder left out: folder and reason" }) }),
    preview: async () => {
      const held = (await import("../meta/homebrew.js")).heldManual().map(({ folder, reason }) => ({ folder, reason }));
      return { held, changes: "Reads the homebrew folder and registers each folder that holds an app; nothing is moved or deleted." };
    },
    previewOutput: obj({ held: arr({ type: "object", description: "a folder kept off the list now: folder and reason" }), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/homebrew/adopt" },
    handler: async () => {
      const [{ adoptFolders }, envs, hb] = await Promise.all([import("../meta/homebrew.js"), import("../helpers/envs.js"), import("../routes/homebrew.js")]);
      const result = await adoptFolders(envs.homebrewDir);
      await hb.refreshManual();
      return { registered: result.registered, skipped: result.skipped.map(({ folder, reason, code }) => ({ folder, reason, ...(code ? { code } : {}) })) };
    },
  }),
  defineCapability({
    id: "homebrew_unfollow",
    area: "homebrew",
    title: "Stop following a repository",
    description: "Stops following a repository for good: its app leaves the list, its cached build is dropped, and the pictures, description and kind added to it by hand are deleted.",
    input: { type: "object", properties: { repo: REPO }, required: ["repo"] },
    output: obj({ ok: bool() }),
    preview: async (_ctx, { repo }) => {
      const s = await followed(repo);
      const status = (await sourcesApi()).statusOf(s.repo);
      return { repo: s.repo, id: status?.id ?? null, tag: status?.tag ?? null, changes: "Stops following it, drops its cached build and deletes the pictures, description and kind added by hand. Following it again fetches the build, not what was added." };
    },
    previewOutput: obj({ repo: str(), id: nullable(str("the app's id")), tag: nullable(str()), changes: CHANGES }),
    safety: "destructive",
    http: { method: "POST", path: "/admin/api/homebrew/remove" },
    handler: async (_ctx, { repo }) => {
      const s = await followed(repo);
      const [api, src, hb, { forgetExtras }] = await Promise.all([sourcesApi(), sources(), import("../routes/homebrew.js"), import("../meta/homebrew-forget.js")]);
      const id = api.statusOf(s.repo)?.id;
      if (!src.remove(s.repo)) throw fail(404, `${repo} is not followed; homebrew_sources lists the repositories`);
      await hb.sourcesChanged();
      await hb.githubTracker().forget(s.repo);
      if (id) await forgetExtras(id);
      return { ok: true };
    },
  }),
  defineCapability({
    id: "homebrew_remove",
    area: "homebrew",
    title: "Trash a hand-placed app",
    description: "Moves a hand-placed app's folder to the trash, with the pictures and description added to it. Its patches and saves stay. trash_restore brings it back.",
    input: { type: "object", properties: { id: { ...APP_ID, description: "A hand-placed app's id from homebrew_list (source manual), such as m-0123456789ab" } }, required: ["id"] },
    output: obj({ ok: bool(), trash: str("trash entry id, for trash_restore") }),
    preview: async (_ctx, { id }) => {
      const found = await (await appsApi()).locateManual(String(id));
      if (!found) throw fail(404, `no hand-placed app ${id}; homebrew_list shows them with source manual. A followed app leaves with homebrew_unfollow`);
      return { id: String(id), name: found.app.name ?? null, changes: "Moves the app's folder to the trash with what was added to it by hand; its patches and saves stay. trash_restore brings it back." };
    },
    previewOutput: obj({ id: str(), name: nullable(str()), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/homebrew/manual/remove" },
    handler: async (ctx, { id }) => ({ ok: true, trash: await removal(async () => (await appsApi()).removeManual(String(id), actor(ctx))) }),
  }),
  defineCapability({
    id: "homebrew_extra_remove",
    area: "homebrew",
    title: "Trash an app's patch or save",
    description: "Moves one patch or save folder of a homebrew app to the trash, its verified mark and votes with it. trash_restore brings it back. Game patches use patches_remove.",
    input: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["patch", "save"], description: "Whether the id names one of the app's patches or one of its saves" },
        id: { type: "string", description: "The patch's or save's id from homebrew_list with the app's id, such as hb-0123456789ab-0123456789ab" },
      },
      required: ["type", "id"],
    },
    output: obj({ ok: bool(), trash: str("trash entry id, for trash_restore") }),
    preview: async (_ctx, { type, id }) => {
      const found = await (await appsApi()).locateExtra(type, String(id));
      if (!found) throw fail(404, `no homebrew ${type} ${id}; homebrew_list with id lists an app's patches and saves`);
      return { type, id: String(id), folder: `${found.where.dir}/${found.where.folder}`, changes: `Moves this ${type} folder to the trash; trash_restore brings it back.` };
    },
    previewOutput: obj({ type: str(), id: str(), folder: str("its folder under the patches or saves folder"), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/homebrew/extra/remove" },
    handler: async (ctx, { type, id }) => ({ ok: true, trash: await removal(async () => (await appsApi()).removeExtra(type, String(id), actor(ctx))) }),
  }),
  defineCapability({
    id: "homebrew_banner_candidates",
    area: "homebrew",
    title: "Find banners for an app",
    description: "Searches SteamGridDB for wide pictures to use as one app's banner. Needs the SteamGridDB key in the integrations. q overrides the name it searches by.",
    input: { type: "object", properties: { id: APP_ID, q: { type: "string", maxLength: 100, description: "The game's name to search by, in English; leave it out to use the app's own name" } }, required: ["id"] },
    output: obj({ q: str("the name searched"), items: arr({ type: "object", description: "one picture: game ({ id, name }), url and thumb" }) }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/homebrew/banner/candidates" },
    handler: async (_ctx, { id, q }) => {
      const { apiKey } = (await import("../security/integrations.js")).get("steamgriddb");
      if (!apiKey) throw fail(409, "SteamGridDB has no key; integration_list shows it and integration_set stores one");
      const app = await appOf(id);
      const m = await media();
      const query = String(q ?? "").trim().slice(0, 100) || m.searchNames(app)[0] || app.name;
      return { q: query, items: (await m.bannerCandidates(query, apiKey)).slice(0, 20) };
    },
  }),
  defineCapability({
    id: "homebrew_banner_set",
    area: "homebrew",
    title: "Set an app's banner",
    description: "Saves one SteamGridDB picture from homebrew_banner_candidates as an app's banner, over the one it has. Only SteamGridDB's own image addresses are taken.",
    input: {
      type: "object",
      properties: {
        id: APP_ID,
        url: { type: "string", description: "The picture's address, the url of one item from homebrew_banner_candidates" },
        game: { type: "object", description: "That item's game ({ id, name }), kept as where the banner came from; optional" },
      },
      required: ["id", "url"],
    },
    output: obj({ ok: bool() }),
    preview: async (_ctx, { id }) => {
      const app = await appOf(id);
      return { id: app.id, name: app.name, banner: app.media?.banner ?? null, changes: app.media?.banner ? "Replaces the banner it has; the old picture is not kept." : "Saves the picture as its banner." };
    },
    previewOutput: obj({ id: str(), name: str(), banner: nullable(str("where the banner it has came from")), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/homebrew/banner" },
    handler: async (_ctx, { id, url, game }) => {
      const app = await appOf(id);
      const m = await media();
      const from = game && Number.isSafeInteger(Number(game.id)) ? { id: Number(game.id), name: String(game.name ?? "").slice(0, 200) } : null;
      try {
        await m.saveBannerFromSgdb(app.id, String(url ?? ""), from);
      } catch (err) {
        if (err instanceof m.MediaImageError || /SteamGridDB/.test(err.message)) throw fail(400, `${err.message}; pass a url from homebrew_banner_candidates`);
        throw err;
      }
      return { ok: true };
    },
  }),
  defineCapability({
    id: "homebrew_art_remove",
    area: "homebrew",
    title: "Delete an app's banner or screenshots",
    description: "Deletes an app's banner, one screenshot or all its screenshots for good; they do not go to the trash. A port's pictures are not filled in again on their own.",
    input: {
      type: "object",
      properties: {
        id: APP_ID,
        what: { type: "string", enum: ["banner", "shots"], description: "banner for the wide picture, shots for the screenshots" },
        n: { type: "integer", minimum: 1, description: "With shots: which screenshot, counted from 1; leave it out to delete them all" },
      },
      required: ["id", "what"],
    },
    output: obj({ ok: bool(), count: int("screenshots left") }),
    preview: async (_ctx, { id, what, n }) => {
      const app = await appOf(id);
      const shots = (await media()).shotCount(app.id);
      const says = what === "banner" ? "Deletes the banner for good." : n ? `Deletes screenshot ${n} of ${shots} for good.` : `Deletes all ${shots} screenshots for good.`;
      return { id: app.id, name: app.name, banner: app.media?.banner ?? null, shots, changes: `${says} It does not go to the trash.` };
    },
    previewOutput: obj({ id: str(), name: str(), banner: nullable(str("where the banner came from")), shots: int("screenshots it has"), changes: CHANGES }),
    safety: "destructive",
    http: { method: "POST", path: "/admin/api/homebrew/banner/remove" },
    also: ["POST /admin/api/homebrew/shots/remove"],
    handler: async (_ctx, { id, what, n }) => {
      const app = await appOf(id);
      const m = await media();
      if (what === "banner") {
        await m.removeBanner(app.id);
        return { ok: true, count: m.shotCount(app.id) };
      }
      try {
        return { ok: true, count: await m.removeShots(app.id, n ?? null) };
      } catch (err) {
        if (err instanceof m.MediaImageError) throw fail(400, `${err.message}; homebrew_list with id shows how many it has`);
        throw err;
      }
    },
  }),
];
