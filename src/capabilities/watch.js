/**
 * What the admin page shows about the server at work, as tools: downloads with their speed
 * (helpers/transfer-log.js), the logs consoles sent, the console client's release, and the log of
 * admin edits. An admin who runs the server through an agent reads these instead of the pages.
 *
 * Where a request came from is not here: tokens may not read it (TOKEN_BLOCKED_READ_RE in
 * routes/admin-page.js). A download no console or account stood behind is named by its address in
 * the transfer log; transfers_list leaves the address and the country out.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, num, obj, oneOf, str } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const CHANGES = str("what approving would do, in one line");

const TRANSFER = obj({
  id: str(),
  startedAt: num("epoch ms"),
  endedAt: nullable(num("epoch ms; null while it runs")),
  file: obj({ path: str("the file as the console asked for it"), name: str() }),
  fileSize: nullable(int("bytes of the whole file, null when no request said")),
  bytes: int("bytes sent"),
  requests: int("Range requests that made up the transfer"),
  peakConnections: int("the most requests at once"),
  route: oneOf(["tunnel", "direct", "lan", "other"], "how the console reached the server"),
  client: str("the client's name and version, empty when it sent none"),
  who: obj({ kind: str("device, account or ip"), id: str("empty for ip: an address is not named"), label: str() }),
  remote: obj({ scope: str("private or public"), country: nullable(str("always null here")) }),
  activeMs: num("time requests were in flight"),
  mbps: nullable(num("megabits a second over activeMs")),
  complete: bool("every byte of the file was sent"),
}, { optional: ["inflight"] });

/** A transfer without where it came from: an address is not named, and no row says its country. */
const withoutOrigin = (t) => ({ ...t, who: t.who.kind === "ip" ? { kind: "ip", id: "", label: "" } : t.who, remote: { scope: t.remote.scope, country: null } });
/** An edit without the console's key; its name stays. */
const withoutKey = ({ device: _device, ...edit }) => edit;

const LOG_FILE = obj({ name: str("the file, as client_log_get takes it"), size: int("bytes"), at: num("epoch ms") });

export const watchCapabilities = [
  defineCapability({
    id: "transfers_list",
    area: "admin",
    title: "List downloads and their speed",
    description: "Downloads consoles made, newest first, with bytes, megabits a second and route, those running now, and the last day in sum. Read it when someone says downloads are slow.",
    input: {
      type: "object",
      properties: {
        route: { type: "string", enum: ["tunnel", "direct", "lan", "other"], description: "Only downloads that came this way; leave out for every route" },
        limit: { type: "integer", description: "How many finished downloads to return, newest first: 1 to 500, 50 when left out" },
      },
    },
    output: obj({
      active: arr(TRANSFER, "running now"),
      recent: arr(TRANSFER, "finished, newest first"),
      total: int("finished downloads kept, on this route when one was given"),
      summary: { type: "object", description: "the last 24 hours in sum, by route: transfers, bytes and speed" },
      quietSeconds: int("a transfer counts as finished this long after its last request"),
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/transfers" },
    handler: async (_ctx, input = {}) => {
      const { default: log, ROUTES, MAX_RECENT } = await import("../helpers/transfer-log.js");
      const n = Math.trunc(Number(input.limit));
      const view = log.snapshot({ route: ROUTES.includes(input.route) ? input.route : null, limit: Number.isFinite(n) ? Math.min(MAX_RECENT, Math.max(1, n)) : 50 });
      return { ...view, active: view.active.map(withoutOrigin), recent: view.recent.map(withoutOrigin) };
    },
  }),
  defineCapability({
    id: "client_logs_list",
    area: "admin",
    title: "List the logs consoles sent",
    description: "The crash and bug report logs each console sent, newest console first, and how many bug reports each sent. client_log_get reads one.",
    input: { type: "object", properties: {} },
    output: obj({
      consoles: arr(obj({ prefix: str("the console, as client_log_get takes it"), label: nullable(str("the console's name")), files: arr(LOG_FILE, "newest first") })),
      bugReports: arr({ type: "object", description: "prefix, label, owner, count and last (epoch ms) of the bug reports a console sent" }),
    }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/client-logs" },
    handler: async () => (await import("../routes/admin/client-logs-api.js")).clientLogsView(),
  }),
  defineCapability({
    id: "client_log_get",
    area: "admin",
    title: "Read one console log",
    description: "The text of one log a console sent: its last 8,000 bytes, or 8,000 bytes from a place in it. A log is what the console client wrote before a crash or a bug report.",
    input: {
      type: "object",
      properties: {
        prefix: { type: "string", description: "The console, as client_logs_list names it: 8 hex digits, the start of its key" },
        file: { type: "string", description: "The log file's name from client_logs_list, such as 20261201-101500.txt" },
        from: { type: "integer", description: "Byte to start reading at, for the part before the end; leave out for the last 8,000 bytes" },
      },
      required: ["prefix", "file"],
    },
    output: obj({ prefix: str(), file: str(), size: int("bytes of the whole log"), from: int("the byte the text starts at"), text: str() }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/client-logs/:prefix/:file" },
    handler: async (_ctx, { prefix, file, from }) => {
      const got = await (await import("../routes/admin/client-logs-api.js")).readClientLog(prefix, file, { from: Number.isInteger(from) ? from : null, max: 8000 });
      if (got === "bad") throw fail(400, "prefix is 8 hex digits and file a name from client_logs_list");
      if (!got) throw fail(404, `no log ${file} from console ${prefix}; client_logs_list shows them`);
      return { prefix, file, size: got.size, from: got.from, text: got.bytes.toString("utf8") };
    },
  }),
  defineCapability({
    id: "client_release",
    area: "admin",
    title: "Show the console client release",
    description: "Which console client build the server offers consoles, where it came from (GitHub or the admin's upload), and what the last check for a newer one found.",
    input: { type: "object", properties: {} },
    output: obj({
      mode: nullable(str("which build is offered: the newest release or the admin's own")),
      offered: nullable({ type: "object", description: "the build consoles are offered: version, size, sha256" }),
      rejected: nullable({ type: "object", description: "a build the server turned down, and why" }),
      manual: nullable({ type: "object", description: "the admin's uploaded build" }),
      github: nullable({ type: "object", description: "the build fetched from the release page" }),
    }, { optional: ["mode", "offered", "rejected", "manual", "github"], description: "also the checker's own state: when it last looked and what it found" }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/client-release" },
    handler: async () => (await import("../routes/admin/client-release-api.js")).clientReleaseView(),
  }),
  defineCapability({
    id: "client_release_check",
    area: "admin",
    title: "Look for a newer console client",
    description: "Asks the release page for a newer console client now and fetches it when there is one. Consoles are offered it at their next start.",
    input: { type: "object", properties: {} },
    output: { type: "object", description: "client_release after the check" },
    preview: async () => {
      const now = await (await import("../routes/admin/client-release-api.js")).clientReleaseView();
      return { offered: now.offered ?? null, changes: "Asks the release page now. A newer build is fetched and offered to consoles at their next start; nothing changes when there is none." };
    },
    previewOutput: obj({ offered: nullable({ type: "object", description: "the build offered now" }), changes: CHANGES }),
    safety: "write",
    mcp: true,
    http: { method: "POST", path: "/admin/api/client-release/check" },
    handler: async () => (await import("../routes/admin/client-release-api.js")).checkClientRelease(),
  }),
  defineCapability({
    id: "admin_edits_list",
    area: "admin",
    title: "List edits to items and keys",
    description: "The log of edits to an item's fields (a game's name, a patch's text) and to the console keys file, newest first: when, what and the value before and after.",
    input: { type: "object", properties: { limit: { type: "integer", description: "How many edits to return, newest first; 50 when left out" } } },
    output: obj({ edits: arr({ type: "object", description: "one edit: at, via, deviceName, kind, id, key, before and after" }, "newest first") }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/admin-edits" },
    handler: async (_ctx, input = {}) => ({ edits: (await import("../meta/admin-edits.js")).recent(input.limit ?? 50).map(withoutKey) }),
  }),
  defineCapability({
    id: "denials_clear",
    area: "admin",
    title: "Clear the list of refused requests",
    description: "Empties the admin page's list of requests the server refused (wrong password, unknown console). Lockouts and the access rules stay as they are.",
    input: { type: "object", properties: {} },
    output: obj({ ok: bool() }),
    preview: async () => {
      const { denialsSnapshot } = await import("../security/store.js");
      return { count: denialsSnapshot({ limit: 1 }).total, changes: "Empties the list of refused requests. Nothing else changes." };
    },
    previewOutput: obj({ count: int("refusals in the list now"), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/denials/clear" },
    handler: async () => {
      (await import("../security/store.js")).clearDenials();
      return { ok: true };
    },
  }),
];
