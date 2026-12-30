/**
 * Merges the titledb region files into one record per title id (the rules are in titledb-store.js).
 * Reads files and nothing of the server's settings, so it runs the same in a worker thread
 * (titledb-worker.js) as in the server itself.
 */
import path from "path";
import { readFile } from "fs/promises";
import debug from "../debug.js";
import { LANGS } from "./langs.js";
import { slimPathFor, writeSlimFromJson, SLIM_SCHEMA_VERSION } from "./titledb-slim.js";
import { normalizeSupportedLanguages } from "./supported-languages.js";

// Fields we surface in the merged record: what the title detail page and the
// client's info panel show.
// languages is normalized separately below so invalid arrays allow fallback.
const MERGED_FIELDS = [
  "name", "publisher", "description", "releaseDate", "region", "rating",
  "rank", "size", "intro", "category", "iconUrl", "bannerUrl",
  "screenshots", "version", "nsuId", "numberOfPlayers", "videos", "videoUrl", "youtube",
  "ratingContent",
];

// blawar/titledb publishes one file per country/lang pair, named "XX.yy.json"
// (e.g. KR.ko.json, US.en.json). We also accept "XX.yy.slim.json" — the
// pre-indexed slim sibling emitted by the fetcher/store on first parse —
// and prefer it when both are present.
export const REGION_FILE_RE = /^([A-Z]{2}\.[a-z]{2,3})\.json$/;
export const REGION_SLIM_RE = /^([A-Z]{2}\.[a-z]{2,3})\.slim\.json$/;

function regionToLang(region) {
  // "US.en" → "en", "JP.ja" → "ja", "KR.ko" → "ko"; Hong Kong's Chinese is traditional ("zh-Hant").
  const dot = region.lastIndexOf(".");
  const lang = (dot >= 0 ? region.slice(dot + 1) : region).toLowerCase();
  return lang === "zh" && /^(HK|TW|MO)\./.test(region) ? "zh-Hant" : lang;
}

export function isBaseTitleId(id) {
  // Content type lives in the low 13 bits (base=0, update=0x800, dlc=0x1000+n).
  // 16 hex digits exceed Number's safe range — BigInt or the mask is garbage.
  try {
    return (BigInt(`0x${id}`) & 0x1fffn) === 0n;
  } catch {
    return false;
  }
}

function setIfEmpty(target, field, value) {
  if (value === undefined || value === null || value === "") return;
  const existing = target[field];
  if (existing === undefined || existing === null || existing === "") {
    target[field] = value;
  }
}

// The languages clients pick from (meta/langs.js); other region files still merge as before.
export const LOCALIZED_LANGS = LANGS;

// Most European region files repeat the English name, text or art. A value equal to
// one already kept reuses that string, so the repeat costs no memory of its own.
function shared(kept, value, merged) {
  if (value === merged) return merged;
  for (const v of Object.values(kept)) if (v === value) return v;
  return value;
}

function keepLocalized(rec, lang, entry) {
  if (!LOCALIZED_LANGS.includes(lang)) return;
  const keep = (field, value, merged) => {
    const kept = (rec[field] ??= {});
    kept[lang] ??= shared(kept, value, merged);
  };
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  if (name) keep("names", name, rec.name);
  const text = typeof entry.description === "string" ? entry.description.trim() : "";
  if (text) keep("descriptions", text, rec.description);
}

function priIndex(region, priority) {
  const lang = regionToLang(region);
  const i = priority.indexOf(lang);
  return i === -1 ? priority.length : i;
}

/** { db: Map of title id to record, regions } of the region files among `entries` (names in `dir`). */
export async function mergeRegions(dir, entries, langPriority) {
  const db = new Map();
  const regions = [];

  // Build a region → {file, slim} map preferring slim siblings. A raw file
  // is only used when its slim counterpart is missing — and when that
  // happens, we emit slim opportunistically after the parse so the next
  // boot is fast.
  const bestForRegion = new Map();
  for (const name of entries) {
    const ms = name.match(REGION_SLIM_RE);
    if (ms) {
      bestForRegion.set(ms[1], { file: name, region: ms[1], slim: true });
      continue;
    }
    const mr = name.match(REGION_FILE_RE);
    if (mr) {
      const existing = bestForRegion.get(mr[1]);
      // Slim already chosen for this region? leave it.
      if (existing && existing.slim) continue;
      bestForRegion.set(mr[1], { file: name, region: mr[1], slim: false });
    }
  }

  const regionFiles = Array.from(bestForRegion.values()).sort(
    (a, b) =>
      priIndex(a.region, langPriority) - priIndex(b.region, langPriority) ||
      a.region.localeCompare(b.region)
  );

  // One region file at a time: read, parse, merge, and let it go before the
  // next. Parsing them all at once held every region in memory together
  // (about 2.8 GB at peak for 17 files of 30-58 MB), enough to kill a small
  // host or a memory-capped container at boot.
  const loadOne = async ({ file, region, slim }) => {
      const fullPath = path.join(dir, file);
      try {
        const text = await readFile(fullPath, "utf-8");
        const json = JSON.parse(text);
        if (slim && json?._schemaVersion !== SLIM_SCHEMA_VERSION) {
          // Existing caches stripped the supported-language field. Re-read
          // the raw sibling once and let the normal slim writer upgrade it.
          // If raw is unavailable or malformed, keep serving the old cache.
          const rawFile = `${region}.json`;
          try {
            const raw = JSON.parse(await readFile(path.join(dir, rawFile), "utf-8"));
            if (raw && typeof raw === "object") {
              return { file: rawFile, region, slim: false, json: raw, error: null };
            }
          } catch (err) {
            if (err.code !== "ENOENT") {
              debug.error("titledb store: raw cache upgrade %s: %s", rawFile, err.message);
            }
          }
        }
        return { file, region, slim, json, error: null };
      } catch (err) {
        return { file, region, slim, json: null, error: err };
      }
  };

  // Merged in `langPriority` order (priIndex already sorted `regionFiles`) so
  // the "first defined value per field wins" rule stays intact.
  for (const item of regionFiles) {
    const { file, region, slim, json, error } = await loadOne(item);
    if (error) {
      debug.error("titledb store: parse error in %s: %s", file, error.message);
      continue;
    }
    if (!json || typeof json !== "object") continue;

    // Opportunistically emit slim when we just parsed a raw file. Fire and
    // forget — failures don't affect this boot, and on next boot we'll try
    // again the same way.
    if (!slim) {
      const rawPath = path.join(dir, file);
      const slimPath = slimPathFor(rawPath);
      const capturedJson = json; // hold the reference so GC keeps it alive
      setImmediate(() => {
        writeSlimFromJson(capturedJson, slimPath)
          .then((r) => debug.log("titledb store: emitted slim for %s (%d entries)", region, r.count))
          .catch((err) => debug.error("titledb store: slim emit failed for %s: %s", region, err.message));
      });
    }

    // blawar/titledb top-level keys are nsuIds (eShop ids). The actual console
    // title id is in entry.id. Key the merged DB by entry.id so lookups from
    // filename-parsed title ids work.
    let count = 0;
    for (const entry of Object.values(json)) {
      if (!entry || typeof entry !== "object") continue;
      const rawId = entry.id;
      if (typeof rawId !== "string") continue;
      const id = rawId.toUpperCase();
      if (!/^[0-9A-F]{16}$/.test(id)) continue;

      let rec = db.get(id);
      if (!rec) {
        rec = { id, aliases: [] };
        db.set(id, rec);
      }
      // Cross-language search support: collect every distinct name we
      // see across region files (KR.ko, US.en, JP.ja, ...) so a console
      // user typing English on the on-screen keyboard finds the game
      // even when the displayed name happens to be Korean.
      if (typeof entry.name === "string") {
        const n = entry.name.trim();
        if (n && !rec.aliases.includes(n)) rec.aliases.push(n);
        // Remember which language actually supplied the displayed name. A
        // title absent from the top-priority region keeps a lower-priority
        // name here, and that's exactly the case the art-sibling lookup
        // below is for.
        if (n && rec.name === undefined) rec.nameLang = regionToLang(region);
      }
      for (const field of MERGED_FIELDS) {
        setIfEmpty(rec, field, entry[field]);
      }
      // The merged record speaks the top-priority language; a client showing
      // English, Japanese or Chinese wants that region's own name and text.
      // Kept for base games only, which is where a client shows them.
      if (isBaseTitleId(id)) keepLocalized(rec, regionToLang(region), entry);
      // Keep the first known list in language-priority order. Empty or
      // malformed lists allow fallback; a second region cannot broaden the
      // languages supported by the selected release.
      if (!rec.languages) {
        const languages = normalizeSupportedLanguages(entry.languages);
        if (languages) rec.languages = languages;
      }
      count++;
    }
    regions.push({ region, file, count, format: slim ? "slim" : "raw" });
    debug.log("titledb store: %s loaded (%d entries, %s)", region, count, slim ? "slim" : "raw");
  }
  return { db, regions };
}
