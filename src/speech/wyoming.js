/**
 * Speech-to-text through a Wyoming server (faster-whisper and others), the engine speech/service.js uses
 * once the admin gives its address (server setting speechUrl, seeded from COOK_SPEECH_URL). One connection a clip.
 *
 * The protocol is lines of JSON, { type, data?, data_length?, payload_length? }, each followed by
 * data_length bytes of JSON and payload_length bytes of audio. The clip goes out as
 * transcribe, audio-start, audio-chunk…, audio-stop; the answer is a transcript with its text.
 */
import net from "node:net";
import * as env from "../helpers/envs.js";

const URL_RE = /^tcp:\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]{1,253}):(\d{1,5})$/;
const CHUNK_BYTES = 32 * 1024;
// A transcript of 15 seconds is a few hundred bytes; a server that sends more than this is not one.
const ANSWER_MAX_BYTES = 64 * 1024;

/** { host, port } of a tcp://host:port address, or null. Pure. */
export function parseSpeechUrl(value) {
  const m = URL_RE.exec(String(value ?? ""));
  const port = Number(m?.[2]);
  return m && port >= 1 && port <= 65535 ? { host: m[1].replace(/^\[|\]$/g, ""), port } : null;
}

export const line = (type, data, payload) => {
  const head = Buffer.from(`${JSON.stringify({ type, data, ...(payload ? { payload_length: payload.length } : {}) })}\n`);
  return payload ? Buffer.concat([head, payload]) : head;
};

/** The messages that hand a clip over. Pure. */
export function clipMessages({ pcm, sampleRate, channels, bitsPerSample, lang }) {
  const format = { rate: sampleRate, width: bitsPerSample / 8, channels };
  const chunks = [];
  for (let at = 0; at < pcm.length; at += CHUNK_BYTES) chunks.push(line("audio-chunk", format, pcm.subarray(at, at + CHUNK_BYTES)));
  return [line("transcribe", { language: lang }), line("audio-start", format), ...chunks, line("audio-stop", {})];
}

/**
 * The first whole message in `buf`: { event, rest }, or null while it is still arriving. Throws on what is no message.
 * With `payload` the event carries the bytes sent along. Pure.
 */
export function readMessage(buf, { payload = false } = {}) {
  const end = buf.indexOf(10);
  if (end < 0) return null;
  const head = JSON.parse(buf.toString("utf8", 0, end));
  const size = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
  const dataEnd = end + 1 + size(head?.data_length);
  const total = dataEnd + size(head?.payload_length);
  if (buf.length < total) return null;
  const extra = dataEnd > end + 1 ? JSON.parse(buf.toString("utf8", end + 1, dataEnd)) : null;
  return { event: { type: head?.type, data: { ...head?.data, ...extra }, ...(payload ? { payload: buf.subarray(dataEnd, total) } : {}) }, rest: buf.subarray(total) };
}

function transcribe({ host, port }, clip) {
  return new Promise((resolve, reject) => {
    clip.signal?.throwIfAborted();
    let got = Buffer.alloc(0);
    const socket = net.connect({ host, port });
    const finish = (settle, value) => {
      clip.signal?.removeEventListener("abort", abort);
      socket.destroy();
      settle(value);
    };
    const abort = () => finish(reject, clip.signal.reason);
    clip.signal?.addEventListener("abort", abort, { once: true });
    socket.on("error", (err) => finish(reject, err));
    socket.on("close", () => finish(reject, new Error("the speech server closed the connection without an answer")));
    socket.on("connect", () => { for (const message of clipMessages(clip)) socket.write(message); });
    socket.on("data", (bytes) => {
      got = Buffer.concat([got, bytes]);
      try {
        for (let next = readMessage(got); next; next = readMessage(got)) {
          got = next.rest;
          if (next.event.type === "transcript") return finish(resolve, { text: String(next.event.data.text ?? "") });
          if (next.event.type === "error") return finish(reject, new Error("the speech server reported an error"));
        }
        if (got.length > ANSWER_MAX_BYTES) throw new Error("the speech server's answer is too long");
      } catch (err) {
        finish(reject, err);
      }
    });
  });
}

/** The engine for speech/service.js; without a valid address it is not configured. */
export function wyomingEngine({ url = () => env.speechUrl } = {}) {
  return {
    name: "wyoming",
    configured: () => parseSpeechUrl(url()) !== null,
    transcribe: (clip) => transcribe(parseSpeechUrl(url()), clip),
  };
}
