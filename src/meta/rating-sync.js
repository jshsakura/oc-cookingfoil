/**
 * Review scores collected by CookingFoil itself, so every game in the library gets one without anything set up by hand:
 *
 *   Steam  storesearch by English name → appreviews summary  (no key needed)
 *   IGDB   games search on Switch (platform 130)            (COOK_IGDB_CLIENT_ID/SECRET)
 *
 * A game is matched by name only when the best candidate is nearly the same
 * title (similarity ≥ 0.9 after normalizing), so a wrong game never lends its
 * score. Results, including "not found", are kept in titledb/ratings-own.json
 * and served from there. Games never looked up go first, in small paced batches
 * every ten minutes. Kept results are only refreshed, four batches a day: a found
 * score after a month (reviews move slowly), a miss after a month too.
 * A provider that turns us away (429, 403, a web page instead of JSON) is left
 * alone for six hours, and no game is marked as failed for it.
 *
 * The IGDB query also brings the game's trailers (igdb-videos.js), kept as
 * `videos` on its IGDB entry for the web's admin view; a record saved before
 * that gets them at its next scheduled re-read.
 */
import fs from "fs";
import path from "path";
import debug from "../debug.js";
import { titledbCacheDir, ratingSync } from "../helpers/envs.js";
import * as igdb from "./igdb-client.js";
import * as activity from "../tasks/activity.js";
import { VIDEO_FIELDS, videosOf } from "./igdb-videos.js";
import { activityText } from "./meta-messages.js";

const STORE_FILE = "ratings-own.json";
const STORE_VERSION = 1;
const MATCH_MIN = 0.9;
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const FAIL_WAIT_MS = 24 * 60 * 60 * 1000;
const REFRESH_EVERY_MS = 6 * 60 * 60 * 1000;
const BLOCKED_MS = 6 * 60 * 60 * 1000;
const BATCH = 40;
const LOOP_MS = 10 * 60 * 1000;
const FIRST_RUN_MS = 2 * 60 * 1000;
const PAUSE_MS = 500;
const TIMEOUT_MS = 15_000;
const STEAM_SEARCH = "https://store.steampowered.com/api/storesearch";
const STEAM_REVIEWS = "https://store.steampowered.com/appreviews";
const PLATFORM_ID = 130;
// A provider counts only with a confident match and enough votes; Steam wins, then IGDB.
const MIN_CONFIDENCE = 0.9;
const MIN_VOTES = { steam: 100, igdb: 15 };
const PROVIDER_ORDER = ["steam", "igdb"];
// Steam's review summary wording, as the keys SCORE_LABELS uses.
const STEAM_LABELS = new Set([
  "Overwhelmingly Positive", "Very Positive", "Positive", "Mostly Positive", "Mixed",
  "Mostly Negative", "Negative", "Very Negative", "Overwhelmingly Negative",
]);
// Words that name an edition or a platform, not the game.
const EDITION_RE = /\b(nintendo switch( 2)?( edition)?|switch( 2)? edition|for nintendo switch|deluxe|definitive|complete|remastered|remaster|hd|edition|goty|game of the year|digital|standard|bundle)\b/g;

const ROMAN = { ii: "2", iii: "3", iv: "4", vi: "6", vii: "7", viii: "8", ix: "9" };

let titles = {};          // TID → { steam?, igdb? }, each { at, percent, count, label?, confidence, id, name, videos? } or { at, miss: true, videos? }
let wanted = new Map();   // TID → { names: [English names], year }
let running = null;
let refreshedAt = 0;        // when kept results were last refreshed
let blockedUntil = {};      // provider → time before which it is not asked
let onChangeFn = null;

/** Lower-case Latin title without bracketed tags, marks or edition words. Pure. */
export function normalizeName(name) {
  return String(name ?? "")
    .replace(/[™®©]/g, "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[([{【〈《][^)\]}】〉》]*[)\]}】〉》]/g, " ")
    .replace(/[:\-–—_.,!?'’"&/+]/g, " ")
    .replace(EDITION_RE, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // "II" and "2" are the same sequel; lone I, V and X are too often just letters
    .split(" ").map((w) => ROMAN[w] ?? w).join(" ");
}

function longestCommon(a, b) {
  let best = { i: 0, j: 0, len: 0 };
  const prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const keep = prev[j];
      prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : 0;
      if (prev[j] > best.len) best = { i: i - prev[j], j: j - prev[j], len: prev[j] };
      diag = keep;
    }
  }
  return best;
}

function matches(a, b) {
  if (!a.length || !b.length) return 0;
  const m = longestCommon(a, b);
  if (!m.len) return 0;
  return m.len + matches(a.slice(0, m.i), b.slice(0, m.j)) + matches(a.slice(m.i + m.len), b.slice(m.j + m.len));
}

// The numbers in a title ("2", "II" is already "2", "2077"): a sequel differs
// from its original by little more than these, so they must agree exactly.
function numerals(normalized) {
  return normalized.split(" ").filter((w) => /^\d+$/.test(w)).map(Number).sort().join(",");
}

/** Ratcliff/Obershelp similarity of two normalized names, 0..1 (Python's difflib ratio). Pure. */
export function similarity(a, b) {
  const x = normalizeName(a), y = normalizeName(b);
  if (!x || !y) return 0;
  if (numerals(x) !== numerals(y)) return 0;
  return (2 * matches(x, y)) / (x.length + y.length);
}

/** The candidate whose name is closest to one of `names`, with its score. Pure. */
export function bestMatch(names, candidates, nameOf = (c) => c.name) {
  let best = null;
  for (const c of candidates ?? []) {
    for (const n of names) {
      const score = similarity(n, nameOf(c));
      if (!best || score > best.confidence) best = { item: c, confidence: score };
    }
  }
  return best;
}

async function getJson(fetchImpl, url, init = {}) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const host = new URL(url).host;
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} from ${host}`), { blocked: res.status === 429 || res.status === 403 });
  try {
    return await res.json();
  } catch (err) {
    // Steam answers 200 with a web page while it is down for maintenance or has had enough of us.
    if (err instanceof SyntaxError) throw Object.assign(new Error(`a page instead of JSON from ${host}`), { blocked: true });
    throw err;
  }
}

/** Steam's review summary for a game, or { miss } when no near-exact store match exists. */
export async function steamRating(names, { fetchImpl = fetch } = {}) {
  const candidates = [];
  for (const term of names.slice(0, 2)) {
    const url = `${STEAM_SEARCH}?term=${encodeURIComponent(term)}&l=english&cc=us`;
    const body = await getJson(fetchImpl, url);
    candidates.push(...(body?.items ?? []).slice(0, 5));
  }
  const best = bestMatch(names, candidates);
  if (!best || best.confidence < MATCH_MIN) return { miss: true };
  const url = `${STEAM_REVIEWS}/${best.item.id}?json=1&language=all&purchase_type=all&filter=summary&num_per_page=0`;
  const summary = (await getJson(fetchImpl, url))?.query_summary;
  const total = Number(summary?.total_reviews);
  if (!Number.isInteger(total) || total <= 0) return { miss: true };
  const out = {
    id: best.item.id, name: best.item.name, confidence: Math.round(best.confidence * 1000) / 1000,
    percent: Math.round((Number(summary.total_positive) / total) * 10000) / 100, count: total,
  };
  if (STEAM_LABELS.has(summary.review_score_desc)) out.label = summary.review_score_desc;
  return out;
}

/**
 * IGDB's rating for this platform's release, or { miss }, with the game's trailers
 * as `videos` when it has any (a matched game without a rating keeps them too).
 * Only when keys are set.
 */
export async function igdbRating(names, year, { fetchImpl = fetch } = {}) {
  const term = names[0].replace(/"/g, "");
  const body = `search "${term}"; fields id,name,first_release_date,total_rating,total_rating_count,${VIDEO_FIELDS}; where platforms = (${PLATFORM_ID}); limit 5;`;
  const games = await igdb.query("games", body, { fetchImpl });
  const best = bestMatch(names, games);
  if (!best || best.confidence < MATCH_MIN) return { miss: true };
  const g = best.item;
  const released = g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() : null;
  // A same-named game from another era is a different game.
  if (year && released && Math.abs(year - released) >= 4) return { miss: true };
  const videos = videosOf(g.videos);
  const withVideos = videos ? { videos } : {};
  if (!Number.isFinite(g.total_rating) || !g.total_rating_count) return { miss: true, ...withVideos };
  return {
    id: g.id, name: g.name, confidence: Math.round(best.confidence * 1000) / 1000,
    percent: Math.round(g.total_rating * 100) / 100, count: g.total_rating_count, ...withVideos,
  };
}

// A failed lookup waits a day, then a week, then the miss wait.
const failWait = (fails) => Math.min(FAIL_WAIT_MS * 7 ** (Math.max(fails, 1) - 1), MISS_TTL_MS);

const due = (entry, now) => {
  if (!entry) return true;
  if (entry.failAt && now - entry.failAt < failWait(entry.fails)) return false;
  return !entry.at || now - entry.at >= (entry.miss ? MISS_TTL_MS : HIT_TTL_MS);
};

/** Titles that need a lookup now: never looked up first, then the oldest. Without `refresh`, only those with no result yet. Pure. */
export function dueTitles(wantedMap, store, now = Date.now(), { providers = ["steam"], limit = BATCH, refresh = true } = {}) {
  const list = [];
  for (const [tid, info] of wantedMap) {
    if (!info.names.length) continue;
    const entry = store[tid] ?? {};
    const stale = providers.filter((p) => due(entry[p], now) && (refresh || !entry[p]?.at));
    if (!stale.length) continue;
    const oldest = Math.min(...stale.map((p) => entry[p]?.at ?? 0));
    list.push({ tid, providers: stale, oldest });
  }
  return list.sort((a, b) => a.oldest - b.oldest).slice(0, limit);
}

/** The score the ratings support under the vote floors, or null. Pure. */
function pickScore(byProvider) {
  for (const source of PROVIDER_ORDER) {
    const r = byProvider[source];
    const percent = Number(r?.percent);
    const count = Number(r?.count);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) continue;
    if (!Number.isInteger(count) || count < MIN_VOTES[source]) continue;
    if (!(Number(r?.confidence) >= MIN_CONFIDENCE)) continue;
    const out = { score: Math.round(percent), count, source };
    if (source === "steam" && STEAM_LABELS.has(r.label)) out.label = r.label;
    return out;
  }
  return null;
}

/** The score for a title from what this module collected, or null. */
export function ratingOf(titleId) {
  const entry = titles[String(titleId ?? "").toUpperCase()];
  if (!entry) return null;
  const toPick = (r) => (r && !r.miss ? { percent: r.percent, count: r.count, confidence: r.confidence, label: r.label } : null);
  return pickScore({ steam: toPick(entry.steam), igdb: toPick(entry.igdb) });
}

/** The trailers IGDB lists for a title ([{ id, name }]), or []. For the web's admin view only, never a console's reply. */
export function trailersOf(titleId) {
  return videosOf(titles[String(titleId ?? "").toUpperCase()]?.igdb?.videos) ?? [];
}

/** The library's base games and their English names; called whenever sections are composed. */
export function track(list) {
  const next = new Map();
  for (const { titleId, names, year } of list) {
    const clean = [...new Set(names.map((n) => String(n).trim()).filter((n) => normalizeName(n)))];
    next.set(String(titleId).toUpperCase(), { names: clean, year: year || null });
  }
  wanted = next;
}

function storePath() {
  return path.join(titledbCacheDir, STORE_FILE);
}

export function load() {
  try {
    const stored = JSON.parse(fs.readFileSync(storePath(), "utf8"));
    titles = stored?.version === STORE_VERSION && stored.titles ? stored.titles : {};
  } catch (err) {
    if (err.code !== "ENOENT") debug.error("rating sync: cannot read %s: %s", STORE_FILE, err.message);
    titles = {};
  }
  return Object.keys(titles).length;
}

function save() {
  try {
    fs.mkdirSync(titledbCacheDir, { recursive: true });
    fs.writeFileSync(`${storePath()}.tmp`, JSON.stringify({ version: STORE_VERSION, titles }));
    fs.renameSync(`${storePath()}.tmp`, storePath());
  } catch (err) {
    debug.error("rating sync: cannot save %s: %s", STORE_FILE, err.message);
  }
}

export function providers() {
  return igdb.configured() ? ["steam", "igdb"] : ["steam"];
}

/** One paced batch. A failed lookup keeps any score it had and waits longer before each retry. */
export async function runBatch({ fetchImpl = fetch, now = Date.now, pauseMs = PAUSE_MS } = {}) {
  if (running) return running;
  running = (async () => {
    let changed = 0, failed = 0;
    const open = providers().filter((p) => !(now() < blockedUntil[p]));
    const refresh = now() - refreshedAt >= REFRESH_EVERY_MS;
    // The list is empty until the library is read; that is no refresh.
    if (refresh && wanted.size && open.length) refreshedAt = now();
    const due = dueTitles(wanted, titles, now(), { providers: open, refresh });
    const job = due.length ? activity.begin("ratings", { title: activityText("act.ratings"), total: due.length }) : null;
    for (const [i, { tid, providers: todo }] of due.entries()) {
      if (job?.stopped) break;
      job?.step(i);
      const info = wanted.get(tid);
      for (const p of todo) {
        if (now() < blockedUntil[p]) continue;
        try {
          const result = p === "steam" ? await steamRating(info.names, { fetchImpl }) : await igdbRating(info.names, info.year, { fetchImpl });
          const before = JSON.stringify(titles[tid]?.[p] && { ...titles[tid][p], at: 0 });
          titles[tid] = { ...titles[tid], [p]: { ...result, at: now() } };
          if (before !== JSON.stringify({ ...titles[tid][p], at: 0 })) changed++;
        } catch (err) {
          if (err.blocked) {
            blockedUntil[p] = now() + BLOCKED_MS;
            debug.error("rating sync: %s: %s, not asked again for %d hours", p, err.message, BLOCKED_MS / 3_600_000);
            continue;
          }
          const prev = titles[tid]?.[p] ?? {};
          titles[tid] = { ...titles[tid], [p]: { ...prev, failAt: now(), fails: (prev.fails ?? 0) + 1 } };
          failed++;
          debug.error("rating sync: %s %s: %s", p, tid, err.message);
        }
        if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
      }
    }
    try {
      if (changed || failed) save();
    } catch (err) {
      job?.fail(err);
      throw err;
    }
    job?.done(activityText("act.changed", { n: changed }));
    return changed;
  })().finally(() => { running = null; });
  return running;
}

/** Load the saved scores and start the paced loop. `onChange` runs after a batch that changed any. */
export function start({ onChange } = {}) {
  load();
  if (!ratingSync) debug.log("rating sync: off for now; it starts when turned on from the admin page");
  onChangeFn = onChange;
  // The loop always runs and each batch checks the setting, so it can be
  // turned on and off from the admin page without a restart.
  const tick = () => (ratingSync ? runBatch() : Promise.resolve(0))
    .then((changed) => { if (changed) { debug.log("rating sync: %d scores changed", changed); onChangeFn?.(); } })
    .catch((err) => debug.error("rating sync: batch failed: %s", err.message));
  setTimeout(tick, FIRST_RUN_MS).unref();
  setInterval(tick, LOOP_MS).unref();
  debug.log("rating sync: %s, %d titles on file", providers().join(" + "), Object.keys(titles).length);
}

/** Counts for the admin page and logs. */
export function stats() {
  const out = { tracked: wanted.size, providers: providers() };
  for (const p of ["steam", "igdb"]) {
    const entries = Object.values(titles).map((t) => t[p]).filter(Boolean);
    out[p] = { found: entries.filter((e) => !e.miss).length, missing: entries.filter((e) => e.miss).length };
  }
  return out;
}

/** For tests. */
export function reset(store = {}, wantedList = []) {
  titles = store;
  wanted = new Map();
  track(wantedList);
  refreshedAt = 0;
  blockedUntil = {};
  igdb.resetToken();
}
