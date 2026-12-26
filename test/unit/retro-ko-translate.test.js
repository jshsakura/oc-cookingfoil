import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freePort } from "../support/free-port.js";
import { CONSOLE, seedConsole } from "../support/console.js";
import { adminSession } from "../support/web-session.js";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "cf-retro-ko-"));
Object.assign(process.env, {
  COOK_DATA_DIR: data,
  COOK_GAMES_DIR: path.join(data, "games"),
  COOK_RETRO_DIR: path.join(data, "retro"),
  COOK_DEVICE_PAIRING: "true",
  COOK_AUTH_USERS: "alice:alice-password",
  COOK_ADMIN_PASSWORD: "admin-password-123",
  COOK_RATING_SYNC: "false",
  COOK_RETRO_META: "false",
  COOK_TITLEDB_AUTO_FETCH: "false",
});

const store = await import("../../src/retro/meta/store.js");
const edits = await import("../../src/retro/meta/edits.js");
const sync = await import("../../src/retro/meta/sync.js");
const { descriptionIn } = await import("../../src/retro/meta/fields.js");
const { resetTranslator, translateBatch, translateDue } = await import("../../src/retro/meta/translate.js");
const { gameId } = await import("../../src/retro/catalog.js");

after(() => {
  store.reset();
  sync.reset();
  resetTranslator();
  edits.reload();
  fs.rmSync(data, { recursive: true, force: true });
});

const cfg = { baseUrl: "https://llm.example.com/v1", model: "m", apiKey: "sk-test-0000" };

test("translateBatch fills missing Korean descriptions via chat model without Wikipedia attribution", async () => {
  const dir = fs.mkdtempSync(path.join(data, "store-"));
  fs.writeFileSync(path.join(dir, "retro-meta.json"), JSON.stringify({
    version: 3,
    builtAt: Date.now(),
    games: {
      "snes/Chrono Trigger (USA)": { source: "launchbox", description: { en: "Time travel adventure." } },
      "snes/Has Wiki Untried (USA)": { source: "launchbox", wiki: "Example", description: { en: "Wiki first." } },
      "snes/No English (USA)": { source: "launchbox" },
    },
  }));
  store.load(dir);
  resetTranslator();

  const seen = [];
  const count = await translateBatch({
    llmConfig: () => cfg,
    async *stream({ messages }) {
      seen.push(messages.at(-1).content);
      yield { type: "text", delta: "시간 여행 모험입니다." };
      yield { type: "done" };
    },
  });

  assert.equal(count, 1);
  assert.deepEqual(seen, ["Time travel adventure."]);
  const saved = store.get("snes/Chrono Trigger (USA)");
  assert.equal(saved.description.ko, "시간 여행 모험입니다.");
  assert.equal(saved.koFrom, "llm");
  assert.equal(descriptionIn(saved, "ko"), "시간 여행 모험입니다.");

  const persisted = JSON.parse(fs.readFileSync(path.join(dir, "retro-meta.json"), "utf8"));
  assert.equal(persisted.games["snes/Chrono Trigger (USA)"].description.ko, "시간 여행 모험입니다.");
  assert.equal(persisted.games["snes/Chrono Trigger (USA)"].koFrom, "llm");

  // Second run skips already-translated record and un-tried wiki record.
  assert.equal(await translateBatch({ llmConfig: () => cfg, async *stream() { throw new Error("should not call"); } }), 0);
  store.reset();
});

test("translateDue and translateBatch never overwrite existing Korean descriptions or admin-written edits", async () => {
  store.reset({
    "snes/Game A": { source: "launchbox", description: { en: "English A.", ko: "기존 한국어." } },
    "snes/Game B": { source: "launchbox", description: { en: "English B." } },
    "snes/Game C": { source: "launchbox", description: { en: "English C." } },
  });
  resetTranslator();
  edits.set("snes/Game B", { description: { ko: "관리자가 직접 작성한 글." } });

  const due = translateDue(store.all(), Date.now());
  assert.deepEqual(due.map(([k]) => k), ["snes/Game C"]);

  // Simulate admin editing Game C while LLM translation is in flight.
  const count = await translateBatch({
    llmConfig: () => cfg,
    async *stream() {
      edits.set("snes/Game C", { description: { ko: "중간에 관리자가 저장." } });
      yield { type: "text", delta: "모델 번역." };
      yield { type: "done" };
    },
  });
  assert.equal(count, 0);
  assert.equal(edits.get("snes/Game C").description.ko, "중간에 관리자가 저장.");
  assert.equal(store.get("snes/Game C").description.ko, undefined);

  edits.set("snes/Game B", {});
  edits.set("snes/Game C", {});
  store.reset();
});

test("sync.tick auto-translates new games after koBatch while preserving koFrom=llm on rebuild and ignoring failures", async () => {
  const dir = fs.mkdtempSync(path.join(data, "tick-"));
  const games = [{ system: "snes", name: "New Game (USA)" }];
  const systems = { snes: { folder: "snes" } };
  store.reset({
    "snes/New Game (USA)": { source: "launchbox", description: { en: "Newly added retro game." } },
  }, Date.now());
  sync.reset();
  resetTranslator();

  const out = await sync.tick({
    dir,
    current: async () => ({ games, systems }),
    settings: () => ({ on: true }),
    pauseMs: 0,
    llmConfig: () => cfg,
    async *stream() {
      yield { type: "text", delta: "새로 등록된 레트로 게임입니다." };
      yield { type: "done" };
    },
  });
  assert.equal(out.translated, 1);
  assert.equal(store.get("snes/New Game (USA)").description.ko, "새로 등록된 레트로 게임입니다.");

  // mergeRecords preserves koFrom=llm when English text stays the same, drops if English text changes.
  const freshSame = { "snes/New Game (USA)": { source: "launchbox", description: { en: "Newly added retro game." } } };
  const freshDiff = { "snes/New Game (USA)": { source: "launchbox", description: { en: "Updated text." } } };
  assert.equal(sync.mergeRecords(store.all(), freshSame)["snes/New Game (USA)"].description.ko, "새로 등록된 레트로 게임입니다.");
  assert.equal(sync.mergeRecords(store.all(), freshDiff)["snes/New Game (USA)"].description.ko, undefined);

  // LLM error does not save broken text and backs off.
  store.reset({ "snes/Fail": { source: "launchbox", description: { en: "Fail text." } } }, Date.now());
  let calls = 0;
  assert.equal(await translateBatch({
    llmConfig: () => cfg,
    async *stream() {
      calls++;
      throw new Error("boom");
    },
  }), 0);
  assert.equal(store.get("snes/Fail").description.ko, undefined);
  assert.equal(await translateBatch({ llmConfig: () => cfg, async *stream() { calls++; } }), 0);
  assert.equal(calls, 1);

  store.reset();
  sync.reset();
});

test("GET /api/retro/games/:id never waits for or triggers lazy translation on request", async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const retroDir = fs.mkdtempSync(path.join(data, "route-retro-"));
  const appData = fs.mkdtempSync(path.join(data, "route-data-"));
  fs.mkdirSync(path.join(retroDir, "roms/snes"), { recursive: true });
  fs.mkdirSync(path.join(appData, "games"), { recursive: true });
  fs.writeFileSync(path.join(retroDir, "roms/snes/Chrono Trigger (USA).sfc"), "CT");
  fs.writeFileSync(path.join(appData, "retro-meta.json"), JSON.stringify({
    version: 3,
    builtAt: Date.now(),
    games: {
      "snes/Chrono Trigger (USA)": { source: "launchbox", description: { en: "Save the world across eras." } },
    },
  }));
  await seedConsole(appData);

  const llmCalls = [];
  const httpMod = await import("node:http");
  const llmServer = httpMod.createServer(async (req, res) => {
    llmCalls.push(req.url);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end("data: [DONE]\n\n");
  });
  await new Promise((r) => llmServer.listen(0, "127.0.0.1", r));

  const { spawn } = await import("node:child_process");
  const server = spawn(process.execPath, ["./src/index.js"], {
    cwd: path.join(import.meta.dirname, "../.."),
    env: {
      ...process.env,
      COOK_PORT: String(port),
      COOK_DATA_DIR: appData,
      COOK_GAMES_DIR: path.join(appData, "games"),
      COOK_RETRO_DIR: retroDir,
      COOK_AUTH_USERS: "alice:alice-password",
      COOK_ADMIN_PASSWORD: "admin-password-123",
      COOK_TITLEDB_AUTO_FETCH: "false",
      COOK_RATING_SYNC: "false",
      COOK_RETRO_META: "false",
      COOK_CHAT_LLM_BASE_URL: `http://127.0.0.1:${llmServer.address().port}/v1`,
      COOK_CHAT_LLM_MODEL: "test-model",
      COOK_CHAT_LLM_API_KEY: "sk-test-retro-key",
    },
    stdio: "ignore",
  });
  try {
    for (let i = 0; i < 240; i++) {
      try {
        if ((await fetch(`${base}/healthz`)).ok) break;
      } catch {
        // waiting for boot
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    const ctId = gameId("snes", "Chrono Trigger (USA).sfc");
    const res = await (await fetch(`${base}/api/retro/games/${ctId}`, { headers: { ...CONSOLE, "Accept-Language": "ko" } })).json();
    assert.equal(res.description, "Save the world across eras.");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(llmCalls.length, 0, "GET /api/retro/games/:id does not call the LLM");

    // Admin session check works cleanly too.
    const admin = await adminSession(base, "alice", "alice-password", "admin-password-123");
    assert.ok(admin.cookie || admin.Cookie || Object.keys(admin).length > 0);
  } finally {
    server.kill("SIGKILL");
    await new Promise((r) => llmServer.close(r));
  }
});
