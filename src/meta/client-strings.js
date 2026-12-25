/**
 * The console client's string tables (i18n/client), served so a client can
 * show a language it was not built with, or a fixed translation, without a new
 * build.
 *
 *   <code>.json      one flat table per language, keyed by the client's English
 *                    source text ("Name|sort"); English has no file
 *   languages.json   [{ code, name, base }]: the language's own name, and the
 *                    one language its missing keys fall back to
 *   locked.json      keys the client never takes from a server (delete
 *                    confirmations, passwords, pairing), exported by the
 *                    client's strings-check; they are left out of every answer
 *
 * The answer for a language is always its whole table: the client keeps what
 * differs from its built-in strings, so the server needs no copy of each
 * build's tables. A language is read when first asked for and kept as ready
 * bytes, plain and compressed, so each reply carries its Content-Length (the
 * client shows how much of a language is left). Preparing every language at
 * once held the whole server for three seconds on the first request after a start.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const DIR = path.join(import.meta.dirname, "../../i18n/client");

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(DIR, name), "utf8"));
}

const VITA = "vita.";

/** The keys of `strings` a platform is given: one table for every platform, a Vita-only key starts with "vita.". Pure. */
export const platformStrings = (strings, platform) => (platform === "vita" ? strings : Object.fromEntries(Object.entries(strings).filter(([key]) => !key.startsWith(VITA))));

// Level 5 packs a table in tens of milliseconds; the default (11) took several times that, on the request that asked.
const BROTLI = { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 };

function answer(value) {
  const body = Buffer.from(JSON.stringify(value));
  const etag = `"cs-${crypto.createHash("sha1").update(body).digest("base64url").slice(0, 16)}"`;
  return {
    etag,
    json: body,
    gzip: zlib.gzipSync(body),
    br: zlib.brotliCompressSync(body, { params: { ...BROTLI, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } }),
  };
}

let languages = null;
let locked = null;
const answers = new Map();

/** A language's answer for a platform, made when first asked for and kept; null for a language with no table. */
function answerFor(code, platform) {
  const key = `${platform}:${code}`;
  if (answers.has(key)) return answers.get(key);
  const language = clientLanguages().find((l) => l.code === code);
  if (!language) return null;
  locked ??= new Set(readJson("locked.json"));
  const table = code === "en" ? {} : readJson(`${code}.json`);
  const strings = Object.fromEntries(Object.entries(table).filter(([k]) => !locked.has(k)));
  const made = answer({ lang: code, base: language.base, strings: platformStrings(strings, platform) });
  answers.set(key, made);
  return made;
}

/** The languages a client may offer: [{ code, name, base }]. Only the list is read: no table is opened or packed for it. */
export const clientLanguages = () => (languages ??= readJson("languages.json").map(({ code, name, base }) => ({ code, name, base: base ?? null })));

/**
 * One language's answer: its ETag and the same JSON as `json`, `gzip` and `br`
 * bytes; null for a language the server has no table for.
 */
export const clientStrings = (code, platform = "switch") => answerFor(code, platform === "vita" ? "vita" : "switch");
