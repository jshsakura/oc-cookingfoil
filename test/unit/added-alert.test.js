import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// The "new game" alert: a first look and a rescan tell nothing, files that arrive together are one
// message with each game's files under it, and a moved or converted file is not a new one.
process.env.COOK_DATA_DIR = mkdtempSync(path.join(tmpdir(), "cook-added-"));
process.env.COOK_TELEGRAM_BOT_TOKEN = "";
process.env.COOK_TELEGRAM_CHAT_ID = "";
const integrations = await import("../../src/security/integrations.js");
const alerts = await import("../../src/helpers/alerts.js");
const { createAddedWatch } = await import("../../src/meta/added-service.js");

integrations.save("telegram", { botToken: "123456789:" + "A".repeat(35), chatId: "-100123" });

const GB = 1e9;
const ZELDA = "0100AAAA00000000";
const base = (id, name, extra = {}) => ({ rel: `${name} [${id}][v0].nsp`, name, size: 4 * GB, kind: "base", titleId: id, baseTitleId: id, version: 0, ...extra });
const update = (id, name, version) => ({ rel: `${name} [${id.slice(0, -3)}800][v${version}].nsp`, name, size: GB / 2, kind: "update", titleId: `${id.slice(0, -3)}800`, baseTitleId: id, version });

function capture() {
  const sent = [];
  alerts.setFetchForTests(async (url, opts) => {
    sent.push({ method: url.split("/").pop(), body: JSON.parse(opts.body) });
    return { json: async () => ({ ok: true }) };
  });
  return sent;
}

let n = 0;
function watchOver(files, stateFile = path.join(process.env.COOK_DATA_DIR, `known-${++n}.json`)) {
  const library = { files, stateFile };
  const watch = createAddedWatch({ catalog: () => library.files, stateFile });
  library.look = () => watch.onLibraryUpdate();
  return library;
}

const endWindow = async () => {
  await alerts.flushForTests("added");
  await new Promise((r) => setImmediate(r));
};

test("the first look, a rescan and a restart tell nothing", async () => {
  const sent = capture();
  const library = watchOver([base(ZELDA, "Zelda"), base("0100BBBB00000000", "Mario")]);
  library.look();
  library.look();
  await endWindow();
  watchOver(library.files, library.stateFile).look();
  await endWindow();
  assert.equal(sent.length, 0);
});

test("an empty games folder is no first look", async () => {
  const sent = capture();
  const library = watchOver([]);
  library.look();
  library.files = [base(ZELDA, "Zelda")];
  library.look();
  await endWindow();
  assert.equal(sent.length, 0);
});

test("a base and its update that arrive apart are one message under the game", async () => {
  const sent = capture();
  const library = watchOver([base("0100BBBB00000000", "Mario")]);
  library.look();
  library.files = [...library.files, base(ZELDA, "Zelda")];
  library.look();
  assert.equal(sent.length, 0, "held until the window ends");
  library.files = [...library.files, update(ZELDA, "Zelda", 65536)];
  library.look();
  await endWindow();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "sendMessage");
  assert.equal(sent[0].body.text, [
    "🎮 새 게임 추가 · CookingFoil",
    "",
    "게임 1개의 새 파일 2개가 라이브러리에 들어왔습니다.",
    "",
    "Zelda",
    "- 본편: 4.00 GB",
    "- 업데이트 v65536: 500.0 MB",
    `타이틀 ID: ${ZELDA}`,
  ].join("\n"));
});

test("a batch is one message, and a file nobody can name is told by its file name", async () => {
  const sent = capture();
  const library = watchOver([base("0100BBBB00000000", "Mario")]);
  library.look();
  const dlc = (i) => ({ rel: `d${i}.nsp`, name: `Pack ${i}`, size: GB / 10, kind: "dlc", titleId: `0100AAAA0000100${i}`, baseTitleId: ZELDA, version: 0 });
  library.files = [
    ...library.files,
    update(ZELDA, "Zelda", 131072),
    dlc(1), dlc(2), dlc(3), dlc(4),
    { rel: "incoming/mystery dump.nsp", name: "mystery dump", size: GB, kind: null, titleId: null, baseTitleId: null, version: null },
  ];
  library.look();
  await endWindow();
  assert.equal(sent.length, 1);
  const { text } = sent[0].body;
  assert.match(text, /게임 2개의 새 파일 6개가/);
  assert.match(text, /\n\nmystery dump\.nsp\n- 본편: 1\.00 GB\n\nZelda\n- 업데이트 v131072: 500\.0 MB\n- DLC 4개: 400\.0 MB\n타이틀 ID: 0100AAAA00000000$/);
});

test("a move, an NSZ conversion and a file that comes back are not new", async () => {
  const sent = capture();
  const zelda = base(ZELDA, "Zelda");
  const loose = { rel: "loose.nsp", name: "loose", size: GB, kind: null, titleId: null, baseTitleId: null, version: null };
  const library = watchOver([zelda, loose]);
  library.look();
  library.files = [{ ...zelda, rel: `Zelda/${zelda.rel.replace(".nsp", ".nsz")}` }, { ...loose, rel: "Loose/loose.nsz" }];
  library.look();
  library.files = [zelda];
  library.look();
  library.files = [zelda, loose];
  library.look();
  await endWindow();
  assert.equal(sent.length, 0);
});

test("a file added while the server was down is told at the next start, once", async () => {
  const sent = capture();
  const before = watchOver([base("0100BBBB00000000", "Mario")]);
  before.look();
  const after = watchOver([...before.files, base(ZELDA, "Zelda")], before.stateFile);
  after.look();
  await endWindow();
  after.look();
  await endWindow();
  assert.equal(sent.length, 1);
});

test("the event left off sends nothing, and switching it on tells nothing old", async () => {
  integrations.save("telegram", { botToken: "", chatId: "-100123", events: "server" });
  const sent = capture();
  const library = watchOver([base("0100BBBB00000000", "Mario")]);
  library.look();
  library.files = [...library.files, base(ZELDA, "Zelda")];
  library.look();
  await endWindow();
  integrations.save("telegram", { botToken: "", chatId: "-100123", events: "added" });
  library.look();
  await endWindow();
  assert.equal(sent.length, 0);
});

test("a picture that Telegram refuses falls back to the words alone", async () => {
  integrations.save("telegram", { botToken: "", chatId: "-100123", events: "added" });
  const methods = [];
  alerts.setFetchForTests(async (url) => {
    methods.push(url.split("/").pop());
    return { json: async () => ({ ok: !url.endsWith("sendPhoto") }) };
  });
  alerts.alert("added", "x", { photo: "https://example.com/cover.jpg" });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(methods, ["sendPhoto", "sendMessage"]);
});

// The real library cache and titledb store: a file dropped in after the first scan is announced
// once with titledb's facts and cover; the scan of 1 file before it and the rescan are not.
const PROBE = `
  import fs from "node:fs";
  import path from "node:path";
  const integrations = await import("../../src/security/integrations.js");
  const alerts = await import("../../src/helpers/alerts.js");
  const titledb = await import("../../src/meta/titledb-store.js");
  const libraryCache = await import("../../src/meta/library-cache.js");
  const added = await import("../../src/meta/added-service.js");
  integrations.save("telegram", { botToken: "123456789:" + "A".repeat(35), chatId: "-100123" });
  const sent = [];
  alerts.setFetchForTests(async (url, opts) => {
    sent.push({ method: url.split("/").pop(), ...JSON.parse(opts.body) });
    return { json: async () => ({ ok: true }) };
  });
  await titledb.load();
  await libraryCache.get();
  added.start();
  const alive = setInterval(() => {}, 1000);
  const rescan = async () => {
    const rebuilt = new Promise((resolve) => libraryCache.onUpdate(resolve));
    libraryCache.invalidate({ rescan: true });
    await rebuilt;
  };
  await rescan();
  fs.writeFileSync(path.join(process.env.COOK_GAMES_DIR, "Zelda [0100000000020000][v0].nsp"), "x".repeat(2000));
  await rescan();
  await alerts.flushForTests("added");
  await new Promise((r) => setImmediate(r));
  clearInterval(alive);
  process.stdout.write(JSON.stringify(sent));
  await libraryCache.stop();
`;

test("wired to the library: only the file that arrived, with titledb's facts and its cover", () => {
  const games = mkdtempSync(path.join(tmpdir(), "cook-games-"));
  const data = mkdtempSync(path.join(tmpdir(), "cook-data-"));
  mkdirSync(path.join(data, "titledb"));
  writeFileSync(path.join(games, "Mario [0100000000010000][v0].nsp"), "x");
  writeFileSync(path.join(data, "titledb", "KR.ko.json"), JSON.stringify({
    1: { id: "0100000000020000", name: "젤다의 전설", publisher: "Example Publisher", releaseDate: 20240301, category: ["Action"], numberOfPlayers: 4, languages: ["ko", "en"], iconUrl: "https://example.com/cover.jpg" },
  }));
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", PROBE], {
    cwd: import.meta.dirname,
    env: { ...process.env, COOK_GAMES_DIR: games, COOK_DATA_DIR: data, COOK_EXTRACT_ICONS: "off" },
    encoding: "utf-8",
    timeout: 30_000,
  });
  const sent = JSON.parse(out);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].method, "sendPhoto");
  assert.equal(sent[0].photo, "https://example.com/cover.jpg");
  assert.equal(sent[0].caption, [
    "🎮 새 게임 추가 · CookingFoil",
    "",
    "게임 1개의 새 파일 1개가 라이브러리에 들어왔습니다.",
    "",
    "젤다의 전설",
    "- 본편: 2 KB",
    "타이틀 ID: 0100000000020000",
    "2024-03-01 발매 · Example Publisher · 액션 · 최대 4인 · 한국어 지원",
  ].join("\n"));
});
