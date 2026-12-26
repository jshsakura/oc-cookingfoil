import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "cf-device-speech-"));
Object.assign(process.env, {
  COOK_DATA_DIR: data,
  COOK_GAMES_DIR: path.join(data, "games"),
  COOK_DEVICE_PAIRING: "true",
  COOK_DEVICE_AUTO_APPROVE: "false",
  COOK_AUTH_USERS: "alice:alice-password",
  COOK_TITLEDB_AUTO_FETCH: "false",
  COOK_PUBLIC_BASE_URL: "",
});

const { default: express } = await import("express");
const { createKeyRate } = await import("../../src/security/key-rate.js");
const { default: deviceSpeechRouter, BODY_MAX_BYTES, MAX_PCM_BYTES, MAX_SECONDS, RATE_MAX, RATE_WINDOW_MS } = await import("../../src/routes/device-speech.js");
const { createSpeechService, parseWav } = await import("../../src/speech/service.js");
const store = await import("../../src/security/store.js");
const { hashAccessKey } = await import("../../src/security/pairing.js");
const { default: pairingGate } = await import("../../src/security/pairing-gate.js");
const { default: authGuard } = await import("../../src/security/auth-guard.js");

const KEY_A = "A".repeat(64);
const KEY_B = "B".repeat(64);
const servers = [];

after(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  fs.rmSync(data, { recursive: true, force: true });
});

/** Builds a RIFF/WAVE buffer with the requested PCM parameters and signed 16-bit sample values. */
function makeWav({ sampleRate = 16000, channels = 1, bitsPerSample = 16, audioFormat = 1, pcmBytes, amplitude = 2000, samples } = {}) {
  const byteLen = pcmBytes ?? (samples ? samples.length * 2 : 3200);
  const pcm = Buffer.alloc(byteLen);
  if (samples) {
    for (let i = 0; i < samples.length; i++) pcm.writeInt16LE(samples[i], i * 2);
  } else if (bitsPerSample === 16 && amplitude !== 0) {
    for (let i = 0; i + 1 < byteLen; i += 2) pcm.writeInt16LE((i / 2) % 2 === 0 ? amplitude : -amplitude, i);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(audioFormat, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28);
  header.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function start({
  enabled = true,
  engine,
  rate,
  ownerOf = (key) => (key === KEY_A ? { owner: "alice", name: "alice" } : null),
} = {}) {
  const calls = [];
  const defaultEngine = engine === undefined ? {
    name: "fake-stt",
    configured: () => true,
    async transcribe(input) {
      calls.push(input);
      return { text: input.lang === "ko" ? "젤다 게임 찾아줘" : "find zelda games" };
    },
  } : engine;
  const service = createSpeechService({ engine: () => defaultEngine });
  const app = express();
  app.use((req, _res, next) => {
    if (req.get("x-test-console")) req.pairedDevice = req.get("x-test-console");
    if (req.get("x-test-token")) req.apiToken = { id: "t1", owner: "alice" };
    if (req.get("x-test-web")) req.auth = { user: req.get("x-test-web") };
    if (req.get("x-test-account-session")) Object.assign(req, { sessionLane: true, sessionDevice: req.get("x-test-account-session"), auth: { user: "alice" } });
    next();
  });
  app.use("/api/device/speech", deviceSpeechRouter({ service: () => service, enabled: () => enabled, ownerOf, ...(rate ? { rate } : {}) }));
  const server = http.createServer(app);
  servers.push(server);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const root = `http://127.0.0.1:${server.address().port}`;
  const send = (body = makeWav(), { query = "", headers = {} } = {}) => fetch(`${root}/api/device/speech${query}`, {
    method: "POST",
    headers: { "content-type": "audio/wav", "x-test-console": KEY_A, ...headers },
    body,
  });
  return { root, send, calls, service };
}

test("only a paired console gets in: no keys, web sign-in, account session and automation token are 401; unbound console is 403", async () => {
  const s = await start();
  for (const [what, headers] of [
    ["no keys", { "x-test-console": "" }],
    ["a web sign-in", { "x-test-console": "", "x-test-web": "alice" }],
    ["an account session", { "x-test-console": "", "x-test-account-session": KEY_A }],
    ["an automation token", { "x-test-console": "", "x-test-token": "1" }],
    ["automation token with console", { "x-test-token": "1", "x-test-console": KEY_A }],
  ]) {
    const clean = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== ""));
    const res = await fetch(`${s.root}/api/device/speech`, { method: "POST", headers: { "content-type": "audio/wav", ...clean }, body: makeWav() });
    assert.equal(res.status, 401, what);
    assert.equal(res.headers.get("cache-control"), "no-store", what);
    assert.equal((await res.json()).error, "a paired console only", what);
  }
  const unbound = await s.send(makeWav(), { headers: { "x-test-console": KEY_B } });
  assert.equal(unbound.status, 403);
  assert.equal(unbound.headers.get("cache-control"), "no-store");
  assert.equal(s.calls.length, 0);
});

test("missing engine returns 503 with distinct code, while unauthenticated callers still get 401", async () => {
  const none = await start({ engine: null });
  const unconfigured = await start({ engine: { name: "unset", configured: () => false, async transcribe() { return { text: "x" }; } } });
  const disabled = await start({ enabled: false });

  for (const [what, s] of [["null engine", none], ["unconfigured engine", unconfigured], ["disabled route", disabled]]) {
    const res = await s.send(makeWav());
    assert.equal(res.status, 503, what);
    assert.equal(res.headers.get("cache-control"), "no-store", what);
    const body = await res.json();
    assert.equal(body.code, "not_configured", what);
    assert.equal(s.calls.length, 0, what);
  }

  const stranger = await fetch(`${none.root}/api/device/speech`, { method: "POST", headers: { "content-type": "audio/wav" }, body: makeWav() });
  assert.equal(stranger.status, 401);
});

test("valid 16kHz 16-bit mono PCM WAV returns { text }, obeys lang=ko|en, and saves no audio files", async () => {
  const beforeFiles = fs.readdirSync(data);
  const s = await start();
  const ko = await s.send(makeWav(), { query: "?lang=ko" });
  assert.equal(ko.status, 200);
  assert.equal(ko.headers.get("cache-control"), "no-store");
  assert.deepEqual(await ko.json(), { text: "젤다 게임 찾아줘" });
  assert.equal(s.calls[0].lang, "ko");
  assert.equal(s.calls[0].sampleRate, 16000);
  assert.equal(s.calls[0].channels, 1);
  assert.equal(s.calls[0].bitsPerSample, 16);

  const en = await s.send(makeWav(), { query: "?lang=en" });
  assert.equal(en.status, 200);
  assert.deepEqual(await en.json(), { text: "find zelda games" });

  const fromHeader = await s.send(makeWav(), { headers: { "accept-language": "ko-KR,ko;q=0.9" } });
  assert.equal(fromHeader.status, 200);
  assert.deepEqual(await fromHeader.json(), { text: "젤다 게임 찾아줘" });

  assert.deepEqual(fs.readdirSync(data), beforeFiles, "no audio files persisted in data dir");
});

test("length cap (> 15s / > 480000 PCM bytes or oversized body) returns 413 audio_too_long", async () => {
  assert.equal(MAX_SECONDS, 15);
  assert.equal(MAX_PCM_BYTES, 480_000);
  const s = await start();

  const exactMax = await s.send(makeWav({ pcmBytes: MAX_PCM_BYTES }));
  assert.equal(exactMax.status, 200, "exactly 15s passes");

  const overDuration = await s.send(makeWav({ pcmBytes: MAX_PCM_BYTES + 2 }));
  assert.equal(overDuration.status, 413);
  assert.equal(overDuration.headers.get("cache-control"), "no-store");
  assert.equal((await overDuration.json()).code, "audio_too_long");

  const overBody = await s.send(Buffer.alloc(BODY_MAX_BYTES + 1024, 0));
  assert.equal(overBody.status, 413);
  assert.equal((await overBody.json()).code, "audio_too_long");
  assert.equal(s.calls.length, 1);
});

test("empty or silent audio returns 422 empty_audio without burning rate quota for pre-engine silence", async () => {
  const s = await start({ rate: createKeyRate({ max: 1, windowMs: 60_000 }) });

  for (const [what, wav] of [
    ["empty body", Buffer.alloc(0)],
    ["zero PCM chunk", makeWav({ pcmBytes: 0 })],
    ["all-zero silence", makeWav({ pcmBytes: 3200, amplitude: 0 })],
    ["tiny noise floor", makeWav({ samples: [1, -2, 3, -1, 0, 2] })],
  ]) {
    const res = await s.send(wav);
    assert.equal(res.status, 422, what);
    assert.equal(res.headers.get("cache-control"), "no-store", what);
    assert.equal((await res.json()).code, "empty_audio", what);
  }
  assert.equal(s.calls.length, 0);

  // Engine returning blank text also distinguishes empty speech with 422 empty_audio.
  const blank = await start({ engine: { name: "blank", configured: () => true, async transcribe() { return { text: "   " }; } } });
  const blankRes = await blank.send(makeWav());
  assert.equal(blankRes.status, 422);
  assert.equal((await blankRes.json()).code, "empty_audio");

  // Pre-engine silent rejections consumed none of the 1-request rate allowance above.
  assert.equal((await s.send(makeWav())).status, 200);
});

test("malformed WAV or unsupported parameters return 400 with bad_lang / bad_audio", async () => {
  const s = await start();
  const badLang = await s.send(makeWav(), { query: "?lang=ja" });
  assert.equal(badLang.status, 400);
  assert.equal((await badLang.json()).code, "bad_lang");

  for (const [what, wav] of [
    ["garbage bytes", Buffer.from("not wav at all")],
    ["8kHz", makeWav({ sampleRate: 8000 })],
    ["stereo", makeWav({ channels: 2 })],
    ["8-bit", makeWav({ bitsPerSample: 8 })],
    ["non-PCM format", makeWav({ audioFormat: 3 })],
    ["odd PCM byte length", makeWav({ pcmBytes: 101 })],
  ]) {
    const res = await s.send(wav);
    assert.equal(res.status, 400, what);
    assert.equal((await res.json()).code, "bad_audio", what);
  }
  assert.equal(s.calls.length, 0);

  // parseWav supports extra chunks before data (e.g. JUNK/LIST).
  const fmt = Buffer.alloc(24);
  fmt.write("fmt ", 0, "ascii");
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8);
  fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(16000, 12);
  fmt.writeUInt32LE(32000, 16);
  fmt.writeUInt16LE(2, 20);
  fmt.writeUInt16LE(16, 22);
  const junk = Buffer.from("JUNK\x04\x00\x00\x00abcd", "binary");
  const dataHdr = Buffer.alloc(8);
  dataHdr.write("data", 0, "ascii");
  dataHdr.writeUInt32LE(4, 4);
  const pcm = Buffer.alloc(4);
  pcm.writeInt16LE(500, 0);
  pcm.writeInt16LE(-500, 2);
  const total = 4 + fmt.length + junk.length + dataHdr.length + pcm.length;
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(total, 4);
  riff.write("WAVE", 8, "ascii");
  const parsed = parseWav(Buffer.concat([riff, fmt, junk, dataHdr, pcm]));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.pcm.length, 4);
});

test("rate limit returns 429 rate_limited with Retry-After per console", async () => {
  assert.equal(RATE_MAX, 10);
  assert.equal(RATE_WINDOW_MS, 10 * 60 * 1000);
  const s = await start({ ownerOf: () => ({ owner: "alice", name: "alice" }) });
  for (let i = 0; i < RATE_MAX; i++) {
    assert.equal((await s.send(makeWav())).status, 200, `call ${i + 1}`);
  }
  const limited = await s.send(makeWav());
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.equal(limited.headers.get("cache-control"), "no-store");
  assert.equal((await limited.json()).code, "rate_limited");
  assert.equal(s.calls.length, RATE_MAX);

  const other = await s.send(makeWav(), { headers: { "x-test-console": KEY_B } });
  assert.equal(other.status, 200);
});

test("engine failure returns 502 speech_failed without leaking upstream secrets", async () => {
  const s = await start({
    engine: {
      name: "broken",
      configured: () => true,
      async transcribe() {
        throw new Error("upstream error token=sk-secret-value");
      },
    },
  });
  const res = await s.send(makeWav());
  assert.equal(res.status, 502);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const text = await res.text();
  assert.ok(!text.includes("sk-secret-value"));
  assert.equal(JSON.parse(text).code, "speech_failed");
});

test("behind real pairingGate and authGuard: only device keys or console session token are accepted", async () => {
  const calls = [];
  const service = createSpeechService({
    engine: () => ({
      name: "fake",
      configured: () => true,
      async transcribe(input) {
        calls.push(input);
        return { text: "ok" };
      },
    }),
  });
  const app = express();
  app.use(pairingGate(), authGuard());
  app.use("/api/device/speech", deviceSpeechRouter({ service: () => service, enabled: () => true }));
  const server = http.createServer(app);
  servers.push(server);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  store.approveDevice(KEY_A, { label: "handheld", addedBy: "alice", accessKeyHash: hashAccessKey("access-key-of-a") });
  const post = (headers) => fetch(`http://127.0.0.1:${server.address().port}/api/device/speech?lang=en`, {
    method: "POST",
    headers: { "content-type": "audio/wav", ...headers },
    body: makeWav(),
  });

  assert.equal((await post({})).status, 401);
  assert.equal((await post({ "X-Device-Key": KEY_A })).status, 401);
  assert.equal((await post({ "X-Device-Key": KEY_A, "X-Access-Key": "wrong" })).status, 401);
  assert.equal((await post({ Authorization: `Bearer cft_${"a".repeat(8)}_${"a".repeat(64)}` })).status, 401);
  assert.equal(calls.length, 0);

  const ok = await post({ "X-Device-Key": KEY_A, "X-Access-Key": "access-key-of-a" });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { text: "ok" });
});
