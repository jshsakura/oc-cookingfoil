/**
 * Songs for the page's record player. A phone's own player may take a whole Ogg Opus file and stay silent,
 * so those are decoded here and handed over as WAV, which every browser plays.
 */
import { fetchPart } from "./esp32-flash.js";

/** 16-bit PCM WAV of `channels` (Float32Arrays, -1..1). Pure. */
export function wavOf(channels, rate) {
  const n = channels.length, frames = channels[0].length;
  const view = new DataView(new ArrayBuffer(44 + frames * n * 2));
  const word = (at, s) => { for (let i = 0; i < 4; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  word(0, "RIFF"); view.setUint32(4, 36 + frames * n * 2, true); word(8, "WAVE"); word(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, n, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * n * 2, true); view.setUint16(32, n * 2, true); view.setUint16(34, 16, true);
  word(36, "data"); view.setUint32(40, frames * n * 2, true);
  const out = new Int16Array(view.buffer, 44);
  for (let c = 0; c < n; c++) for (let i = 0; i < frames; i++) out[i * n + c] = Math.max(-1, Math.min(1, channels[c][i])) * 32767;
  return view.buffer;
}

/** The song at `url` as an object URL an <audio> plays; the caller revokes it. */
export async function songUrl(url) {
  const [{ OggOpusDecoder }, song] = await Promise.all([import("./ogg-opus-decoder.js"), fetchPart(url, { tries: 5, waitMs: 3000 })]);
  const decoder = new OggOpusDecoder();
  try {
    await decoder.ready;
    const { channelData, samplesDecoded, sampleRate } = await decoder.decodeFile(song);
    if (!samplesDecoded) throw new Error("no sound in this file");
    return URL.createObjectURL(new Blob([wavOf(channelData, sampleRate)], { type: "audio/wav" }));
  } finally {
    decoder.free();
  }
}
