/**
 * Browser-side Web Serial initial installer for ESP32 firmware items in CookingFoil.
 * Dynamically imports the self-hosted esptool-js bundle (/assets/esptool.js),
 * detects the connected chip and flash size (16MB 1.75 vs 32MB 1.75C), selects the
 * matching partition table automatically, and flashes bootloader + partitions + OS + safe updater.
 */

let esptoolPromise = null;
const loadEsptool = () => (esptoolPromise ??= import("/assets/esptool.js"));

const toBinaryString = (bytes) => {
  let out = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return out;
};

const normChip = (name) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

const flashSizeKey = (kb) => {
  if (!Number.isFinite(kb) || kb <= 0) return null;
  const mb = Math.round(kb / 1024);
  return `${mb}mb`;
};

async function fetchPart(url) {
  const r = await fetch(url, { credentials: "same-origin" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/**
 * Runs a Web Serial clean install for `app`, rendering live progress in `box` and disabling `button` while busy.
 */
export async function runEsp32UsbInstall(button, box, app, t) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  box.hidden = false;
  if (!("serial" in navigator)) {
    box.replaceChildren(el("p", "esp-flash-note", t("esp32.flashNoSerial")));
    return;
  }

  const flash = app.flash ?? null;
  const hasFull = Boolean(flash?.bootloader && flash?.partitions && flash?.ota_data);
  if (hasFull && !window.confirm(t("esp32.flashFullConfirm"))) {
    box.hidden = true;
    return;
  }

  const fileUrl = (name) => {
    const f = (app.files ?? []).find((x) => x.path === name);
    return f?.url || `/api/homebrew/${encodeURIComponent(app.id)}/file?path=${encodeURIComponent(name)}`;
  };

  const status = el("div", "esp-flash-status", t("esp32.flashConnecting"));
  const barWrap = el("div", "esp-flash-bar");
  const barFill = el("div", "esp-flash-fill");
  barWrap.append(barFill);
  box.replaceChildren(status, barWrap);

  button.disabled = true;
  let transport = null;
  try {
    const { ESPLoader, Transport } = await loadEsptool();
    const port = await navigator.serial.requestPort();
    transport = new Transport(port, true);
    const loader = new ESPLoader({
      transport,
      baudrate: 460800,
      romBaudrate: 115200,
      terminal: { clean() {}, writeLine() {}, write() {} },
    });

    const chipName = await loader.main();
    if (app.chip && normChip(chipName) !== normChip(app.chip)) {
      throw new Error(t("esp32.flashWrongChip", chipName, app.chip.toUpperCase()));
    }

    const flashKb = await loader.getFlashSize();
    const sizeKey = flashSizeKey(flashKb);
    const sizeMb = sizeKey ? sizeKey.toUpperCase() : "?";
    const partChoice = hasFull && sizeKey ? flash.partitions[sizeKey] : null;
    if (hasFull && !partChoice) {
      throw new Error(t("esp32.flashUnknownSize", sizeMb));
    }

    const label = partChoice?.label ? `${chipName} · ${partChoice.label}` : `${chipName} · ${sizeMb}`;
    status.textContent = t("esp32.flashDetected", label);

    const plan = [];
    if (hasFull) {
      plan.push({ offset: parseInt(flash.bootloader.offset, 16), url: fileUrl(flash.bootloader.file) });
      plan.push({ offset: parseInt(flash.partitions.offset, 16), url: fileUrl(partChoice.file) });
      plan.push({ offset: parseInt(flash.ota_data.offset, 16), url: fileUrl(flash.ota_data.file) });
      plan.push({ offset: parseInt(flash.app_offset || "0x20000", 16), url: app.download_url });
      if (flash.updater) {
        plan.push({ offset: parseInt(flash.updater.offset, 16), url: fileUrl(flash.updater.file) });
      }
    } else {
      plan.push({ offset: parseInt(flash?.app_offset || "0x20000", 16), url: app.download_url });
    }

    status.textContent = t("esp32.flashFetching", label);
    const fileArray = [];
    let totalBytes = 0;
    for (const item of plan) {
      const bytes = await fetchPart(item.url);
      totalBytes += bytes.length;
      fileArray.push({ data: toBinaryString(bytes), address: item.offset, size: bytes.length });
    }

    let doneBefore = 0;
    let lastIdx = -1;
    await loader.writeFlash({
      fileArray,
      flashSize: hasFull && sizeKey ? sizeKey.toUpperCase() : "keep",
      flashMode: "keep",
      flashFreq: "keep",
      eraseAll: hasFull,
      compress: true,
      reportProgress(fileIndex, written, total) {
        if (fileIndex !== lastIdx) {
          doneBefore = fileArray.slice(0, fileIndex).reduce((n, f) => n + f.size, 0);
          lastIdx = fileIndex;
        }
        const pct = totalBytes > 0 ? Math.min(100, Math.round(((doneBefore + written) / totalBytes) * 100)) : Math.round((written / Math.max(1, total)) * 100);
        barFill.style.width = `${pct}%`;
        status.textContent = t("esp32.flashWriting", label, pct);
      },
    });

    barFill.style.width = "100%";
    await loader.after("hard_reset");
    status.textContent = t("esp32.flashDone", label);
  } catch (err) {
    if (err?.name === "NotFoundError") {
      box.hidden = true;
      box.replaceChildren();
    } else {
      barWrap.hidden = true;
      status.textContent = t("esp32.flashFail", err?.message || String(err));
    }
  } finally {
    try { await transport?.disconnect(); } catch { /* port already closed */ }
    button.disabled = false;
  }
}
