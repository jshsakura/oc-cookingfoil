/**
 * In-memory titledb store with per-field language fallback.
 *
 * Loads every `titles.<REGION>.<lang>.json` file under data/titledb/ and
 * merges them into a single map keyed by uppercase title ID. Files are
 * applied in COOK_LANG_PRIORITY order — first defined value per field wins,
 * so a `ko` description still gets backfilled by `en` if Korean is missing
 * just that field. Implements the per-field fallback in FINDINGS §5.
 */
import { readdir } from "fs/promises";
import debug from "../debug.js";
import { titledbCacheDir, langPriority } from "../helpers/envs.js";
import { isBaseTitleId } from "./titledb-merge.js";
import { mergedRecords } from "./titledb-merged.js";
import * as gameDescriptions from "./game-descriptions.js";
import { dlcBaseTitleId } from "./filename-parser.js";

// A game folder the admin writes into is named after the game (meta/game-descriptions.js).
gameDescriptions.useNames((id) => get(id)?.name ?? null);

export { LOCALIZED_LANGS } from "./titledb-merge.js";

const state = {
  db: new Map(),
  loadedAt: null,
  regionsLoaded: [],
  // artwork URL → title id of the preferred-language release that shares it.
  // `null` marks an ambiguous key (two different titles claim the same art);
  // we keep the entry so lookups can tell "ambiguous" from "unknown" and skip
  // both. Built once at the end of load() — see buildArtIndex().
  artIndex: new Map(),
  // base title id → ids of the DLC the region files list for it.
  dlcIndex: new Map(),
  // artwork URL → every base title id using it, in any language.
  artIds: new Map(),
};

// eShop CDN artwork is the practical cross-region join key. The same game
// released in another country gets a DIFFERENT title id but the eShop serves
// the SAME asset hash for its icon/banner, so the art URL links the two.
// The URL is only that key: no picture is ever fetched from it.
const ART_FIELDS = ["iconUrl", "bannerUrl"];

export async function load() {
  let entries;
  try {
    entries = await readdir(titledbCacheDir);
  } catch (err) {
    if (err.code !== "ENOENT") {
      debug.error("titledb store: readdir(%s): %s", titledbCacheDir, err.message);
    }
    entries = [];
  }

  // What is loaded keeps answering until the new records are whole.
  const { db, regions } = await mergedRecords(titledbCacheDir, entries, [...langPriority]);
  state.db = db;
  state.regionsLoaded = regions;
  buildArtIndex();
  buildDlcIndex();

  state.loadedAt = new Date();
  debug.log(
    "titledb store: merged %d titles from %d region file(s)",
    state.db.size,
    state.regionsLoaded.length
  );
  return status();
}

/**
 * Index the preferred-language releases by their artwork URL.
 *
 * Only records whose NAME came from the top-priority language are indexed —
 * those are the ones worth borrowing a name from. Only base title ids are
 * indexed: include DLC rows and Skyrim ends up borrowing the name of its own
 * "스페인어 언어 팩". A URL claimed by two different titles is marked
 * ambiguous (null) and never used; showing the wrong localized name is worse
 * than showing the right foreign one.
 */
function buildArtIndex() {
  state.artIndex = new Map();
  const preferredLang = langPriority[0];
  if (!preferredLang) return;

  for (const rec of state.db.values()) {
    if (rec.nameLang !== preferredLang) continue;
    if (!rec.name || !isBaseTitleId(rec.id)) continue;
    for (const field of ART_FIELDS) {
      const url = rec[field];
      if (typeof url !== "string" || !url) continue;
      const existing = state.artIndex.get(url);
      if (existing === undefined) state.artIndex.set(url, rec.id);
      else if (existing !== rec.id) state.artIndex.set(url, null); // ambiguous
    }
  }
  debug.log("titledb store: art index built (%d artwork keys)", state.artIndex.size);
}

/**
 * The preferred-language release of the same game under a different title id,
 * found via shared eShop artwork. Returns null when the record already has a
 * preferred-language name, when nothing matches, or when the match is
 * ambiguous.
 *
 * Why this exists: a title released only outside Korea has no KR.ko entry for
 * ITS id, so the merged record keeps the English name and the catalog shows
 * "Dead Cells" where "데드 셀" exists under 0100E0E00E64C000. Nothing in
 * titledb links the two ids — the artwork hash does.
 */
export function preferredSibling(titleId) {
  const rec = get(titleId);
  if (!rec) return null;
  const preferredLang = langPriority[0];
  if (!preferredLang || rec.nameLang === preferredLang) return null;

  for (const field of ART_FIELDS) {
    const url = rec[field];
    if (typeof url !== "string" || !url) continue;
    const siblingId = state.artIndex.get(url);
    if (!siblingId || siblingId === rec.id) continue;
    const sibling = state.db.get(siblingId);
    if (sibling?.name) return sibling;
  }
  return null;
}

// DLC ids carry 0x1000+ in the low 13 bits; updates (0x800) and bases do not.
function isDlcTitleId(id) {
  try {
    return (BigInt(`0x${id}`) & 0x1fffn) >= 0x1000n;
  } catch {
    return false;
  }
}

function buildDlcIndex() {
  state.dlcIndex = new Map();
  state.artIds = new Map();
  for (const rec of state.db.values()) {
    if (!isBaseTitleId(rec.id)) continue;
    for (const field of ART_FIELDS) {
      const url = rec[field];
      if (typeof url !== "string" || !url) continue;
      if (!state.artIds.has(url)) state.artIds.set(url, new Set());
      state.artIds.get(url).add(rec.id);
    }
  }
  for (const id of state.db.keys()) {
    if (!isDlcTitleId(id)) continue;
    const base = dlcBaseTitleId(id);
    if (!base) continue;
    if (!state.dlcIndex.has(base)) state.dlcIndex.set(base, new Set());
    state.dlcIndex.get(base).add(id);
  }
}

/**
 * Other releases of the same game: base title ids sharing this title's eShop
 * icon or banner (a Korean release and its US one, for example).
 */
export function artSiblings(titleId) {
  const rec = get(titleId);
  if (!rec) return [];
  const out = new Set();
  for (const field of ART_FIELDS) {
    for (const id of state.artIds.get(rec[field]) ?? []) if (id !== rec.id) out.add(id);
  }
  return [...out];
}

/** Ids of the DLC the region files list for a base game. */
export function dlcIdsOf(baseTitleId) {
  return [...(state.dlcIndex.get(String(baseTitleId).toUpperCase()) ?? [])];
}

export function get(titleId) {
  if (typeof titleId !== "string") return null;
  return state.db.get(titleId.toUpperCase()) ?? null;
}

export function size() {
  return state.db.size;
}

export function isLoaded() {
  return state.loadedAt !== null;
}

export function status() {
  return {
    loadedAt: state.loadedAt,
    regions: state.regionsLoaded,
    titles: state.db.size,
  };
}

// A Korean-only release has its own title id; the same game's other regions
// sit under the ids that share its eShop artwork.
function localized(titleId, field) {
  const id = String(titleId ?? "").toUpperCase();
  const out = { ...(state.db.get(id)?.[field] ?? {}) };
  for (const sib of artSiblings(id)) {
    for (const [lang, value] of Object.entries(state.db.get(sib)?.[field] ?? {})) out[lang] ??= value;
  }
  return Object.keys(out).length ? out : null;
}

/** The game's name in each language titledb has it in: { ko?, en?, ja?, zh? }, or null. */
export function namesOf(titleId) {
  // The name the admin gave the game wins over titledb's, language by language.
  const own = gameDescriptions.names(titleId);
  const names = localized(titleId, "names");
  return own ? { ...(names ?? {}), ...own } : names;
}

/** The game's name in each language as titledb has it, without the admin's names, or null. */
export function originalNamesOf(titleId) {
  return localized(titleId, "names");
}

/** The game's description in each language titledb has it in, or null. */
export function descriptionsOf(titleId) {
  return localized(titleId, "descriptions");
}
