/**
 * What the server knows about a PS Vita game beyond its param.sfo, kept as files under ${COOK_DATA_DIR}/vita-meta/:
 *
 *   <TITLE_ID>.json            { release_date, publisher, developer, genres, score, players, languages, description }
 *   <TITLE_ID>/icon.<ext>      its square picture, shown instead of the one its files carry
 *   <TITLE_ID>/banner.<ext>    the wide picture for the top of a console's home
 *   <TITLE_ID>/screenshots/<n>.<ext>   screenshots in name order
 *
 * Every field is optional and a value the server cannot vouch for is left out, so a row says null where nothing is
 * known. The files are the truth: an edit shows on the next list without a restart.
 */
import fsp from "fs/promises";
import path from "path";
import { dataDir } from "../helpers/envs.js";

export const META_DIR = path.join(dataDir, "vita-meta");
const IMAGE_RE = /^(.+)\.(jpe?g|png|webp)$/i;
const LANG_RE = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/;
const text = (v, max) => (typeof v === "string" && v.trim() && v.trim().length <= max && !/\p{Cc}/u.test(v.trim()) ? v.trim() : null);
// A description may hold line breaks, and no other control character.
const prose = (v, max) => (typeof v === "string" && text(v.replace(/\n/g, " "), max) ? v.trim() : null);
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
const list = (v, ok, max) => {
  if (!Array.isArray(v)) return null;
  const out = [...new Set(v.filter(ok))].slice(0, max);
  return out.length ? out : null;
};

/** The facts of a file's JSON that pass their checks; the rest are null. Pure. */
export function cleanMeta(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const date = int(r.release_date, 19700101, 20991231);
  const month = date ? Math.floor(date / 100) % 100 : 0;
  const day = date ? date % 100 : 0;
  return {
    release_date: date && month >= 1 && month <= 12 && day >= 1 && day <= 31 ? date : null,
    publisher: text(r.publisher, 100),
    developer: text(r.developer, 100),
    genres: list(r.genres, (g) => text(g, 40), 8),
    score: int(r.score, 0, 100),
    players: int(r.players, 1, 16),
    languages: list(r.languages, (l) => typeof l === "string" && LANG_RE.test(l), 40),
    description: prose(r.description, 4000),
  };
}

const NONE = cleanMeta(null);
const cache = new Map(); // file → { mtimeMs, meta }

/** The facts for a title id: every field null when it has no file. */
export async function readMeta(id) {
  const file = path.join(META_DIR, `${id}.json`);
  const st = await fsp.stat(file).catch(() => null);
  if (!st) {
    cache.delete(file);
    return NONE;
  }
  const hit = cache.get(file);
  if (hit?.mtimeMs === st.mtimeMs) return hit.meta;
  const meta = cleanMeta(await fsp.readFile(file, "utf8").then(JSON.parse).catch(() => null));
  cache.set(file, { mtimeMs: st.mtimeMs, meta });
  return meta;
}

async function imagesIn(dir) {
  const names = await fsp.readdir(dir).catch(() => []);
  return names.filter((n) => IMAGE_RE.test(n)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

async function pictureNamed(id, name) {
  const found = (await imagesIn(path.join(META_DIR, id))).find((n) => path.parse(n).name.toLowerCase() === name);
  return found ? path.join(META_DIR, id, found) : null;
}

/** The banner file of a title, or null. */
export const bannerOf = (id) => pictureNamed(id, "banner");

/** The icon file placed for a title, or null. */
export const iconOf = (id) => pictureNamed(id, "icon");

/** The screenshot files of a title, in name order. */
export async function screenshotsOf(id) {
  const dir = path.join(META_DIR, id, "screenshots");
  return (await imagesIn(dir)).map((n) => path.join(dir, n));
}

export const hasBanner = (id) => bannerOf(id).then(Boolean);
