/**
 * Browser-side Web Serial installer for ESP32 firmware items in CookingFoil.
 * Dynamically imports the self-hosted esptool-js bundle (/assets/esptool.js), detects the
 * connected chip and flash size (16MB 1.75 vs 32MB 1.75C) and writes the bootloader, the
 * matching partition table, the OS and the safe updater. A board that already has that
 * partition table is not erased, so its games and saves stay.
 */

let esptoolPromise = null;
const loadEsptool = () => (esptoolPromise ??= import("/assets/esptool.js"));

/** How long a board may take to answer before it is said how to make it. */
const SLOW_MS = 8000;

const normChip = (name) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** One file. The server answers 5xx while it starts or reads a replaced file again, so that is waited out. */
export async function fetchPart(url, { tries = 8, waitMs = 5000 } = {}) {
  for (let i = 1; ; i++) {
    const r = await fetch(url, { credentials: "same-origin", cache: "no-store" }).catch((err) => ({ status: 0, err }));
    if (r.ok) return new Uint8Array(await r.arrayBuffer());
    if (i >= tries || (r.status && r.status < 500)) throw r.err ?? new Error(`HTTP ${r.status}`);
    await new Promise((done) => setTimeout(done, waitMs));
  }
}

const hasFullFlash = ({ flash }) => Boolean(flash?.bootloader && flash?.partitions && flash?.ota_data);

/** What goes where on the board, with the partition table `part`. */
function planOf(app, part) {
  const flash = app.flash;
  const fileUrl = (name) => {
    const f = (app.files ?? []).find((x) => x.path === name);
    return f?.url || `/api/homebrew/${encodeURIComponent(app.id)}/file?path=${encodeURIComponent(name)}`;
  };
  const plan = [];
  if (hasFullFlash(app)) {
    plan.push({ offset: flash.bootloader.offset, url: fileUrl(flash.bootloader.file), boot: true });
    plan.push({ offset: flash.partitions.offset, url: fileUrl(part.file), table: true });
    plan.push({ offset: flash.ota_data.offset, url: fileUrl(flash.ota_data.file) });
    if (flash.updater) plan.push({ offset: flash.updater.offset, url: fileUrl(flash.updater.file) });
  }
  plan.push({ offset: flash?.app_offset || "0x20000", url: app.download_url });
  return plan;
}

/** The flash sizes `app` can be made one file for: ["16mb", "32mb"]. */
export const imageSizes = (app) => (hasFullFlash(app) ? Object.keys(app.flash.partitions).filter((k) => k !== "offset") : []);

// The size id in a bootloader's header, which has to be the board's own: with a smaller one the storage does not open.
const SIZE_ID = { "4mb": 2, "8mb": 3, "16mb": 4, "32mb": 5 };

/** `boot` for a flash of `size`, its appended SHA-256 made again. */
async function bootFor(boot, size) {
  const out = boot.slice();
  out[3] = (out[3] & 0x0f) | (SIZE_ID[size] << 4);
  if (out[23] === 1) out.set(new Uint8Array(await crypto.subtle.digest("SHA-256", out.subarray(0, out.length - 32))), out.length - 32);
  return out;
}

/** Everything the USB install writes as one file, to be written at 0x0 by any ESP32 flashing tool. */
export async function firmwareImage(app, size, fetchFile = fetchPart) {
  const parts = await Promise.all(planOf(app, app.flash.partitions[size]).map(async (p) => {
    const data = await fetchFile(p.url);
    return { at: parseInt(p.offset, 16), data: p.boot ? await bootFor(data, size) : data };
  }));
  const image = new Uint8Array(Math.max(...parts.map((p) => p.at + p.data.length))).fill(0xff);
  for (const p of parts) image.set(p.data, p.at);
  return image;
}

/**
 * Installs `app` on the board behind `port`. `say(key, ...args)` tells each step and
 * `mayErase(label)` is asked before a board with another partition table is wiped.
 * Resolves to the board's label, or null when erasing was refused.
 */
export async function flashBoard({ esptool, port, app, fetchFile = fetchPart, say, mayErase, connect = "default_reset" }) {
  const { ESPLoader, Transport } = esptool;
  const flash = app.flash ?? null;
  const hasFull = hasFullFlash(app);
  const transport = new Transport(port, false);
  try {
    const loader = new ESPLoader({
      transport,
      baudrate: 460800,
      romBaudrate: 115200,
      terminal: { clean() {}, writeLine() {}, write() {} },
    });

    // main() resolves to a description such as "ESP32-S3 (QFN56) (revision v0.2)"; the family is CHIP_NAME.
    const described = await loader.main(connect);
    const chipName = loader.chip?.CHIP_NAME || String(described).split("(")[0].trim();
    if (app.chip && normChip(chipName) !== normChip(app.chip)) {
      throw new Error(say.text("esp32.flashWrongChip", chipName, app.chip.toUpperCase()));
    }

    const size = await loader.detectFlashSize();
    const partChoice = hasFull && size ? flash.partitions[size.toLowerCase()] : null;
    if (hasFull && !partChoice) throw new Error(say.text("esp32.flashUnknownSize", size || "?"));
    const label = `${chipName} · ${partChoice?.label || size || "?"}`;
    say("esp32.flashDetected", label);

    const plan = planOf(app, partChoice);

    // Everything is fetched before the board is touched.
    say("esp32.flashFetching", label);
    const fileArray = [];
    let table = null;
    for (const item of plan) {
      const data = await fetchFile(item.url);
      const address = parseInt(item.offset, 16);
      if (item.table) table = { data, address };
      fileArray.push({ data, address });
    }
    const totalBytes = fileArray.reduce((n, f) => n + f.data.length, 0);

    let eraseAll = false;
    if (table) {
      const now = await loader.readFlash(table.address, table.data.length);
      const same = table.data.every((b, i) => now[i] === b);
      const blank = now.every((b) => b === 0xff);
      eraseAll = !same;
      if (!same && !blank && !mayErase(label)) {
        await loader.after("hard_reset");
        return null;
      }
    }

    await loader.writeFlash({
      fileArray,
      flashSize: hasFull ? size : "keep",
      flashMode: "keep",
      flashFreq: "keep",
      eraseAll,
      compress: true,
      reportProgress(fileIndex, written, total) {
        const before = fileArray.slice(0, fileIndex).reduce((n, f) => n + f.data.length, 0);
        const part = (written / Math.max(1, total)) * fileArray[fileIndex].data.length;
        say("esp32.flashWriting", label, Math.min(100, Math.round(((before + part) / totalBytes) * 100)));
      },
    });
    await loader.after("hard_reset");
    return label;
  } finally {
    try { await transport.disconnect(); } catch { /* port already closed */ }
  }
}

/**
 * Runs the USB install for `app` on the board that `asked` (navigator.serial.requestPort()) resolves to.
 * The page asks for the port itself, in the click: a browser refuses that window after anything was awaited.
 * Shows the progress in `box`, always with a word on how it ended, and disables `button` while busy.
 */
export async function runEsp32UsbInstall(button, box, app, t, asked) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const tell = (key, ...args) => box.replaceChildren(el("p", "esp-flash-note", t(key, ...args)));

  box.hidden = false;
  if (!asked) {
    tell("esp32.flashNoSerial");
    return;
  }

  const status = el("div", "esp-flash-status", t("esp32.flashConnecting"));
  const barWrap = el("div", "esp-flash-bar");
  const barFill = el("div", "esp-flash-fill");
  barWrap.append(barFill);
  box.replaceChildren(status, barWrap);

  const say = (key, ...args) => {
    status.textContent = t(key, ...args);
    if (key === "esp32.flashWriting") barFill.style.width = `${args[1]}%`;
  };
  say.text = t;

  button.disabled = true;
  let found = false, slow;
  const track = Object.assign((key, ...args) => { found = true; clearTimeout(slow); say(key, ...args); }, { text: t });
  try {
    const port = await asked;
    slow = setTimeout(() => { if (!found) status.textContent = t("esp32.flashSlow"); }, SLOW_MS);
    const esptool = await loadEsptool();
    const label = await flashBoard({
      esptool, port, app, say: track,
      mayErase: (board) => window.confirm(t("esp32.flashFullConfirm", board)),
    });
    if (label === null) { tell("esp32.flashKept"); return; }
    barFill.style.width = "100%";
    status.textContent = t("esp32.flashDone", label);
  } catch (err) {
    // The port window was closed, mostly because the board was not in it.
    if (err?.name === "NotFoundError") tell("esp32.flashNoPort");
    else {
      barWrap.hidden = true;
      status.textContent = t("esp32.flashFail", err?.message || String(err)) + (found ? "" : `\n${t("esp32.flashSlow")}`);
    }
  } finally {
    clearTimeout(slow);
    button.disabled = false;
  }
}
