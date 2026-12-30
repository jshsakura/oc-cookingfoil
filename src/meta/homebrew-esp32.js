/**
 * Validates a hand-placed ESP32 homebrew/firmware folder manifest (.cookingfoil.json):
 *
 *   wasm:     { platform: "esp32", kind: "wasm", file: "game.wasm", name?, description?, version?, author?, icon?, source_url? }
 *             (<= 256 KB, chip/board optional and chip-independent when omitted)
 *   foil:     as wasm, with file: "game.foil" (up to 4 GB): a full-screen game of CookingFoil OS, its pictures and sounds in it
 *   music:    as wasm, with file: "song.opus" (or .mp3, .flac, .wav, up to 64 MB): a song for its player, which goes to its music
 *             folder. The title, the artist and the cover it shows are the file's own tags
 *   firmware: { platform: "esp32", kind: "firmware", chip: "esp32s3", board?: "ws-amoled-175c",
 *               file: "app.bin", data?: "assets.bin", name?, description?, version?, author?, icon?, source_url? }
 *             (app.bin <= 16 MB; bootloader and partition files are never accepted)
 *             systems?: ["gb", "nes"]: the consoles whose games this board plays, by the library's ids. Boards differ in
 *             buttons, memory and speed, so each firmware says its own
 *             changes?: [{ version: "0.2.42", ko?: "...", en?: "..." }]: what each version brought, the newest first, a line
 *             a thing. A device shows them before it updates, all those it has not had yet
 *
 * Every foil is an app, and says which kind: category "learn", "pet" (something to raise), "explore" (maps, radars,
 * scopes), "media" (music, radio, books) or "life" (a timer, a diary). One that says nothing is for daily life. Words
 * from before there were five are still read: "tool" and "app" as life, "play" and "game" as explore. A game is what a
 * console plays, listed by its console: a wasm (a WASM-4 cartridge) is one of those and has no category.
 *
 * Any of them may carry accounts: ["alice", "google:<sub>"]: only those accounts, on the web and on the
 * consoles they hold, are shown it or can fetch it. A list that cannot be read leaves the app out for everyone.
 */
export const ESP32_KINDS = ["wasm", "foil", "music", "firmware"];
export const ESP32_CATEGORIES = ["learn", "pet", "explore", "media", "life"];
const OLD_CATEGORIES = { app: "life", tool: "life", game: "explore", play: "explore" };
/** The kind of app `said` names, or null when it names none. */
export const appCategory = (said) => (Object.hasOwn(OLD_CATEGORIES, said) ? OLD_CATEGORIES[said] : ESP32_CATEGORIES.includes(said) ? said : null);
export const WASM_MAX_BYTES = 256 * 1024;
// The most a FAT32 card holds in one file. Whether a game fits is for the device to say: it has a card, or it has not.
export const FOIL_MAX_BYTES = 0xffffffff;
export const MUSIC_MAX_BYTES = 64 * 1024 * 1024;
// What fits beside the storage of the largest board there is (32 MB); whether it fits its own is for that board to say.
export const FIRMWARE_MAX_BYTES = 16 * 1024 * 1024;
export const DATA_MAX_BYTES = 16 * 1024 * 1024;

const MAX_BYTES = { wasm: WASM_MAX_BYTES, foil: FOIL_MAX_BYTES, music: MUSIC_MAX_BYTES, firmware: FIRMWARE_MAX_BYTES };

const FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,23}$/;
const BOARD_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/;
const ICON_RE = /\.(png|webp|jpe?g)$/i;
const HEX_OFFSET_RE = /^0x[0-9a-fA-F]{1,8}$/;
const SYSTEM_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const SYSTEMS_MOST = 64;
const CHANGES_MOST = 20;
const FLASH_SIZES = ["4mb", "8mb", "16mb", "32mb"];
// Bootloaders and partition tables brick devices when flashed blindly; refuse them in file/data.
const FORBIDDEN_IMAGE_RE = /(bootloader|partition)/i;

const text = (v, max) => (typeof v === "string" && v.trim() && v.trim().length <= max && !/\p{Cc}/u.test(v.trim()) ? v.trim() : null);
const multilineText = (v, max) => (typeof v === "string" && v.trim() && v.trim().length <= max && !/\p{Cc}/u.test(v.replace(/[\r\n\t]/g, "")) ? v.trim() : null);

const httpUrl = (v) => {
  const s = text(v, 512);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
};

/** What each version brought, the newest first. An entry that cannot be read is left out: words never hold a build back. */
function readChanges(list) {
  if (!Array.isArray(list)) return null;
  const read = list.slice(0, CHANGES_MOST)
    .map((c) => ({ version: text(c?.version, 32), ko: multilineText(c?.ko, 1000), en: multilineText(c?.en, 1000) }))
    .filter((c) => c.version && (c.ko || c.en));
  return read.length ? read : null;
}

/** The same in one language, as the list sends it: { changes: [{ version, text }], release_notes } or nothing. Pure. */
export function changesFor(changes, lang) {
  if (!changes?.length) return {};
  const said = changes.map((c) => ({ version: c.version, text: (lang === "ko" ? c.ko ?? c.en : c.en ?? c.ko) }));
  return { changes: said, release_notes: said.map((c) => `${c.version}\n${c.text}`).join("\n\n") };
}

/**
 * Validates `manifest` against `names` (directory entries) and `statOf(fileName)` -> `{ isFile(), size } | null`.
 * Returns normalized metadata or `{ error: "<field>" }`. Pure.
 */
export function readEsp32Manifest(manifest, names, statOf) {
  if (!manifest || manifest.platform !== "esp32") return { error: "platform" };
  const kind = manifest.kind;
  if (!ESP32_KINDS.includes(kind)) return { error: "kind" };

  const file = manifest.file;
  if (typeof file !== "string" || !FILE_RE.test(file) || !names.includes(file)) return { error: "file" };
  if (kind === "wasm" && !/\.wasm$/i.test(file)) return { error: "file" };
  if (kind === "foil" && !/\.foil$/i.test(file)) return { error: "file" };
  if (kind === "music" && !/\.(opus|mp3|flac|wav)$/i.test(file)) return { error: "file" };
  if (kind === "firmware" && (!/\.bin$/i.test(file) || FORBIDDEN_IMAGE_RE.test(file))) return { error: "file" };

  const appStat = statOf(file);
  const maxBytes = MAX_BYTES[kind];
  if (!appStat?.isFile() || appStat.size <= 0 || appStat.size > maxBytes) return { error: "file" };

  let chip = null;
  if (manifest.chip != null && manifest.chip !== "") {
    if (typeof manifest.chip !== "string" || !SLUG_RE.test(manifest.chip.trim().toLowerCase())) return { error: "chip" };
    chip = manifest.chip.trim().toLowerCase();
  } else if (kind === "firmware") {
    return { error: "chip" };
  }

  let board = null;
  if (manifest.board != null && manifest.board !== "") {
    if (typeof manifest.board !== "string" || !BOARD_RE.test(manifest.board.trim().toLowerCase())) return { error: "board" };
    board = manifest.board.trim().toLowerCase();
  }

  let data = null;
  if (manifest.data != null && manifest.data !== "") {
    if (kind !== "firmware") return { error: "data" };
    if (typeof manifest.data !== "string" || !FILE_RE.test(manifest.data) || manifest.data === file
      || FORBIDDEN_IMAGE_RE.test(manifest.data) || !names.includes(manifest.data)) {
      return { error: "data" };
    }
    const dataStat = statOf(manifest.data);
    if (!dataStat?.isFile() || dataStat.size <= 0 || dataStat.size > DATA_MAX_BYTES) return { error: "data" };
    data = manifest.data;
  }

  let icon = null;
  if (manifest.icon != null && manifest.icon !== "") {
    if (typeof manifest.icon !== "string" || !FILE_RE.test(manifest.icon) || !ICON_RE.test(manifest.icon) || !names.includes(manifest.icon)) {
      return { error: "icon" };
    }
    const iconStat = statOf(manifest.icon);
    if (!iconStat?.isFile() || iconStat.size <= 0) return { error: "icon" };
    icon = manifest.icon;
  }

  let flash = null;
  if (manifest.flash != null) {
    if (kind !== "firmware" || typeof manifest.flash !== "object" || Array.isArray(manifest.flash)) return { error: "flash" };
    const f = manifest.flash;
    const validPart = (p, maxSize) => {
      if (!p || typeof p !== "object" || Array.isArray(p)) return null;
      if (typeof p.file !== "string" || !FILE_RE.test(p.file) || !/\.bin$/i.test(p.file) || !names.includes(p.file)) return null;
      if (typeof p.offset !== "string" || !HEX_OFFSET_RE.test(p.offset)) return null;
      const st = statOf(p.file);
      if (!st?.isFile() || st.size <= 0 || st.size > maxSize) return null;
      return { file: p.file, offset: p.offset.toLowerCase() };
    };
    const appOffset = typeof f.app_offset === "string" && HEX_OFFSET_RE.test(f.app_offset) ? f.app_offset.toLowerCase() : "0x20000";
    const bootloader = f.bootloader != null ? validPart(f.bootloader, 256 * 1024) : null;
    if (f.bootloader != null && !bootloader) return { error: "flash" };
    const ota_data = f.ota_data != null ? validPart(f.ota_data, 64 * 1024) : null;
    if (f.ota_data != null && !ota_data) return { error: "flash" };
    const updater = f.updater != null ? validPart(f.updater, 2 * 1024 * 1024) : null;
    if (f.updater != null && !updater) return { error: "flash" };
    let partitions = null;
    if (f.partitions != null) {
      if (typeof f.partitions !== "object" || Array.isArray(f.partitions)) return { error: "flash" };
      const po = typeof f.partitions.offset === "string" && HEX_OFFSET_RE.test(f.partitions.offset) ? f.partitions.offset.toLowerCase() : null;
      if (!po) return { error: "flash" };
      partitions = { offset: po };
      let count = 0;
      for (const sz of FLASH_SIZES) {
        if (f.partitions[sz] == null) continue;
        const entry = f.partitions[sz];
        if (!entry || typeof entry !== "object" || typeof entry.file !== "string" || !FILE_RE.test(entry.file) || !/\.bin$/i.test(entry.file) || !names.includes(entry.file)) {
          return { error: "flash" };
        }
        const st = statOf(entry.file);
        if (!st?.isFile() || st.size <= 0 || st.size > 64 * 1024) return { error: "flash" };
        partitions[sz] = { file: entry.file, label: text(entry.label, 80) };
        count++;
      }
      if (!count) return { error: "flash" };
    }
    flash = { app_offset: appOffset, ...(bootloader ? { bootloader } : {}), ...(ota_data ? { ota_data } : {}), ...(updater ? { updater } : {}), ...(partitions ? { partitions } : {}) };
  }

  let systems = null;
  if (manifest.systems != null) {
    if (kind !== "firmware" || !Array.isArray(manifest.systems) || manifest.systems.length > SYSTEMS_MOST
      || !manifest.systems.every((x) => typeof x === "string" && SYSTEM_RE.test(x))) return { error: "systems" };
    systems = [...new Set(manifest.systems)];
  }

  let category = null;
  if (kind === "foil") {
    category = appCategory(manifest.category ?? "life");
    if (!category) return { error: "category" };
  } else if (manifest.category != null && kind !== "wasm") {
    return { error: "category" };
  }

  let accounts = null;
  if (manifest.accounts !== undefined) {
    const named = Array.isArray(manifest.accounts) ? manifest.accounts.map((a) => text(a, 128)) : [];
    if (!named.length || named.includes(null)) return { error: "accounts" };
    accounts = named;
  }

  return {
    kind,
    category,
    accounts,
    chip,
    board,
    file,
    data,
    icon,
    flash,
    systems,
    changes: kind === "firmware" ? readChanges(manifest.changes) : null,
    name: text(manifest.name, 80),
    description: multilineText(manifest.description, 2000),
    version: text(manifest.version, 32),
    author: text(manifest.author, 80),
    source_url: httpUrl(manifest.source_url),
  };
}
