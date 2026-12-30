/**
 * Reads what a .foil file (an app of CookingFoil OS) says of itself, without unpacking its pictures and sounds.
 *
 * "FOILAPP1", u16 pieces, u16 0, then per piece char name[20], u32 at, u32 packed, u32 size, little endian;
 * packed == size is stored as it is, else zlib. app.json, when there is one, is the first piece.
 */
import fsp from "fs/promises";
import zlib from "zlib";
import { promisify } from "util";
import { appCategory } from "./homebrew-esp32.js";

const inflate = promisify(zlib.inflate);
const HEAD = 12;
const ROW = 32;
const PIECES_MAX = 16384;
const ABOUT_MAX = 16 * 1024;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/** A name or summary: a string, or { ko, en, ... } read in Korean, then English. Pure. */
const words = (v) => {
  const s = typeof v === "string" ? v : v && typeof v === "object" ? v.ko ?? v.en ?? Object.values(v)[0] : null;
  return typeof s === "string" && s.trim() ? s.trim() : null;
};

/** { id, name, version, summary, category } of the pack (category as homebrew-esp32.js reads it), each null when it does not say; null when the file is no whole .foil. */
export async function readFoil(file) {
  const fh = await fsp.open(file, "r");
  try {
    const { size } = await fh.stat();
    const read = async (at, length) => {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, at);
      return bytesRead === length ? buf : null;
    };
    const head = size >= HEAD ? await read(0, HEAD) : null;
    if (!head || head.toString("latin1", 0, 8) !== "FOILAPP1") return null;
    const count = head.readUInt16LE(8);
    if (!count || count > PIECES_MAX) return null;
    const table = await read(HEAD, count * ROW);
    if (!table) return null;
    const pieces = new Map();
    for (let i = 0; i < count; i++) {
      const row = table.subarray(i * ROW, (i + 1) * ROW);
      const piece = { at: row.readUInt32LE(20), packed: row.readUInt32LE(24), size: row.readUInt32LE(28) };
      // A file cut short in transit names pieces past its end.
      if (piece.at < HEAD + count * ROW || piece.at + piece.packed > size) return null;
      pieces.set(row.toString("utf8", 0, 20).replace(/\0.*$/s, ""), piece);
    }
    if (!pieces.has("app.wasm")) return null;
    const none = { id: null, name: null, version: null, summary: null, category: null };
    const about = pieces.get("app.json");
    if (!about) return none;
    if (about.size > ABOUT_MAX || about.packed > ABOUT_MAX) return null;
    const raw = await read(about.at, about.packed);
    try {
      const said = JSON.parse((about.packed === about.size ? raw : await inflate(raw, { maxOutputLength: ABOUT_MAX })).toString("utf8"));
      return {
        id: typeof said.id === "string" && ID_RE.test(said.id) ? said.id : null,
        name: words(said.name), version: words(said.version), summary: words(said.summary),
        category: appCategory(said.category),
      };
    } catch {
      return null;
    }
  } finally {
    await fh.close();
  }
}
