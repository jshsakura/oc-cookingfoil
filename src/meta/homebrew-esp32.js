/**
 * Validates a hand-placed ESP32 homebrew/firmware folder manifest (.cookingfoil.json):
 *
 *   wasm:     { platform: "esp32", kind: "wasm", file: "game.wasm", name?, description?, version?, author?, icon?, source_url? }
 *             (<= 256 KB, chip/board optional and chip-independent when omitted)
 *   firmware: { platform: "esp32", kind: "firmware", chip: "esp32s3", board?: "ws-amoled-175c",
 *               file: "app.bin", data?: "assets.bin", name?, description?, version?, author?, icon?, source_url? }
 *             (app.bin <= 5 MB; bootloader and partition files are never accepted)
 */
export const ESP32_KINDS = ["wasm", "firmware"];
export const WASM_MAX_BYTES = 256 * 1024;
export const FIRMWARE_MAX_BYTES = 5 * 1024 * 1024;
export const DATA_MAX_BYTES = 16 * 1024 * 1024;

const FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,23}$/;
const BOARD_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/;
const ICON_RE = /\.(png|webp|jpe?g)$/i;
// Bootloaders and partition tables brick devices when flashed blindly; refuse them here.
const FORBIDDEN_IMAGE_RE = /(bootloader|partition)/i;

const text = (v, max) => (typeof v === "string" && v.trim() && v.trim().length <= max && !/\p{Cc}/u.test(v.trim()) ? v.trim() : null);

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
  if (kind === "firmware" && (!/\.bin$/i.test(file) || FORBIDDEN_IMAGE_RE.test(file))) return { error: "file" };

  const appStat = statOf(file);
  const maxBytes = kind === "wasm" ? WASM_MAX_BYTES : FIRMWARE_MAX_BYTES;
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

  return {
    kind,
    chip,
    board,
    file,
    data,
    icon,
    name: text(manifest.name, 80),
    description: text(manifest.description, 2000),
    version: text(manifest.version, 32),
    author: text(manifest.author, 80),
    source_url: httpUrl(manifest.source_url),
  };
}
