// First: the server does not run without the key its secrets are sealed with.
import "./security/require-secret-key.js";
import { SHARE_LANGS, shareImagePath } from "./views/share-meta.js";
import express from "express";
// Express 4 drops a rejected async handler on the floor and Node then exits; this hands it to the error handler.
import "express-async-errors";
import net from "net";
import http from "http";
import { fileURLToPath } from "node:url";
// Settings saved on the admin page go over the compose ones before anything reads them.
import "./security/server-settings.js";

import iconRoute from "./routes/icon.js";
import sectionsRoute from "./routes/sections.js";
import bannerRoute from "./routes/banner.js";
import screenshotRoute from "./routes/screenshot.js";
import extrasRoute from "./routes/extras.js";
import libraryInfoRoute from "./routes/library-info.js";
import titleDetailRoute from "./routes/title-detail.js";
import clientConfigRoute from "./routes/client-config.js";
import catalogJsonRoute from "./routes/catalog-json.js";
import landingRoute from "./routes/landing.js";
import activityRouter from "./routes/activity.js";
import webAssets from "./routes/web-assets.js";
import adminRouter, { adminEnabled } from "./routes/admin.js";
import uploadsRouter from "./routes/uploads.js";
import inboxRouter from "./routes/inbox.js";
import userChatRouter from "./routes/chat.js";
import adminItemsRouter from "./routes/admin-items.js";
import votesRouter from "./routes/votes.js";
import artRouter from "./routes/art.js";
import esp32SiteRouter from "./routes/esp32-site.js";
import adminPageRouter from "./routes/admin-page.js";
import { mcpRoute } from "./mcp/route.js";
import {
  adminTotpEnabled,
  hasValidSession,
  selfTest as adminSelfTest,
} from "./security/admin-session.js";
import { isPrivateCaller } from "./security/net.js";
import {
  isEnrolled as adminEnrolled,
  secretSource as adminSecretSource,
  rotateUnenrolledSecret,
} from "./security/admin-secret.js";
import { logConfigHealth } from "./security/config-health.js";
import { serverId } from "./security/server-id.js";
import { pathForLog } from "./security/deny.js";

import defensiveHeaders from "./security/headers.js";
import { asDownload } from "./security/csp.js";
import accessGuard from "./security/access-guard.js";
import rateLimit from "./security/rate-limit.js";
import noCrawl from "./security/no-crawl.js";
import { largeFiles, hiddenPaths, GAME_FILE_RE } from "./helpers/file-send.js";
import connectionHint from "./helpers/connection-hint.js";
import directLane, { looksProxied, laneOf } from "./security/direct-lane.js";
import transferLog from "./helpers/transfer-log.js";
import { trackTransfers } from "./helpers/transfer-track.js";
import * as directHealth from "./security/direct-health.js";
import { tokenHeader as downloadTokenHeader } from "./security/download-links.js";
import busyGuard from "./security/busy-guard.js";
import { accessLog } from "./helpers/access-log.js";
import jsonCompression from "./helpers/json-compression.js";
import drainer, { RESTART_EXIT_CODE } from "./security/drain.js";
import authGuard, { ignoreBasic } from "./security/auth-guard.js";
import pairingGate from "./security/pairing-gate.js";
import sessionGate from "./security/session-gate.js";
import adminOnly from "./security/admin-only.js";
import videosRouter from "./routes/videos.js";
import { sameOriginWrites } from "./security/same-origin.js";
import libraryVariants from "./routes/library-variants.js";
import sessionRoute from "./routes/session.js";
import deviceContentGuard from "./security/device-content-guard.js";
import pairRouter from "./routes/pair.js";
import fileShareRouter from "./routes/file-share.js";
import webLoginRouter from "./routes/web-login.js";
import setupRouter from "./routes/setup.js";
import { notFound } from "./routes/not-found.js";
import { needsSetup, setupCode } from "./security/setup.js";
import devicePairRouter from "./routes/device-pair.js";
import { consoleSendsRouter } from "./routes/device-sends.js";
import deviceChatRouter from "./routes/device-chat.js";
import deviceSpeechRouter from "./routes/device-speech.js";
import deviceVoiceRouter from "./routes/device-voice.js";
import { consoleWishlistRouter } from "./routes/wishlist.js";
import raLinkRouter from "./routes/ra-link.js";
import retroRouter from "./routes/retro.js";
import savesRouter, { savesCatalog, savesEnabled, watchSaves } from "./routes/saves.js";
import clientUpdateRouter, { clientUpdateOpenRouter } from "./routes/client-update.js";
import { dropboxSessionsRouter, dropboxCallback, BRIDGE_PATH } from "./routes/dropbox-bridge.js";
import patchesRouter from "./routes/patches.js";
import { homebrewRouter, start as startHomebrew } from "./routes/homebrew.js";
import { vitaLibraryRouter, start as startVitaLibrary } from "./routes/vita-library.js";
import { firmwareRouter, start as startFirmware } from "./routes/firmware.js";
import * as folderSync from "./meta/folder-sync.js";
import * as backups from "./db/backup.js";
import * as userPatches from "./meta/user-patches.js";
import nszQueue, { start as startNszQueue } from "./meta/nsz-service.js";
import verifyQueue, { start as startVerifyQueue } from "./meta/verify-service.js";
import { start as startAddedWatch } from "./meta/added-service.js";
import { addedRoute } from "./meta/added-log.js";
import * as ratingSync from "./meta/rating-sync.js";
import { artFiller } from "./meta/art-filler.js";
import * as securityStore from "./security/store.js";
import * as users from "./security/users.js";
import * as googleAccounts from "./security/google-accounts.js";

import { bootstrap as bootstrapTitledb } from "./meta/titledb-bootstrap.js";
import * as libraryCache from "./meta/library-cache.js";
import { removeOldVariants } from "./meta/image-cache.js";
import * as customArt from "./meta/custom-art.js";
import * as gameMeta from "./meta/game-meta.js";
import { attach as attachWs } from "./realtime/ws-server.js";
import debug from "./debug.js";
import { romsDirPath, appPort, dataDir, retroDir, layout, incomingDir } from "./helpers/envs.js";
import { ROLES, ensureLayout, oldIncoming, moveOldIncoming } from "./helpers/storage-layout.js";
import { oldRetroLeftBehind } from "./helpers/folder-hints.js";
import * as retroCatalog from "./retro/catalog.js";
import * as retroScaffold from "./retro/scaffold.js";
import * as envs from "./helpers/envs.js";
import { defaultOrganizer } from "./routes/admin/library-organize-api.js";
import * as trashService from "./library/trash-service.js";
import { pluginRegistry, pluginRouter, pluginVariants, startPlugins } from "./plugins/instance.js";
import { trustProxy } from "./helpers/trust-proxy.js";
import { onListening } from "./after-start.js";
import switchOnly, { SWITCH_ONLY_PATHS } from "./platforms/switch-only.js";
import backupsRouter from "./routes/backups.js";
import { sweepBackups } from "./backups/sweep.js";
import { alert } from "./helpers/alerts.js";
import * as securityWatch from "./security/security-watch.js";
import * as telegramUpdates from "./security/telegram-updates.js";

// Node gives each address of a host 250 ms before trying the next. Telegram,
// GitHub and the CDNs sit far enough away on this line that every address
// timed out in turn and the whole request failed after a second.
net.setDefaultAutoSelectFamilyAttemptTimeout(3000);

// The storage folder: its role folders made, and the drop box a server kept in its games folder moved out.
for (const made of ensureLayout(layout)) debug.log("storage: made %s", made);
for (const role of ROLES.filter((r) => layout.from[r] === "kept")) {
  debug.error("storage: %s still has files, so %s stays in use instead of %s/%s; move them over", layout.dirs[role], role, layout.root, role);
}
// Every retro scan (the first runs at start) makes the system folders that are missing and recomputes the folder guides (API only).
retroCatalog.beforeScan(async (dir, systems) => {
  if (dir !== retroDir) return;
  const r = await retroScaffold.run({ retroDir: dir, systems, layout, enabled: envs.retroScaffold });
  if (r.made.length) debug.log("retro: made %d folders: %s", r.made.length, r.made.join(", "));
  for (const p of retroScaffold.freshProblems(dir, r)) debug.error("storage: could not make %s: %s (logged once; the retro tab shows it while it lasts)", p.path, p.error);
});
const oldBox = oldIncoming(layout);
if (oldBox) {
  try {
    const { moved, left } = moveOldIncoming(oldBox, incomingDir);
    debug.log("storage: moved %d entries from %s to %s", moved, oldBox, incomingDir);
    if (left.length) debug.error("storage: %d entries stay in %s (the same names are in %s, or another disk); move them by hand", left.length, oldBox, incomingDir);
  } catch (err) {
    debug.error("storage: could not move %s to %s: %s", oldBox, incomingDir, err.message);
  }
}

const expressApp = express();
expressApp.disable("x-powered-by");
if (trustProxy) {
  // Required when running behind nginx/caddy/cloudflared, so req.ip reflects
  // the real client instead of the proxy and rate-limit/lockout per-IP works.
  expressApp.set("trust proxy", trustProxy);
}

// ── security perimeter ──────────────────────────────────────────────────
// Order matters. Admin endpoints are mounted BEFORE the IP-lockout gate
// so the legitimate admin can always recover — otherwise locking your own
// IP from anywhere on the world would brick the box until restart.
//   1. defensive headers (every response, including errors)
//   2. rate limit        (per-IP token bucket — applies to admin too,
//                          so the admin token still can't be brute-forced)
//   3. admin router      (bearer-protected internally; bypasses lockout)
//   4. access guard      (block probes / traversal / locked IPs)
//   5. auth guard        (device keys, sessions, web sign-in; 5-strike lockout)
expressApp.use(defensiveHeaders());
// Safe restart: while the server drains, new requests get 503 + Retry-After and
// running ones finish (security/drain.js). First, so nothing below starts new work.
expressApp.use(drainer.middleware());
// JSON replies over 1 KB go gzipped to a client that accepts it; files never are.
expressApp.use(jsonCompression());
// The direct address carries downloads only: the health page below is mounted
// ahead of the token lane, so a request from that address's proxy never sees it.
expressApp.use("/healthz", (req, res, next) => (looksProxied(req) ? res.status(404).end() : next()));

// /healthz must answer WITHOUT credentials so Docker / Portainer / k8s
// healthchecks don't have to embed credentials. Mounted before the rest
// of the perimeter so it also bypasses rate-limit + access-guard +
// auth-guard. Returns 200 once the library cache has produced a snapshot
// (cold boot returns 503 — that's the period during which orchestrators
// SHOULD keep the container in "starting" state, not declare it healthy).
// Callers from outside (through a tunnel, a public address) learn only whether it is up:
// the counts, titledb regions, keys and the direct address's state stay on the
// home network and the admin page (its session cookie).
expressApp.get("/healthz", async (req, res) => {
  const s = libraryCache.stats();
  const outside = Boolean(req.get("cf-connecting-ip")) || !isPrivateCaller(req);
  if (outside && !hasValidSession(req)) {
    res.status(s.cached ? 200 : 503).set("Cache-Control", "no-store").json({ ok: Boolean(s.cached) });
    return;
  }
  // titledb diagnostics live here too — a quick at-a-glance of WHICH
  // region files actually landed (US.en presence / size matters for the
  // English-alias decoration on CJK display names). Lazy-imported to
  // keep the top of the file clean.
  let tdb = null;
  try {
    const store = await import("./meta/titledb-store.js");
    tdb = store.status();
  } catch { /* ignore */ }

  // name-source health — WHY names resolve (titledb) or collapse to filenames
  // (no titledb + no keys). Machine-readable so Docker/k8s/curl can alert on it.
  // Lazy-imported + best-effort: a probe failure must never take /healthz down.
  let nameHealth = null;
  try {
    const nh = await import("./meta/name-health.js");
    nameHealth = await nh.getNameHealth();
  } catch { /* ignore — /healthz stays up without the field */ }

  if (s.cached) {
    res
      .status(200)
      .type("application/json")
      .send(JSON.stringify({
        ok: true,
        files: s.files,
        buildCount: s.buildCount,
        uptime: Math.round(process.uptime()),
        titledb: tdb && {
          titles: tdb.titles,
          regions: tdb.regions, // [{region, file, count, format}]
          loadedAt: tdb.loadedAt,
        },
        nameHealth,
        directDownload: directHealth.status(),
        ...drainer.healthFields(),
      }));
    return;
  }
  res
    .status(503)
    .type("application/json")
    .send(JSON.stringify({ ok: false, reason: "library cache initializing", titledb: tdb, nameHealth, ...drainer.healthFields() }));
});

// Direct-address requests, failures, cut-off and slow requests get a line in data/access-log.jsonl.
expressApp.use(accessLog());
// A server that has fallen behind says so at once (503 + Retry-After) instead of holding connections.
expressApp.use(busyGuard());
expressApp.use(rateLimit());
// The direct address is watched while requests come in (at most once a minute; it only alerts).
expressApp.use((_req, _res, next) => {
  directHealth.touch();
  next();
});
// The download routers, made once: the library mounts them below and the token lane shares them.
const downloadRouters = {
  "/api/patches": patchesRouter(),
  "/api/homebrew": homebrewRouter(),
  "/api/vita/library": vitaLibraryRouter(),
  "/api/saves": savesRouter(),
  "/api/client": clientUpdateRouter(),
  "/api/retro": retroRouter(),
};
// Downloads on the direct address (through its proxy, with a download token) are
// answered here, without the sign-in; every other request goes on through the stack below.
expressApp.use(directLane(romsDirPath, { routes: downloadRouters }));

if (adminEnabled) {
  expressApp.use("/api/admin", adminRouter());
}

expressApp.use(accessGuard());
// Crawlers ask for this first; answering before sign-in keeps them out of the
// failure log and tells them there is nothing to index.
expressApp.get("/robots.txt", (_req, res) => res.type("text/plain").set("Cache-Control", "public, max-age=86400").send("User-agent: *\nDisallow: /\n"));
// Crawlers that say who they are get nothing past robots.txt, not even the sign-in page.
expressApp.use(noCrawl());
// The share images, one per language: link previews fetch them without signing in.
for (const lang of SHARE_LANGS) {
  const where = shareImagePath(lang);
  const file = fileURLToPath(new URL(`./views${where}`, import.meta.url));
  expressApp.get(where, (_req, res) => res.sendFile(file, { maxAge: "1d" }));
}
// First run: until an admin account exists, browsers are sent to /setup.
expressApp.use(setupRouter());

// Public device-pairing endpoints. Deliberately OUTSIDE the sign-in wall, a
// console asking to pair has nothing to sign in with yet, but still inside
// rate-limiting + the probe access-guard. 404s unless COOK_DEVICE_PAIRING=true.
// The only routes where a console's ID and password (Basic) count, once, to approve it.
expressApp.use("/api/pair", pairRouter());
// The client update, before the sign-in: a console stuck on any key problem updates out of it.
expressApp.use("/api/client", clientUpdateOpenRouter());
// The phone page a console's RetroAchievements QR opens: the one-time code in the link is its only key.
expressApp.use(raLinkRouter());
// A file share link from the admin file browser: the token in it opens one file until it runs out.
expressApp.use(fileShareRouter());
// Past this point a Basic header is no credential: dropped, so the request is
// judged by its keys, session token or cookie alone.
expressApp.use(ignoreBasic);
// Dropbox sign-in callback: opened by the phone's browser, so outside the
// library's sign-in like pairing. The session endpoints are inside it (below).
expressApp.get(`${BRIDGE_PATH}/oauth/dropbox/callback`, dropboxCallback);
// The sign-in page (ID and password, or Google) and the phone's device approval.
expressApp.use(webLoginRouter());

// Device auth lane: an approved (deviceKey + accessKey) authenticates here and
// tags the request so authGuard lets it through below. No-op when
// COOK_DEVICE_PAIRING is off.
expressApp.use(pairingGate());
// Session lane: a console that traded its access key for a session token (GET /api/session) sends only that.
expressApp.use(sessionGate());
expressApp.use(authGuard());
expressApp.get("/api/session", sessionRoute);
// Signed-in clients that declare direct-token get their download token on every response.
expressApp.use(downloadTokenHeader());
// Lists and downloads tell the client how many connections a download may use.
expressApp.use(connectionHint());
expressApp.use("/api/activity", activityRouter());
expressApp.use("/assets", webAssets);

// A pairing-only server must guard API content as well as the file catalog.
// Keep admin approval and clean configuration export reachable for onboarding.
// The Switch library is a Switch console's: another platform's console is refused there.
expressApp.use(SWITCH_ONLY_PATHS, switchOnly());
expressApp.use(["/api/library", "/api/title", "/api/uploads", "/api/art", "/api/esp32", "/api/patches", "/api/homebrew", "/api/firmware", "/api/retro", "/api/saves", "/api/client", "/api/plugins", "/api/vita", BRIDGE_PATH], deviceContentGuard());

// ── routes ──────────────────────────────────────────────────────────────
// Authenticated upload tray (disabled by default — flip COOK_UPLOADS_ENABLED).
// Uploads and artwork change what everyone sees: admin accounts only (the upload list too).
// The sign-in cookie rides along on a sibling site's POST (SameSite=Lax), so another site's Origin is refused first.
expressApp.use("/api/uploads", sameOriginWrites(), adminOnly({ reads: true }), uploadsRouter());
// Item settings changed from an admin device (a console the admin allowed); everyone else gets 403.
// Not behind adminOnly: console lanes are exactly what it serves.
expressApp.use("/api/admin/items", sameOriginWrites(), adminItemsRouter());
// 잘 돼요 / 안 돼요 on homebrew, retro games, patches and saves: signed-in accounts and approved consoles.
expressApp.use("/api/votes", sameOriginWrites(), votesRouter());
// prod.keys sealed from an admin device, same lane.
// The temporary share inbox: files, a memo and links from people signed in on the web page.
expressApp.use("/api/inbox", inboxRouter());
// The AI chat for people signed in on the web page: their own conversations and a narrow set of tools.
expressApp.use("/api/chat", sameOriginWrites());
expressApp.use(userChatRouter());
// Authenticated title-artwork overrides; pictures are not library uploads, so the upload setting does not hold them.
expressApp.use("/api/art", sameOriginWrites(), adminOnly(), artRouter());
// Songs and .foil apps for the ESP32 consoles, put up from the web page: admin accounts, reads too.
expressApp.use("/api/esp32", sameOriginWrites(), adminOnly({ reads: true }), esp32SiteRouter());

// Canonical library protocol. Legacy paths below share these exact handlers during migration.
expressApp.get("/api/library/icon/:titleId", iconRoute);
expressApp.get("/api/library/banner/:titleId", bannerRoute);
expressApp.get("/api/library/screenshot/:titleId/:idx", screenshotRoute);
expressApp.get("/api/library/sections", sectionsRoute);
expressApp.get("/api/library/info", libraryInfoRoute);
// What was added lately, for the bell on the web page (meta/added-log.js).
expressApp.get("/api/library/added", addedRoute);
// The download options of up to 200 files at once, asked just before an install (plugins/variants.js).
expressApp.post("/api/library/variants", sameOriginWrites(), ...libraryVariants({ root: romsDirPath, variants: pluginVariants }));
// A plugin's own addresses, as its manifest declares them (plugins/routes.js). The server's auth runs ahead of it.
expressApp.use("/api/plugins", sameOriginWrites(), pluginRouter());
expressApp.get("/games.json", catalogJsonRoute);

// Web-only: auxiliary files (mods/patches/zips) in a title's folder, which a
// console does not install but the web page can list + download.
expressApp.get("/api/title/:baseTitleId/extras", extrasRoute);

// Download records (helpers/transfer-log.js): the download routes and, below, the games folder.
expressApp.use(Object.keys(downloadRouters), trackTransfers({ match: (p) => laneOf(p) === "route" }));

// User patches (mods, cheats) a client installs onto the SD card itself.
expressApp.use("/api/patches", downloadRouters["/api/patches"]);
// Homebrew (.nro apps): hand-placed ones and the latest GitHub releases.
expressApp.use("/api/homebrew", downloadRouters["/api/homebrew"]);
// PS Vita games: plain files in the vita folder, a Vita's and the web page's (off until COOK_VITA_DIR exists).
expressApp.use("/api/vita/library", downloadRouters["/api/vita/library"]);
// Firmware releases followed from GitHub (off until the firmwareRepo setting names one).
expressApp.use("/api/firmware", firmwareRouter());

// Save files the library hands out (off until COOK_SAVES_DIR exists).
expressApp.use("/api/saves", downloadRouters["/api/saves"]);
expressApp.use("/api/client", downloadRouters["/api/client"]);

// Retro games, bezels and the RetroArch base pack (off until COOK_RETRO_DIR exists).
expressApp.use("/api/retro", downloadRouters["/api/retro"]);

// Dropbox save sync: sign-in sessions for the client app (COOK_DROPBOX_APP_KEY).
expressApp.use(BRIDGE_PATH, dropboxSessionsRouter());

// On-demand rich metadata (description, publisher, screenshots, …) for one
// title. Surfaces titledb detail the library response intentionally omits — the
// dashboard modal and the remote client's detail panel both read this.
expressApp.get("/api/title/:baseTitleId", titleDetailRoute);
// Game trailers from IGDB: the web's detail as an admin sees it, never a console.
expressApp.use("/api/videos", adminOnly({ reads: true }), videosRouter());

expressApp.get("/api/client-config", clientConfigRoute);

// Device approval for signed-in users: the console's QR opens here (COOK_DEVICE_PAIRING).
expressApp.use("/pair", devicePairRouter());
// A console reads and acks the downloads queued for it (routes/device-sends.js).
expressApp.use("/api/device/sends", consoleSendsRouter());
expressApp.use("/api/device/wishlist", consoleWishlistRouter());
// One read-only question from a paired console to the chat, as its owner (routes/device-chat.js).
expressApp.use("/api/device/chat", deviceChatRouter());
// Microphone speech-to-text from a paired console (routes/device-speech.js).
expressApp.use("/api/device/speech", deviceSpeechRouter());
// An answer read out loud on a paired console (routes/device-voice.js).
expressApp.use("/api/device/voice", deviceVoiceRouter());
// A console's own backups, for its account (off until COOK_BACKUPS_DIR exists).
expressApp.use("/api/backups", backupsRouter());

// 2FA-gated operator dashboard (behind the web sign-in). 404s when
// COOK_ADMIN_TOTP_SECRET is unset.
expressApp.use("/admin", adminPageRouter());

// MCP for AI agents, automation tokens only (src/mcp/route.js).
for (const method of ["post", "get", "delete"]) expressApp[method]("/mcp", ...mcpRoute());

// The web page.
expressApp.get("/", landingRoute);

// Lock game downloads to approved devices when pairing is the SOLE lane
// (COOK_DEVICE_PAIRING on + no accounts). No-op otherwise: authGuard already
// gates this when accounts exist.
expressApp.use(deviceContentGuard());

// File downloads from the games folder, a Switch console's like the rest of its library. Game files are read
// in large pieces (helpers/file-send.js).
// Nothing inside a dot-folder (the NSZ work folder, .git, ...) is served, encoded or not.
expressApp.use(switchOnly());
expressApp.use(hiddenPaths());
expressApp.use(trackTransfers({ match: (p) => !p.endsWith("/") }));
expressApp.use(largeFiles(romsDirPath, GAME_FILE_RE));
expressApp.use(express.static(romsDirPath, { dotfiles: "ignore", setHeaders: asDownload }));

expressApp.use(notFound());

// Errors any handler passed on: their status, a short reason, and the details in
// the server log only. Express's own page shows the stack and this machine's
// paths whenever NODE_ENV is not production (anything run outside Docker).
expressApp.use((err, req, res, next) => {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) debug.error("request %s %s failed: %s", req.method, pathForLog(req), err?.stack ?? err);
  if (res.headersSent) return res.destroy();
  res.status(status).type("text/plain").send(status >= 500 ? "Internal Server Error\n" : `${http.STATUS_CODES[status] ?? "Error"}\n`);
});

// ── lifecycle ───────────────────────────────────────────────────────────
const server = expressApp.listen(appPort, onListening(appPort));
// Presses on the approval alerts' buttons, while Telegram is set up and buttons are on.
telegramUpdates.watch();

// Disable Nagle on accepted sockets. Our hot responses are single Buffers
// (pre-built library body, encoded landing HTML, single small image variants);
// Nagle's 40 ms coalescing delay only delays the inevitable last segment.
// At LAN distances this is the difference between a snappy dashboard and
// a perceptibly laggy one.
server.on("connection", (socket) => socket.setNoDelay(true));

transferLog
  .load()
  .catch((err) => debug.error("transfers load failed:", err.message));

// Without its state (approved consoles, lockouts) the server must not serve: it would let
// the next save write an empty state over the one it could not read.
securityStore.load().then(() => {
  // An account taken out of COOK_AUTH_USERS (or its Google sign-in) leaves no sign-in addresses behind.
  const known = (owner) => (owner.startsWith("google:")
    ? googleAccounts.list().some((a) => `google:${a.sub}` === owner)
    : users.list().some((u) => u.name === owner));
  const n = securityStore.forgetLoginsBut(known);
  if (n) debug.log("security: dropped the sign-in history of %d removed accounts", n);
}, (err) => {
  debug.error("security store load failed, stopping: %s", err.message);
  process.exit(1);
});

bootstrapTitledb()
  .catch((err) => debug.error("titledb bootstrap failed:", err.message))
  // Once the titledb store has (re)loaded, surface the name-source verdict in
  // the boot log so a deployment with no titledb + no keys screams instead of
  // silently serving filename garbage. WARN (err namespace) when filename-only.
  .finally(() => {
    import("./meta/name-health.js")
      .then((nh) => nh.logNameHealth())
      .catch((err) => debug.error("name-health boot log failed:", err.message));
    // Art an older server kept in custom-art/ moves into the game folders, named after the game: once titledb names them.
    customArt
      .migrate()
      .then(({ moved }) => { if (moved) libraryCache.invalidate(); })
      .catch((err) => debug.error("custom-art migration failed:", err.message));
  });

// Variants an older server drew next to the cached eShop and game-file pictures; they live in thumbs/ now.
removeOldVariants().catch((err) => debug.error("image cache: removing old variants failed:", err.message));

libraryCache.init().catch((err) =>
  debug.error("library cache init failed:", err.message)
);

// User patches: scanned now and every minute; a change recomposes the patch counts.
userPatches.start({ onChange: () => libraryCache.invalidate() });
// Homebrew repositories: checked now, then each at most once per COOK_HOMEBREW_CHECK_HOURS.
startHomebrew();
// The Vita library: read now, then the CRC of each file once, one at a time.
startVitaLibrary();
// Firmware releases: the list read a few seconds after start, then every firmwareHours (nothing while no source is set).
startFirmware();
// The direct address: checked now, then while requests come in; a change is only told (log, Telegram).
// The start alert waits for that first check (at most CHECK_TIMEOUT_MS) and says how it went.
directHealth
  .start()
  .catch(() => {})
  .then(() => alert("server", (t) => [t("serverStarted"), directHealth.startLine(t)].filter(Boolean).join(t("gap"))));
// Every six hours, a summary of failed sign-ins and lockouts, when there were any.
securityWatch.start();
// Review scores from Steam (and IGDB with keys), collected in paced batches; new ones recompose the list.
ratingSync.start({ onChange: () => libraryCache.invalidate() });
// Pictures a game's files lack are fetched in the background from titledb, else a metadata plugin (meta/art-filler.js).
artFiller().start();

// The retro folder's old .trash entries move into the shared trash (a rename in the same folder), and what a stop left behind is cleaned up.
trashService.tidy().catch((err) => debug.error("trash: start tidy failed: %s", err.message));
// The NSZ conversion queue: empties its work folder, resumes a run left going, follows the library.
startNszQueue();
// The file check: signatures of every game file, the whole-file hash of new ones; it only informs.
startVerifyQueue();
// The "new game" alert: what appears in the library after its first look.
startAddedWatch();
// The drop box (helpers/storage-layout.js): sorted into the library every minute.
defaultOrganizer.start();
// Consoles' backups: uploads left a day, removed versions past a month and unused bodies go, hourly.
setInterval(() => sweepBackups().catch((err) => debug.error("backups: sweep failed: %s", err.message)), 3600_000).unref();

// The saves folder holds tens of thousands of files: read it once now, not on the first request.
if (savesEnabled()) {
  savesCatalog().warm();
  watchSaves();
  folderSync.start();
  backups.start();
}

// The game folders (names, text, pictures) read now, then one again whenever
// the watch sees it change, kept in memory so the image routes and lists never
// wait on the disk. A change found there (a picture or a game.json edited by
// hand) builds the lists again.
gameMeta.start({ onChange: () => libraryCache.invalidate({ rename: true }) });

// Which auth lanes are live, and does that combination lock out a client the
// operator expects to work? Printed unconditionally — a silent misconfiguration
// here is exactly what makes downloads "fail with no error".
logConfigHealth();
// Made on the first start, so the id exists before any client asks for it.
serverId();

// The compose file used to keep retro ROMs in data/retro; it now mounts its own folder.
const oldRetro = oldRetroLeftBehind(dataDir, retroDir);
if (oldRetro) debug.error("retro: %s has files but %s is empty; move them over (compose now mounts its own retro folder)", oldRetro, retroDir);

// Admin 2FA: validate the secret and surface the enrollment URI in the logs so
// the operator can add it to an authenticator without shell-diving.
if (needsSetup()) {
  // Printed unconditionally: only someone who can read this log may claim the server.
  process.stdout.write(
    `[oc-cookingfoil] No accounts yet. Open /setup in a browser and enter this setup code: ${setupCode()}\n` +
    `[oc-cookingfoil] (it changes on every start)\n`
  );
}
if (adminTotpEnabled()) {
  adminSelfTest().then(async (ok) => {
    if (!ok) {
      debug.error("admin 2fa: the TOTP secret is not valid base32 — /admin cannot verify codes");
      return;
    }
    if (adminEnrolled()) {
      debug.log("admin 2fa: enrolled (%s secret)", adminSecretSource());
      return;
    }
    // /setup registers a fresh secret; this one would only confuse.
    if (needsSetup()) return;
    // Older versions printed the otpauth:// URI here; a secret that may sit in a log is replaced.
    if (rotateUnenrolledSecret()) debug.log("admin 2fa: replaced the unenrolled secret that older versions logged");
    // The secret itself never goes to the log: it is shown only on the admin page.
    process.stdout.write(
      `[oc-cookingfoil] /admin 2FA not enrolled yet. Register an authenticator in the admin page's settings tab\n` +
      `[oc-cookingfoil] (or open /admin from your local network before the first sign-in)\n`
    );
  });
}

// Realtime push channel for the dashboard. Mounted on the same HTTP
// server so it shares port + auth context with the rest of the API.
const wsHandle = attachWs(server);

// Plugins start after the server is listening and in the background: none of them can delay or stop it.
startPlugins();

// Safe restart on SIGTERM/SIGINT (docker stop, compose up) and from the admin
// page: stop taking new requests, tell the dashboards, let running downloads
// finish up to the grace limit, then flush the security state and exit. The
// container's restart policy starts it again. A second signal exits at once;
// a signal during a drain the admin page started joins that drain instead.
const restartOptions = (exitCode) => ({
  server,
  exitCode,
  announce: (notice) => wsHandle.broadcast({ type: "restarting", ...notice }),
  cleanup: async () => {
    try { wsHandle.close(); } catch {}
    // A running conversion is stopped and waits again after the restart.
    await nszQueue.shutdown().catch(() => {});
    await verifyQueue.shutdown().catch(() => {});
    telegramUpdates.stop().catch(() => {});
    await pluginRegistry().stopAll().catch(() => {});
    await transferLog.shutdown().catch(() => {});
    await securityStore.shutdown().catch(() => {});
  },
  log: debug.log,
});
// From the admin page: exit non-zero (75) so Restart=on-failure supervisors start it again too.
drainer.onRestartRequest(() => drainer.shutdown(restartOptions(RESTART_EXIT_CODE)));
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => drainer.signal(sig, {
    ...restartOptions(0),
    force: () => (nszQueue.killNow(), securityStore.shutdown()).catch(() => {}).finally(() => process.exit(0)),
  }));
}

export default server;
