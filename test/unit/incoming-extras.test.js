import { test } from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_SYSTEMS } from "../../src/retro/systems.js";
import { EXTRA_REASONS, planExtras, setFolderOf } from "../../src/meta/incoming-extras.js";
import { REASONS, createOrganizer } from "../../src/meta/library-organize.js";
import { createIdentifier } from "../../src/meta/file-identity.js";

const items = (...rels) => rels.map((rel) => ({ rel }));
const plan = (rels, refs = new Map()) => planExtras({ items: items(...rels), refs, systems: DEFAULT_SYSTEMS });

test("a ROM goes to the system the folder it was dropped in chose", () => {
  const p = plan(["snes/Chrono.zip", "PlayStation/Game.chd", "Super Nintendo/F-Zero.smc", "gba/받은 것/Golden Sun.gba"]);
  assert.deepEqual(p.moves.map((m) => [m.from, m.to]), [
    ["gba/받은 것/Golden Sun.gba", "roms/gba/Golden Sun.gba"],
    ["PlayStation/Game.chd", "roms/ps1/Game.chd"],
    ["snes/Chrono.zip", "roms/snes/Chrono.zip"],
    ["Super Nintendo/F-Zero.smc", "roms/snes/F-Zero.smc"],
  ]);
  assert.ok(p.moves.every((m) => m.root === "retro"));
});

test("an extension only one console uses picks it, wherever the file was dropped", () => {
  const p = plan(["받은 것/Golden Sun.gba", "snes/Golden Sun 2.gba", "snes/Chrono.sfc", "Mother 3.gba"]);
  assert.deepEqual(p.moves.map((m) => [m.from, m.to]), [
    ["Mother 3.gba", "roms/gba/Mother 3.gba"],
    ["snes/Chrono.sfc", "roms/snes/Chrono.sfc"],
    ["snes/Golden Sun 2.gba", "roms/gba/Golden Sun 2.gba"],
    ["받은 것/Golden Sun.gba", "roms/gba/Golden Sun.gba"],
  ]);
  assert.deepEqual(p.held, []);
});

test("a file several consoles take stays outside a system folder, and so does what is no ROM", () => {
  const p = plan(["loose.zip", "cover.png", "readme.txt", "snes/notes.txt", "Monkey/monkey.scummvm", "atmosphere/contents/0100AAAA00010000/romfs/a.bin"]);
  const why = Object.fromEntries(p.held.map((h) => [h.rel, h.reason]));
  assert.equal(why["loose.zip"], EXTRA_REASONS.noSystem);
  assert.equal(why["cover.png"], EXTRA_REASONS.noSystem, "a picture is never taken for a PICO-8 cart");
  assert.equal(why["readme.txt"], EXTRA_REASONS.unknown);
  assert.equal(why["snes/notes.txt"], EXTRA_REASONS.unknown);
  assert.equal(why["Monkey/monkey.scummvm"], EXTRA_REASONS.scummvm);
  assert.equal(why["atmosphere/contents/0100AAAA00010000/romfs/a.bin"], EXTRA_REASONS.patch);
  assert.deepEqual(p.moves, []);
});

test("a .cue takes its tracks along into a folder of its own; a missing track holds it", () => {
  const refs = new Map([["ps1/FF7/FF7 (Disc 1).cue", ["ps1/FF7/FF7 (Disc 1).bin"]], ["ps1/Bad.cue", ["ps1/Bad.bin"]]]);
  const p = plan(["ps1/FF7/FF7 (Disc 1).cue", "ps1/FF7/FF7 (Disc 1).bin", "ps1/Bad.cue"], refs);
  assert.deepEqual(p.moves.map((m) => m.to), ["roms/ps1/FF7 (Disc 1)/FF7 (Disc 1).cue", "roms/ps1/FF7 (Disc 1)/FF7 (Disc 1).bin"]);
  assert.deepEqual(p.held.map((h) => [h.rel, h.reason]), [["ps1/Bad.cue", EXTRA_REASONS.missingPart]]);
});

test("a lone .nro goes to a homebrew folder of its own; one with files beside it stays", () => {
  const p = plan(["Tool.nro", "apps/Other.nro", "port/game.nro", "port/data.dat"]);
  assert.deepEqual(p.moves.map((m) => [m.root, m.to]), [["homebrew", "Other/Other.nro"], ["homebrew", "Tool/Tool.nro"]]);
  assert.deepEqual(p.held.map((h) => [h.rel, h.reason]), [["port/data.dat", EXTRA_REASONS.unknown], ["port/game.nro", EXTRA_REASONS.homebrewFolder]]);
  assert.equal(setFolderOf("a:b?.nro"), "ab");
});

test("a sweep copies ROMs and apps to their folders on another root and never replaces one", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cook-extra-"));
  const old = (Date.now() - 10 * 60_000) / 1000;
  const put = (rel, body = rel) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
    fs.utimesSync(abs, old, old);
  };
  try {
    put("incoming/gba/Golden Sun.gba", "new");
    put("incoming/snes/Kept.sfc", "dropped");
    put("retro/roms/snes/Kept.sfc", "already");
    put("incoming/Tool.nro");
    put("incoming/ps1/G/G.cue", 'FILE "G.bin" BINARY');
    put("incoming/ps1/G/G.bin");
    let rescans = 0;
    const org = createOrganizer({
      incomingDir: path.join(root, "incoming"),
      romsDir: path.join(root, "games"),
      retroDir: path.join(root, "retro"),
      homebrewDir: path.join(root, "homebrew"),
      systems: () => DEFAULT_SYSTEMS,
      readRefs: async () => ["G.bin"],
      romsRels: async () => [],
      ...createIdentifier({ readIdentity: async () => null, readTicketNames: async () => [] }),
      nameOf: () => null,
      begin: () => ({ step() {}, done() {} }),
      rescan: () => {},
      rescanRetro: () => { rescans++; },
      rescanHomebrew: () => { rescans++; },
    });
    const { moved } = await org.sweep();
    assert.equal(moved, 4);
    assert.equal(fs.readFileSync(path.join(root, "retro/roms/gba/Golden Sun.gba"), "utf8"), "new");
    assert.ok(fs.existsSync(path.join(root, "retro/roms/ps1/G/G.bin")));
    assert.ok(fs.existsSync(path.join(root, "homebrew/Tool/Tool.nro")));
    assert.equal(fs.readFileSync(path.join(root, "retro/roms/snes/Kept.sfc"), "utf8"), "already", "never replaced");
    assert.deepEqual(org.view().held.map((h) => [h.rel, h.reason]), [["snes/Kept.sfc", REASONS.taken]]);
    assert.equal(rescans, 2);
    assert.deepEqual(fs.readdirSync(path.join(root, "incoming/snes")), ["Kept.sfc"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("files are taken in the same order whatever language the server runs in", () => {
  const script = `import { planExtras } from "./src/meta/incoming-extras.js";
    import { DEFAULT_SYSTEMS } from "./src/retro/systems.js";
    const items = ["받은 것/A.gba", "B.gba"].map((rel) => ({ rel }));
    console.log(JSON.stringify(planExtras({ items, refs: new Map(), systems: DEFAULT_SYSTEMS }).moves.map((m) => m.from)));`;
  for (const locale of ["ko_KR.UTF-8", "en_US.UTF-8"]) {
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: path.resolve(import.meta.dirname, "../.."), env: { ...process.env, LC_ALL: locale }, encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(out), ["B.gba", "받은 것/A.gba"], locale);
  }
});
