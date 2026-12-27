/**
 * Browser-side Web Serial flasher for ESP32 firmware items in CookingFoil.
 * Dynamically imports the self-hosted esptool-js bundle (/assets/esptool.js),
 * detects the connected chip and flash size (16MB vs 32MB), selects the
 * matching partition table automatically, and flashes with live progress.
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
 * Mounts the Web Serial installer controls into `container` for an ESP32 firmware item `app`.
 * `t` is the page's i18n lookup function.
 */
export function mountEsp32Flasher(container, app, t) {
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const wrap = el("div", "esp-flash");
  if (!("serial" in navigator)) {
    wrap.append(el("p", "esp-flash-note", t("esp32.flashNoSerial")));
    container.append(wrap);
    return;
  }

  const flash = app.flash ?? null;
  const hasFull = Boolean(flash?.bootloader && flash?.partitions && flash?.ota_data);
  const fileUrl = (name) => {
    const f = (app.files ?? []).find((x) => x.path === name);
    return f?.url || `/api/homebrew/${encodeURIComponent(app.id)}/file?path=${encodeURIComponent(name)}`;
  };

  const actions = el("div", "esp-flash-actions");
  const btnUpdate = el("button", "btn primary", t("esp32.flashUpdate"));
  btnUpdate.type = "button";
  actions.append(btnUpdate);

  let btnFull = null;
  if (hasFull) {
    btnFull = el("button", "btn", t("esp32.flashFull"));
    btnFull.type = "button";
    actions.append(btnFull);
  }

  const note = el("p", "esp-flash-note", hasFull ? t("esp32.flashFullNote") : "");
  const status = el("div", "esp-flash-status");
  const barWrap = el("div", "esp-flash-bar");
  const barFill = el("div", "esp-flash-fill");
  barWrap.append(barFill);
  barWrap.hidden = true;

  wrap.append(actions);
  if (hasFull) wrap.append(note);
  wrap.append(status, barWrap);
  container.append(wrap);

  let busy = false;
  const setBusy = (on) => {
    busy = on;
    btnUpdate.disabled = on;
    if (btnFull) btnFull.disabled = on;
  };

  async function run(fullInstall) {
    if (busy) return;
    if (fullInstall && !window.confirm(t("esp32.flashFullConfirm"))) return;
    setBusy(true);
    barWrap.hidden = false;
    barFill.style.width = "0%";
    status.textContent = t("esp32.flashConnecting");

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
      const partChoice = fullInstall && sizeKey ? flash?.partitions?.[sizeKey] : null;
      if (fullInstall && !partChoice) {
        throw new Error(t("esp32.flashUnknownSize", sizeMb));
      }

      const label = partChoice?.label ? `${chipName} · ${partChoice.label}` : `${chipName} · ${sizeMb}`;
      status.textContent = t("esp32.flashDetected", label);

      const plan = [];
      if (fullInstall) {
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
        flashSize: fullInstall && sizeKey ? sizeKey.toUpperCase() : "keep",
        flashMode: "keep",
        flashFreq: "keep",
        eraseAll: fullInstall,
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
        status.textContent = "";
        barWrap.hidden = true;
      } else {
        status.textContent = t("esp32.flashFail", err?.message || String(err));
      }
    } finally {
      try { await transport?.disconnect(); } catch { /* port already closed */ }
      setBusy(false);
    }
  }

  btnUpdate.addEventListener("click", () => run(false));
  if (btnFull) btnFull.addEventListener("click", () => run(true));
}
