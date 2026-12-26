/**
 * The NSZ conversion queue (meta/nsz-queue.js) as tools: what waits, runs and failed, starting and
 * pausing it, and what it keeps. The queue's rows are worded for the admin page's language; a tool
 * gets them in English.
 *
 * Two actions move the originals kept after a conversion to the games trash and drop their rows:
 * nsz_purge_kept, whose route refuses tokens (served by MCP alone, behind its preview), and
 * nsz_clear_finished. trash_restore brings an original back until the trash is emptied.
 */
import { defineCapability } from "./define.js";
import { arr, bool, int, nullable, num, obj, oneOf, str } from "./shape.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const queue = async () => (await import("../meta/nsz-service.js")).default;
const english = async (rows) => (Array.isArray(rows) ? rows.map((await import("../meta/nsz-queue.js")).inLang("en")) : rows);
const CHANGES = str("what approving would do, in one line");
const ID_RE = /^[0-9a-f]{12}$/;
const ROW = { type: "object", description: "a queue row: id (12 hex digits), rel (path in the games folder), state (waiting, busy, running, done, failed, skipped), size in bytes, and its progress or error" };
const COUNTS = obj({ status: oneOf(["off", "running", "paused", "idle"]), totals: { type: "object", description: "rows by state" } });

async function enabledQueue() {
  const q = await queue();
  if (!q.view({ limit: 1 }).enabled) throw fail(409, "NSZ conversion is switched off; settings_get lists the nsz settings and settings_set switches it on");
  return q;
}
const counts = (q) => {
  const { status, totals } = q.view({ limit: 1 });
  return { status, totals };
};

export const nszCapabilities = [
  defineCapability({
    id: "nsz_status",
    area: "nsz",
    title: "Show the NSZ conversion queue",
    description: "The NSZ conversion queue: whether it runs, what it waits for, the files converting now, a page of its rows and the last failures. Read before starting or clearing.",
    input: {
      type: "object",
      properties: {
        filter: { type: "string", enum: ["all", "waiting", "running", "done", "failed"], description: "Which rows to page through; all when left out. failed includes the skipped ones" },
        offset: { type: "integer", description: "How many rows to skip, for the next page of a long queue; 0 when left out" },
        limit: { type: "integer", description: "How many rows to return, 1 to 200; 20 when left out, to keep the answer short" },
      },
    },
    output: obj({
      enabled: bool("the conversion is switched on in the settings"),
      running: bool(),
      status: oneOf(["off", "running", "paused", "idle"]),
      autoQueue: bool("new library files are queued by themselves"),
      pausedReason: nullable(str()),
      kept: { type: "object", description: "originals kept after a conversion: count, bytes, capBytes, keepHours and when the next is dropped" },
      tool: bool("the nsz program is installed"),
      totals: { type: "object", description: "rows by state, and bytes saved so far" },
      active: arr(ROW, "converting now, with progress"),
      items: arr(ROW, "the page asked for"),
      total: int("rows matching the filter"),
      offset: int(),
      limit: int(),
      failures: arr({ type: "object", description: "one of the last ten failures: the file, when and why" }, "newest first"),
    }, { optional: ["pausedReason"] }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/nsz" },
    handler: async (_ctx, input = {}) => {
      const v = (await queue()).view({ filter: String(input.filter ?? "all"), offset: input.offset, limit: input.limit ?? 20 });
      return { ...v, items: await english(v.items), active: await english(v.active), failures: await english(v.failures) };
    },
  }),
  defineCapability({
    id: "nsz_log",
    area: "nsz",
    title: "Read the NSZ conversion log",
    description: "Finished conversions, newest first: the file, the bytes before and after, how long it took, or why it failed. Takes a word to search file names by.",
    input: {
      type: "object",
      properties: {
        q: { type: "string", description: "Part of a file name to search the log by; leave out for every entry" },
        offset: { type: "integer", description: "How many entries to skip, for the next page; 0 when left out" },
        limit: { type: "integer", description: "How many entries to return; 20 when left out, to keep the answer short" },
      },
    },
    output: obj({ items: arr({ type: "object", description: "one finished conversion: the file, at, result, bytes in and out, error" }, "newest first"), total: int() }, { optional: ["total"] }),
    safety: "read",
    http: { method: "GET", path: "/admin/api/nsz/log" },
    handler: async (_ctx, input = {}) => {
      const page = (await queue()).logPage({ offset: input.offset, limit: input.limit ?? 20, q: String(input.q ?? "").slice(0, 200) });
      return { ...page, items: await english(page.items) };
    },
  }),
  defineCapability({
    id: "nsz_scan",
    area: "nsz",
    title: "Queue every game file for NSZ",
    description: "Reads the games folder and queues each file the settings allow. With start it also starts the queue, the admin page's convert all. A scan alone converts nothing.",
    input: { type: "object", properties: { start: { type: "boolean", description: "true also starts the queue after the scan; leave out to only queue the files" } } },
    output: obj({ ok: bool(), added: int("files newly queued") }, { optional: ["added"], description: "also what the scan counted" }),
    preview: async (_ctx, input = {}) => {
      const q = input.start ? await enabledQueue() : await queue();
      const { files, bytes } = await q.preview();
      return { files, bytes, start: input.start === true, changes: input.start ? "Queues these files and starts converting them. Each original is replaced once its NSZ is verified." : "Queues these files. They convert at once if the queue is running, else when it is started." };
    },
    previewOutput: obj({ files: int("files the settings allow that are not converted yet"), bytes: int(), start: bool(), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/nsz/scan" },
    also: ["POST /admin/api/nsz/convert-all", "GET /admin/api/nsz/preview"],
    handler: async (_ctx, input = {}) => {
      const q = input.start ? await enabledQueue() : await queue();
      const r = await q.scan();
      if (input.start) q.start();
      return { ok: true, ...r };
    },
  }),
  defineCapability({
    id: "nsz_run",
    area: "nsz",
    title: "Start or pause the NSZ queue",
    description: "Starts the queue, pauses it, or runs only the rows in one state. A pause lets the file in hand stop at a safe point; a start goes on from where it was.",
    input: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["start", "pause", "waiting", "failed"], description: "start or pause the whole queue, or run only its waiting rows, or try its failed rows again" },
      },
      required: ["op"],
    },
    output: obj({ ok: bool(), count: int("rows set to run, for waiting and failed") }, { optional: ["count"] }),
    preview: async (_ctx, { op }) => {
      const q = op === "pause" ? await queue() : await enabledQueue();
      const says = { start: "Starts converting the waiting rows, one after another.", pause: "Pauses the queue; the file in hand stops at its next safe point.", waiting: "Runs only the rows that wait now, then stops.", failed: "Tries the failed and skipped rows again, then stops." };
      return { ...counts(q), changes: says[op] };
    },
    previewOutput: obj({ ...COUNTS.properties, changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/nsz/start" },
    also: ["POST /admin/api/nsz/pause", "POST /admin/api/nsz/run-filter"],
    handler: async (_ctx, { op }) => {
      if (op === "pause") {
        await (await queue()).pause();
        return { ok: true };
      }
      const q = await enabledQueue();
      if (op === "start") {
        q.start();
        return { ok: true };
      }
      const n = q.runFilter(op);
      if (!n) throw fail(400, `no row is ${op}; nsz_status shows the queue`);
      return { ok: true, count: n };
    },
  }),
  defineCapability({
    id: "nsz_run_files",
    area: "nsz",
    title: "Convert chosen files to NSZ",
    description: "Queues the named game files and converts only those, ahead of the rest. For one game the admin asks to convert now; nsz_scan takes the whole library.",
    input: {
      type: "object",
      properties: { rels: { type: "array", items: { type: "string" }, description: "Paths in the games folder as files_list shows them, such as Game/Game [id][v0].nsp; 1 to 1000" } },
      required: ["rels"],
    },
    output: obj({ ok: bool(), count: int("files set to convert") }),
    preview: async (_ctx, { rels }) => {
      if (!(await import("../routes/admin/nsz-api.js")).relList(rels)) throw fail(400, "rels is a list of 1 to 1000 paths in the games folder");
      await enabledQueue();
      return { rels, changes: "Queues these files and converts them now. Each original is replaced once its NSZ is verified; a file the settings leave out is skipped." };
    },
    previewOutput: obj({ rels: arr(str()), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/nsz/run-selected" },
    handler: async (_ctx, { rels }) => {
      if (!(await import("../routes/admin/nsz-api.js")).relList(rels)) throw fail(400, "rels is a list of 1 to 1000 paths in the games folder");
      const n = await (await enabledQueue()).runFiles(rels);
      if (!n) throw fail(400, "none of these files can be converted; nsz_status shows why a row was skipped");
      return { ok: true, count: n };
    },
  }),
  defineCapability({
    id: "nsz_item",
    area: "nsz",
    title: "Move, retry or drop one NSZ row",
    description: "One row of the queue: move it to the top, try it again after a failure, or take it off the queue. Taking a row off stops its conversion and trashes its kept original.",
    input: {
      type: "object",
      properties: {
        id: { type: "string", description: "The row's id from nsz_status, 12 hex digits; retry also takes all, for every failed row" },
        op: { type: "string", enum: ["top", "retry", "remove"], description: "top converts it next, retry queues a failed row again, remove takes it off the queue" },
      },
      required: ["id", "op"],
    },
    output: obj({ ok: bool() }),
    preview: async (_ctx, { id, op }) => {
      const q = await queue();
      if (id === "all" && op === "retry") return { row: null, changes: "Queues every failed row again." };
      const row = ID_RE.test(String(id)) ? q.find(id) : null;
      if (!row) throw fail(404, `no row ${id}; nsz_status lists them`);
      const says = { top: "Moves it to the top; it converts next.", retry: "Queues it again.", remove: "Takes it off the queue: a conversion under way stops, and an original kept for it moves to the trash. The file in the library stays." };
      return { row: (await english([row]))[0], changes: says[op] };
    },
    previewOutput: obj({ row: nullable(ROW), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/nsz/items/:id/retry" },
    also: ["POST /admin/api/nsz/items/:id/top", "DELETE /admin/api/nsz/items/:id"],
    handler: async (_ctx, { id, op }) => {
      const q = await queue();
      const all = id === "all";
      if (!all && !ID_RE.test(String(id))) throw fail(404, `no row ${id}; nsz_status lists them`);
      const done = op === "retry" ? q.retry(id) > 0 || all : !all && (op === "top" ? q.moveTop(id) : q.remove(id));
      if (!(await done)) throw fail(404, `no row ${id} to ${op}; nsz_status lists them`);
      return { ok: true };
    },
  }),
  defineCapability({
    id: "nsz_clear_finished",
    area: "nsz",
    title: "Clear finished NSZ rows",
    description: "Takes the done and skipped rows off the queue. A done row's kept original moves to the trash with it; the converted file stays in the library.",
    input: { type: "object", properties: {} },
    output: obj({ ok: bool(), removed: int("rows taken off") }),
    preview: async () => {
      const v = (await queue()).view({ filter: "done", limit: 1 });
      return { rows: v.total, kept: { count: v.kept.count, bytes: v.kept.bytes }, changes: "Takes the done and skipped rows off the queue and moves the originals kept for them to the trash." };
    },
    previewOutput: obj({ rows: int("done rows"), kept: obj({ count: int("kept originals"), bytes: int() }), changes: CHANGES }),
    safety: "write",
    http: { method: "POST", path: "/admin/api/nsz/clear-finished" },
    handler: async () => ({ ok: true, removed: await (await queue()).clearFinished() }),
  }),
  defineCapability({
    id: "nsz_purge_kept",
    area: "nsz",
    title: "Trash the kept originals",
    description: "Moves every original the queue kept after a verified conversion to the trash and drops its row. The converted files stay; trash_empty then frees the space.",
    input: { type: "object", properties: {} },
    output: obj({ ok: bool(), removed: int("originals moved to the trash"), bytes: num("their bytes") }),
    preview: async () => {
      const { kept } = (await queue()).view({ limit: 1 });
      return { count: kept.count, bytes: kept.bytes, changes: "Moves these kept originals to the trash and drops their rows. trash_restore brings one back until the trash is emptied." };
    },
    previewOutput: obj({ count: int("kept originals"), bytes: int(), changes: CHANGES }),
    safety: "write",
    mcp: true,
    http: { method: "POST", path: "/admin/api/nsz/purge-kept" },
    handler: async () => ({ ok: true, ...(await (await queue()).purgeKept()) }),
  }),
];
