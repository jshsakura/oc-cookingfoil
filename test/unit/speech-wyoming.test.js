import { test, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { parseSpeechUrl, readMessage, wyomingEngine } from "../../src/speech/wyoming.js";

const servers = [];
after(() => servers.forEach((s) => s.close()));

/** A Wyoming server that keeps what it was sent and answers audio-stop with `answer(socket)`. */
async function fakeServer(answer) {
  const heard = { events: [], audio: 0 };
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (bytes) => {
      buf = Buffer.concat([buf, bytes]);
      for (let next = readMessage(buf); next; next = readMessage(buf)) {
        const head = JSON.parse(buf.toString("utf8", 0, buf.indexOf(10)));
        heard.audio += head.payload_length ?? 0;
        heard.events.push(next.event);
        buf = next.rest;
        if (next.event.type === "audio-stop") answer(socket);
      }
    });
  });
  servers.push(server);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const at = `tcp://127.0.0.1:${server.address().port}`;
  return { heard, engine: wyomingEngine({ url: () => at }) };
}
const clip = (more = {}) => ({ pcm: Buffer.alloc(100_000, 1), sampleRate: 16000, channels: 1, bitsPerSample: 16, lang: "ko", signal: AbortSignal.timeout(5000), ...more });

test("only tcp://host:port is an address", () => {
  assert.deepEqual(parseSpeechUrl("tcp://192.0.2.10:10300"), { host: "192.0.2.10", port: 10300 });
  assert.deepEqual(parseSpeechUrl("tcp://[2001:db8::1]:10300"), { host: "2001:db8::1", port: 10300 });
  for (const bad of ["", null, "http://192.0.2.10:10300", "tcp://192.0.2.10", "tcp://192.0.2.10:0", "tcp://192.0.2.10:70000", "tcp://a b:1", "tcp://h:1/x"]) assert.equal(parseSpeechUrl(bad), null, String(bad));
  assert.equal(wyomingEngine({ url: () => "" }).configured(), false);
});

test("a clip goes out whole with its language and format, and the transcript comes back", async () => {
  const text = JSON.stringify({ text: " 젤다 추천해 줘 " });
  // The answer in two pieces, split inside a character, with its data after the line as newer servers send it.
  const answer = Buffer.from(`{"type":"info"}\n${JSON.stringify({ type: "transcript", data_length: Buffer.byteLength(text) })}\n${text}`);
  const cut = answer.length - 12;
  const { heard, engine } = await fakeServer((s) => { s.write(answer.subarray(0, cut)); setTimeout(() => s.write(answer.subarray(cut)), 20); });
  assert.deepEqual(await engine.transcribe(clip()), { text: " 젤다 추천해 줘 " });
  const types = heard.events.map((e) => e.type);
  assert.deepEqual([types[0], types[1], types.at(-1)], ["transcribe", "audio-start", "audio-stop"]);
  assert.equal(heard.events[0].data.language, "ko");
  assert.deepEqual(heard.events[1].data, { rate: 16000, width: 2, channels: 1 });
  assert.equal(heard.audio, 100_000);
});

test("a server that is away, hangs up, answers nonsense or too much is a failure, not a wait", async () => {
  const gone = await fakeServer(() => {});
  await new Promise((r) => servers.pop().close(r));
  await assert.rejects(gone.engine.transcribe(clip()));
  for (const [what, answer] of [["hangs up", (s) => s.end()], ["nonsense", (s) => s.write("hello\n")], ["error", (s) => s.write('{"type":"error"}\n')], ["too much", (s) => s.write(Buffer.alloc(200_000, 97))]]) {
    await assert.rejects((await fakeServer(answer)).engine.transcribe(clip()), what);
  }
});

test("a console that hangs up ends the connection to the server", async () => {
  const gone = new AbortController();
  let closed;
  const ended = new Promise((r) => { closed = r; });
  const { engine } = await fakeServer((s) => { s.on("close", closed); gone.abort(new Error("gone")); });
  await assert.rejects(engine.transcribe(clip({ signal: gone.signal })), /gone/);
  await ended;
});
