/**
 * Sound the way a small console takes it: 16 kHz mono IMA ADPCM in blocks of 256 bytes, 8 KB a second. The same
 * file its own sound notes are (CookingFoil OS, core/recorder.c), so it plays what comes with the code it has.
 */
export const VOICE_RATE = 16000;
export const BLOCK_BYTES = 256;
export const BLOCK_SAMPLES = 505;

const STEP = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484,
  7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const MOVE = [-1, -1, -1, -1, 2, 4, 6, 8];
const clamp = (v, low, high) => (v < low ? low : v > high ? high : v);

/** The head of such a file. Its length is not known yet when it goes out, so it claims the most there can be. Pure. */
export function voiceHead() {
  const h = Buffer.alloc(60);
  const bytes = 0x7fffff00;
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(bytes + 52, 4);
  h.write("WAVEfmt ", 8, "ascii");
  h.writeUInt32LE(20, 16);
  h.writeUInt16LE(0x11, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(VOICE_RATE, 24);
  h.writeUInt32LE(Math.floor((VOICE_RATE * BLOCK_BYTES) / BLOCK_SAMPLES), 28);
  h.writeUInt16LE(BLOCK_BYTES, 32);
  h.writeUInt16LE(4, 34);
  h.writeUInt16LE(2, 36);
  h.writeUInt16LE(BLOCK_SAMPLES, 38);
  h.write("fact", 40, "ascii");
  h.writeUInt32LE(4, 44);
  h.writeUInt32LE((bytes / BLOCK_BYTES) * BLOCK_SAMPLES, 48);
  h.write("data", 52, "ascii");
  h.writeUInt32LE(bytes, 56);
  return h;
}

/** Packs samples as they come: push(Int16Array) and end() both give the whole blocks there are by then. */
export function packer() {
  let index = 0;
  let waiting = [];
  const block = (s) => {
    const out = Buffer.alloc(BLOCK_BYTES);
    let value = s[0];
    out.writeInt16LE(value, 0);
    out[2] = index;
    const code = (sample) => {
      const whole = STEP[index];
      let off = sample - value;
      let bits = 0;
      if (off < 0) { bits = 8; off = -off; }
      let by = whole >> 3;
      for (let bit = 4, step = whole; bit; bit >>= 1, step >>= 1) {
        if (off >= step) { bits |= bit; off -= step; by += step; }
      }
      value = clamp(bits & 8 ? value - by : value + by, -32768, 32767);
      index = clamp(index + MOVE[bits & 7], 0, 88);
      return bits;
    };
    for (let i = 4; i < BLOCK_BYTES; i++) {
      const low = code(s[(i - 4) * 2 + 1]);
      out[i] = low | (code(s[(i - 4) * 2 + 2]) << 4);
    }
    return out;
  };
  const blocks = () => {
    const out = [];
    let at = 0;
    for (; at + BLOCK_SAMPLES <= waiting.length; at += BLOCK_SAMPLES) out.push(block(waiting.slice(at, at + BLOCK_SAMPLES)));
    waiting = waiting.slice(at);
    return Buffer.concat(out);
  };
  return {
    push(samples) {
      for (const s of samples) waiting.push(s);
      return blocks();
    },
    end() {
      if (waiting.length) while (waiting.length % BLOCK_SAMPLES) waiting.push(0);
      return blocks();
    },
  };
}

const HALF = 12; // how many zero crossings of the filter lie on either side

/** Brings samples of any rate to VOICE_RATE as they come, with what the new rate cannot hold taken out first. */
export function resampler(from) {
  if (from === VOICE_RATE) return { push: (s) => s, end: () => new Int16Array(0) };
  const step = from / VOICE_RATE;
  const cut = Math.min(1, 1 / step) * 0.94;
  const reach = Math.ceil(HALF / cut);
  // The filter for 64 places between two samples; the nearest of them is near enough for a voice.
  const PLACES = 64;
  const table = Array.from({ length: PLACES + 1 }, (_, p) => {
    const taps = new Float32Array(reach * 2);
    let sum = 0;
    for (let i = 0; i < taps.length; i++) {
      const x = i - reach + 1 - p / PLACES;
      const wide = x * cut * Math.PI;
      const window = Math.abs(x) >= reach ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * x) / reach);
      taps[i] = (Math.abs(wide) < 1e-9 ? 1 : Math.sin(wide) / wide) * window;
      sum += taps[i];
    }
    return taps.map((t) => t / sum);
  });
  let held = new Int16Array(reach); // silence before the first sample
  let at = reach; // where the next sample out lies in `held`
  const run = () => {
    const out = [];
    for (; Math.floor(at) + reach < held.length; at += step) {
      const whole = Math.floor(at);
      const taps = table[Math.round((at - whole) * PLACES)];
      let sum = 0;
      for (let i = 0; i < taps.length; i++) sum += held[whole - reach + 1 + i] * taps[i];
      out.push(clamp(Math.round(sum), -32768, 32767));
    }
    const drop = Math.max(0, Math.floor(at) - reach);
    held = held.slice(drop);
    at -= drop;
    return Int16Array.from(out);
  };
  const more = (samples) => {
    const all = new Int16Array(held.length + samples.length);
    all.set(held);
    all.set(samples, held.length);
    held = all;
    return run();
  };
  return { push: more, end: () => more(new Int16Array(reach)) };
}
