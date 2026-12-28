import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import express from "express";
import { BLOCK_BYTES, BLOCK_SAMPLES, packer, resampler, VOICE_RATE, voiceHead } from "../../src/speech/adpcm.js";
import { sayAloud } from "../../src/speech/voice.js";
import { line, readMessage } from "../../src/speech/wyoming.js";
import deviceVoiceRouter, { RATE_MAX, TEXT_MAX } from "../../src/routes/device-voice.js";

const servers = [];
after(() => servers.forEach((s) => s.close()));
const listen = async (server) => {
  servers.push(server);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return server.address().port;
};

const sine = (rate, hertz, seconds, loud = 12000) => Int16Array.from({ length: rate * seconds }, (_, i) => Math.round(Math.sin((2 * Math.PI * hertz * i) / rate) * loud));
const strength = (s, hertz) => {
  let a = 0;
  let b = 0;
  s.forEach((v, i) => { a += v * Math.sin((2 * Math.PI * hertz * i) / VOICE_RATE); b += v * Math.cos((2 * Math.PI * hertz * i) / VOICE_RATE); });
  return (2 * Math.hypot(a, b)) / s.length;
};
// What the console does with a block, written again from the format's own description.
const STEP = "7 8 9 10 11 12 13 14 16 17 19 21 23 25 28 31 34 37 41 45 50 55 60 66 73 80 88 97 107 118 130 143 157 173 190 209 230 253 279 307 337 371 408 449 494 544 598 658 724 796 876 963 1060 1166 1282 1411 1552 1707 1878 2066 2272 2499 2749 3024 3327 3660 4026 4428 4871 5358 5894 6484 7132 7845 8630 9493 10442 11487 12635 13899 15289 16818 18500 20350 22385 24623 27086 29794 32767".split(" ").map(Number);
function unpack(buf) {
  const out = [];
  for (let b = 0; b < buf.length; b += BLOCK_BYTES) {
    let value = buf.readInt16LE(b);
    let index = buf[b + 2];
    out.push(value);
    for (let i = 4; i < BLOCK_BYTES; i++) for (const code of [buf[b + i] & 15, buf[b + i] >> 4]) {
      const s = STEP[index];
      const by = (s >> 3) + (code & 4 ? s : 0) + (code & 2 ? s >> 1 : 0) + (code & 1 ? s >> 2 : 0);
      value = Math.max(-32768, Math.min(32767, value + (code & 8 ? -by : by)));
      index = Math.max(0, Math.min(88, index + [-1, -1, -1, -1, 2, 4, 6, 8][code & 7]));
      out.push(value);
    }
  }
  return out;
}

test("what is packed unpacks to the same sound, however it was cut up", () => {
  const sound = sine(VOICE_RATE, 440, 1);
  const whole = packer();
  const once = Buffer.concat([whole.push(sound), whole.end()]);
  const parts = packer();
  const cut = [];
  for (let i = 0; i < sound.length; i += 777) cut.push(parts.push(sound.slice(i, i + 777)));
  assert.deepEqual(Buffer.concat([...cut, parts.end()]), once);
  assert.equal(once.length % BLOCK_BYTES, 0);
  assert.equal(once.length / BLOCK_BYTES, Math.ceil(sound.length / BLOCK_SAMPLES));
  const back = unpack(once);
  const off = Math.max(...Array.from(sound).slice(600).map((v, i) => Math.abs(v - back[i + 600])));
  assert.ok(off < 900, `off by ${off}`);
});

for (const from of [44100, 22050, 24000, 8000, 16000]) {
  test(`${from} Hz comes to 16 kHz as the same tone, in time and as loud`, () => {
    const fit = resampler(from);
    const sound = sine(from, 1000, 1);
    const out = [];
    for (let i = 0; i < sound.length; i += 1000) out.push(...fit.push(sound.slice(i, i + 1000)));
    out.push(...fit.end());
    assert.ok(Math.abs(out.length - VOICE_RATE) < 40, String(out.length));
    assert.ok(Math.abs(strength(out.slice(200, 15800), 1000) - 12000) < 300);
  });
}

test("what 16 kHz cannot hold is taken out and not folded back", () => {
  const fit = resampler(44100);
  const out = [...fit.push(sine(44100, 12000, 1))].slice(200, 15000);
  assert.ok(strength(out, 4000) < 60);
});

/** A voice server that answers with `reply(socket)` and keeps what it was asked. */
async function voiceServer(reply) {
  const asked = [];
  const port = await listen(net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (bytes) => {
      buf = Buffer.concat([buf, bytes]);
      const next = readMessage(buf);
      if (!next) return;
      buf = next.rest;
      asked.push(next.event);
      reply(socket);
    });
  }));
  return { asked, url: `tcp://127.0.0.1:${port}` };
}
const form = { rate: 44100, width: 2, channels: 1 };
const pcm = (s) => Buffer.from(s.buffer, s.byteOffset, s.byteLength);
const all = async (sound) => { const got = []; for await (const b of sound) got.push(b); return got; };

test("a text is said and comes out as one file of whole blocks", async () => {
  const s = await voiceServer((socket) => {
    socket.write(line("audio-start", form));
    for (let i = 0; i < 4; i++) socket.write(line("audio-chunk", form, pcm(sine(44100, 500, 0.5))));
    socket.write(line("audio-stop", {}));
  });
  const got = Buffer.concat(await all(sayAloud({ text: "안녕하세요", lang: "ko", signal: AbortSignal.timeout(5000), url: s.url })));
  assert.deepEqual(s.asked, [{ type: "synthesize", data: { text: "안녕하세요", voice: { language: "ko" } } }]);
  assert.deepEqual(got.subarray(0, 60), voiceHead());
  assert.equal((got.length - 60) % BLOCK_BYTES, 0);
  assert.ok(Math.abs(((got.length - 60) / BLOCK_BYTES) * BLOCK_SAMPLES - 2 * VOICE_RATE) < 2 * BLOCK_SAMPLES);
});

test("silence, an error, stereo and a cut connection all throw", async () => {
  for (const reply of [
    (socket) => socket.write(line("audio-stop", {})),
    (socket) => socket.write(line("error", { text: "no" })),
    (socket) => socket.write(line("audio-chunk", { ...form, channels: 2 }, Buffer.alloc(400))),
    (socket) => { socket.write(line("audio-chunk", form, Buffer.alloc(40000))); socket.end(); },
    (socket) => socket.end(),
  ]) {
    const s = await voiceServer(reply);
    await assert.rejects(all(sayAloud({ text: "a", lang: "en", signal: AbortSignal.timeout(5000), url: s.url })));
  }
});

async function route({ say, configured = () => true, rate } = {}) {
  const app = express();
  app.use((req, _res, next) => { if (req.get("x-test-console")) req.pairedDevice = req.get("x-test-console"); next(); });
  app.use("/v", deviceVoiceRouter({ say, configured, ownerOf: (k) => (k === "A" ? { owner: "alice" } : null), ...(rate ? { rate } : {}) }));
  const port = await listen(http.createServer(app));
  return (body, headers = { "x-test-console": "A" }) => fetch(`http://127.0.0.1:${port}/v`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
}

test("only an approved console with a voice server set up gets sound, and only for a proper text", async () => {
  const said = [];
  const send = await route({ say: async function* ({ text, lang }) { said.push([text, lang]); yield Buffer.from("so"); yield Buffer.from("und"); } });
  assert.equal((await send({ text: "a" }, {})).status, 401);
  assert.equal((await send({ text: "a" }, { "x-test-console": "B" })).status, 403);
  for (const bad of [{}, { text: "  " }, { text: 3 }, { text: "가".repeat(TEXT_MAX + 1) }, { text: "a", lang: "xx" }, "{"]) assert.equal((await send(bad)).status, 400);
  assert.equal(said.length, 0);
  const good = await send({ text: " 네. ", lang: "ko" });
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("content-type"), "audio/wav");
  assert.equal(good.headers.get("cache-control"), "no-store");
  assert.equal(await good.text(), "sound");
  assert.deepEqual(said, [["네.", "ko"]]);
  const off = await (await route({ configured: () => false }))({ text: "a" });
  assert.equal(off.status, 503);
  assert.equal((await off.json()).code, "not_configured");
});

test("a failure before the first sound is a 502, one after it cuts the connection, and there is a limit", async () => {
  const early = await route({ say: async function* () { throw new Error("no"); } });
  assert.equal((await early({ text: "a" })).status, 502);
  const late = await route({ say: async function* () { yield Buffer.from("x"); await new Promise((r) => setTimeout(r, 50)); throw new Error("no"); } });
  await assert.rejects((await late({ text: "a" })).text());
  const send = await route({ say: async function* () { yield Buffer.from("x"); } });
  for (let i = 0; i < RATE_MAX; i++) assert.equal((await send({ text: "a" })).status, 200);
  const much = await send({ text: "a" });
  assert.equal(much.status, 429);
  assert.ok(Number(much.headers.get("retry-after")) > 0);
});

test("a console that hangs up stops the voice", async () => {
  let stopped;
  const over = new Promise((r) => { stopped = r; });
  const send = await route({ say: async function* ({ signal }) { signal.addEventListener("abort", stopped); for (;;) { yield Buffer.alloc(1000); await new Promise((r) => setTimeout(r, 10)); } } });
  const res = await send({ text: "a" });
  await res.body.cancel();
  await over;
});
