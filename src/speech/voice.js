/**
 * Reads a text out loud for a console: a Wyoming server says it, and it is handed on as the sound a console takes
 * (adpcm.js) while it is still being said. Off until the admin gives the server's address (server setting voiceUrl,
 * seeded from COOK_VOICE_URL). Neither the text nor the sound is kept.
 */
import net from "node:net";
import * as env from "../helpers/envs.js";
import { packer, resampler, voiceHead } from "./adpcm.js";
import { line, parseSpeechUrl, readMessage } from "./wyoming.js";

const MESSAGE_MAX_BYTES = 1024 * 1024;
const RATES = { min: 8000, max: 48000 };

/** What the voice server sends, one message at a time. */
async function* messages(socket) {
  let got = Buffer.alloc(0);
  for await (const bytes of socket) {
    got = Buffer.concat([got, bytes]);
    for (let next = readMessage(got, { payload: true }); next; next = readMessage(got, { payload: true })) {
      got = next.rest;
      yield next.event;
    }
    if (got.length > MESSAGE_MAX_BYTES) throw new Error("the voice server's message is too long");
  }
}

/** One text as sound: buffers that make up one file, the first of them with its head. Throws when nothing was said. */
export async function* sayAloud({ text, lang, signal, url = env.voiceUrl }) {
  const at = parseSpeechUrl(url);
  if (!at) throw new Error("no voice server");
  const socket = net.connect({ ...at, signal });
  try {
    socket.write(line("synthesize", { text, voice: { language: lang } }));
    const pack = packer();
    let fit = null;
    let begun = false;
    for await (const { type, data, payload } of messages(socket)) {
      if (type === "error") throw new Error("the voice server reported an error");
      if (type === "audio-chunk" && payload?.length) {
        if (data.width !== 2 || data.channels !== 1 || !(data.rate >= RATES.min && data.rate <= RATES.max)) throw new Error("the voice server's sound is not 16-bit mono");
        fit ??= resampler(data.rate);
        const samples = new Int16Array(payload.length >> 1);
        for (let i = 0; i < samples.length; i++) samples[i] = payload.readInt16LE(i * 2);
        const packed = pack.push(fit.push(samples));
        if (!packed.length) continue;
        yield begun ? packed : Buffer.concat([voiceHead(), packed]);
        begun = true;
      }
      if (type === "audio-stop") {
        if (!fit) break;
        const last = Buffer.concat([pack.push(fit.end()), pack.end()]);
        if (last.length) yield begun ? last : Buffer.concat([voiceHead(), last]);
        return;
      }
    }
    throw new Error("the voice server said nothing, or stopped in the middle");
  } finally {
    socket.destroy();
  }
}

export const voiceConfigured = () => parseSpeechUrl(env.voiceUrl) !== null;
