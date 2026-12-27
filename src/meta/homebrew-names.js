/**
 * Localized display names the admin sets for homebrew apps, kept in
 * ${COOK_DATA_DIR}/homebrew/names.json as { <id>: { ko?, en? } }.
 *
 * Unlike NRO NACP metadata (which stays untouched inside the binary), this
 * lets ports and homebrew apps carry Korean titles when requested with ?lang=ko
 * or Accept-Language: ko while keeping the original name as the fallback.
 */
import path from "path";
import { dataDir } from "../helpers/envs.js";
import { jsonFile } from "../helpers/json-file.js";

const FILE = path.join(dataDir, "homebrew", "names.json");
const ID_RE = /^(gh|m)-[0-9a-f]{12}$/;
const MAX = 120;

const file = jsonFile(FILE);
const all = file.read;

const clean = (v) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, MAX);
  return s || null;
};

/** The admin's names for an app ({ ko?, en? }), or null when none are set. */
export function get(id) {
  return all()[id] ?? null;
}

/** Sets an app's names; when both en and ko are empty, forgets the override. */
export function set(id, { en, ko } = {}) {
  if (!ID_RE.test(String(id))) return false;
  const entry = { ...(clean(en) ? { en: clean(en) } : {}), ...(clean(ko) ? { ko: clean(ko) } : {}) };
  const { [id]: _gone, ...rest } = all();
  file.write(Object.keys(entry).length ? { ...rest, [id]: entry } : rest);
  return true;
}

/** Forgets an app's name override so the built-in NRO/repo name shows again. */
export function reset(id) {
  if (!(id in all())) return false;
  const { [id]: _gone, ...rest } = all();
  file.write(rest);
  return true;
}

/** The name a reader sees: Korean override for lang === "ko", else English override, else `fallback`. */
export function nameOf(id, lang, fallback = null) {
  const own = get(id);
  if (!own) return fallback ?? null;
  if (lang === "ko" && own.ko) return own.ko;
  return own.en || fallback || null;
}
