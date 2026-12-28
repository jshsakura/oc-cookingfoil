/**
 * Plays a .foil game of CookingFoil OS in the page. The program in the file is WebAssembly that asks its host to draw,
 * sound and read the finger; this is that host, drawing the same pixels the round device does (its core/canvas.c and
 * core/sounds.c). A game sees nothing but these calls: no page, no account, no network.
 */
import { fetchPart } from "./esp32-flash.js";

export const SIDE = 466;
const RATE = 32000;
const SAFE_RADIUS = 210;
const API = 2;
const PICTURES = 32, LETTERS = 6, KEPT_MAX = 65536, PIECES_MAX = 16384;
const FAR_OUT = 8192;

const within = (v, low, high) => (v < low ? low : v > high ? high : v);

function mix(under, over, alpha) {
  const u = (under | (under << 16)) & 0x07e0f81f, o = (over | (over << 16)) & 0x07e0f81f;
  const r = (u + (Math.imul(o - u, (alpha + 4) >> 3) >>> 5)) & 0x07e0f81f;
  return (r | (r >>> 16)) & 0xffff;
}

/** What a game draws on: RGB565, cut to the clip box. */
export class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.px = new Uint16Array(w * h); this.clip(0, 0, w, h); }

  clip(x, y, w, h) {
    x = within(x, 0, this.w); y = within(y, 0, this.h);
    this.x0 = x; this.y0 = y;
    this.x1 = x + within(w, 0, this.w - x); this.y1 = y + within(h, 0, this.h - y);
  }

  dot(x, y, color, alpha) {
    if (x < this.x0 || x >= this.x1 || alpha <= 0) return;
    const d = y * this.w + x;
    this.px[d] = alpha >= 252 ? color : mix(this.px[d], color, alpha);
  }

  // One row from `left` to `right`, in 256ths of a pixel; the two ends are covered in part.
  span(y, left, right, color, alpha) {
    if (y < this.y0 || y >= this.y1 || right <= left) return;
    let a = left >> 8, b = right >> 8;
    if (a === b) { this.dot(a, y, color, ((right - left) * alpha) >> 8); return; }
    if (left & 255) this.dot(a++, y, color, ((256 - (left & 255)) * alpha) >> 8);
    if (right & 255) this.dot(b, y, color, ((right & 255) * alpha) >> 8);
    a = Math.max(a, this.x0); b = Math.min(b, this.x1);
    if (b <= a) return;
    const row = y * this.w;
    if (alpha >= 252) this.px.fill(color, row + a, row + b);
    else for (let d = row + a; d < row + b; d++) this.px[d] = mix(this.px[d], color, alpha);
  }

  box(x, y, w, h, r, color, alpha) {
    if (w <= 0 || h <= 0 || alpha <= 0) return;
    [x, y, w, h, r] = fitted(x, y, w, h, r);
    alpha = Math.min(alpha, 255);
    for (let row = Math.max(y, this.y0), last = Math.min(y + h, this.y1); row < last; row++) {
      const cut = r ? inset(row - y, h, r) : 0;
      this.span(row, x * 256 + cut, (x + w) * 256 - cut, color, alpha);
    }
  }

  frame(x, y, w, h, r, t, color) {
    if (w <= 0 || h <= 0 || t <= 0) return;
    [x, y, w, h, r] = fitted(x, y, w, h, r);
    t = within(t, 1, (Math.min(w, h) >> 1) + 1);
    for (let row = Math.max(y, this.y0), last = Math.min(y + h, this.y1); row < last; row++) {
      const cut = r ? inset(row - y, h, r) : 0, left = x * 256 + cut, right = (x + w) * 256 - cut;
      const deep = row - y - t, high = h - t * 2;
      if (deep < 0 || deep >= high || w <= t * 2) { this.span(row, left, right, color, 255); continue; }
      const more = r > t ? inset(deep, high, r - t) : 0;
      this.span(row, left, (x + t) * 256 + more, color, 255);
      this.span(row, (x + w - t) * 256 - more, right, color, 255);
    }
  }

  triangle(x0, y0, x1, y1, x2, y2, color) {
    const p = [[x0, y0], [x1, y1], [x2, y2]].map((q) => q.map((v) => within(v, -FAR_OUT, FAR_OUT)));
    const ys = p.map((q) => q[1]);
    for (let y = Math.max(Math.min(...ys), this.y0), last = Math.min(Math.max(...ys), this.y1); y < last; y++) {
      // Where the middle of this row crosses the sides.
      let left = Infinity, right = -Infinity;
      for (let i = 0; i < 3; i++) {
        const a = p[i], b = p[(i + 1) % 3];
        if ((a[1] <= y) === (b[1] <= y)) continue;
        const x = a[0] * 256 + Math.trunc(((b[0] - a[0]) * ((y - a[1]) * 256 + 128)) / (b[1] - a[1]));
        left = Math.min(left, x); right = Math.max(right, x);
      }
      if (left < right) this.span(y, left, right, color, 255);
    }
  }

  line(x0, y0, x1, y1, t, color) {
    if (t <= 0) return;
    [x0, y0, x1, y1] = [x0, y0, x1, y1].map((v) => within(v, -FAR_OUT, FAR_OUT));
    t = within(t, 1, 64);
    const dx = x1 - x0, dy = y1 - y0, half = t >> 1;
    if (!dx || !dy) { this.box(Math.min(x0, x1) - half, Math.min(y0, y1) - half, Math.abs(dx) + t, Math.abs(dy) + t, 0, color, 255); return; }
    const n = Math.max(Math.abs(dx), Math.abs(dy));
    for (let i = 0; i <= n; i++) {
      const x = x0 + Math.trunc((dx * i) / n), y = y0 + Math.trunc((dy * i) / n);
      if (x + t < this.x0 || y + t < this.y0 || x - t > this.x1 || y - t > this.y1) continue;
      this.box(x - half, y - half, t, t, half, color, 255);
    }
  }

  patch(x, y, w, h, color, alpha) {
    const x1 = Math.min(x + w, this.x1), y1 = Math.min(y + h, this.y1);
    x = Math.max(x, this.x0);
    for (y = Math.max(y, this.y0); y < y1; y++) {
      for (let d = y * this.w + x, end = y * this.w + x1; d < end; d++) this.px[d] = alpha > 247 ? color : mix(this.px[d], color, alpha);
    }
  }

  picture(p, frame, x, y, scale, flip, tint) {
    const f = p?.frames[frame];
    if (!f || scale < 1 || scale > 16) return;
    x = within(x, -FAR_OUT, FAR_OUT); y = within(y, -FAR_OUT, FAR_OUT);
    let at = f.at + f.h * 2;
    for (let r = 0; r < f.h; r++) {
      const end = at + p.view.getUint16(f.at + r * 2, true), top = y + (f.y + r) * scale;
      let s = at;
      at = end;
      if (top >= this.y1 || top + scale <= this.y0) continue;
      // Commands: 0..63 skip n + 1, 64..127 one colour n - 63 times, 128.. n - 127 colours.
      for (let col = f.x; s < end;) {
        const b = p.data[s++];
        if (b < 64) { col += b + 1; continue; }
        const n = b < 128 ? b - 63 : 1;
        for (let more = b < 128 ? 1 : b - 127; more; more--, col += n) {
          const ink = p.data[s++];
          this.patch(x + (flip ? p.w - col - n : col) * scale, top, n * scale, scale, tint >= 0 ? tint & 0xffff : p.color[ink], p.alpha[ink]);
        }
      }
    }
  }

  text(f, codes, x, y, scale, color) {
    if (!f || scale < 1 || scale > 16) return;
    x = within(x, -FAR_OUT, FAR_OUT); y = within(y, -FAR_OUT, FAR_OUT);
    let at = x;
    for (const code of codes) {
      if (code === 10) { at = x; y += f.height * scale; continue; }
      const l = f.letters.get(code);
      if (l && at < this.x1 && y < this.y1) {
        for (let i = 0, n = l.w * l.h; i < n; i++) {
          const a = ((f.data[l.at + (i >> 2)] >> ((i & 3) * 2)) & 3) * 85;
          if (a) this.patch(at + (l.x + (i % l.w)) * scale, y + (l.y + Math.trunc(i / l.w)) * scale, scale, scale, color, a);
        }
      }
      at += (l ? l.step : f.height >> 1) * scale;
      if (at > FAR_OUT * 2) return;
    }
  }
}

const fitted = (x, y, w, h, r) => {
  w = within(w, 1, FAR_OUT * 2); h = within(h, 1, FAR_OUT * 2);
  return [within(x, -FAR_OUT, FAR_OUT), within(y, -FAR_OUT, FAR_OUT), w, h, within(r, 0, Math.min(w, h) >> 1)];
};
// How far a corner of radius r pushes the edge in on this row, in 256ths; in floats, as the device reckons.
function inset(row, h, r) {
  const end = Math.min(row, h - 1 - row);
  if (end >= r) return 0;
  const up = r - end - 0.5;
  return Math.trunc(Math.fround(Math.fround(r - Math.fround(Math.sqrt(Math.fround(r * r - Math.fround(up * up))))) * 256));
}

const magic = (data, word) => [...word].every((c, i) => data[i] === c.charCodeAt(0));
const viewOf = (data) => new DataView(data.buffer, data.byteOffset, data.byteLength);

/** A sheet of pictures (TPR2), or null. */
export function openPicture(data) {
  if (data.length < 20 || !magic(data, "TPR2")) return null;
  const view = viewOf(data), count = view.getUint16(4, true), colors = view.getUint16(10, true), at = 20 + colors * 4;
  if (!count || count > 1024 || !colors || colors > 256 || at + count * 12 > data.length) return null;
  const p = { data, view, w: view.getUint16(6, true), h: view.getUint16(8, true), color: [], alpha: [], frames: [] };
  for (let i = 0; i < colors; i++) { p.color.push(view.getUint16(20 + i * 4, true)); p.alpha.push(data[22 + i * 4]); }
  for (let i = 0; i < count; i++) {
    const o = at + i * 12;
    const f = { at: view.getUint32(o, true), x: view.getUint16(o + 4, true), y: view.getUint16(o + 6, true), w: view.getUint16(o + 8, true), h: view.getUint16(o + 10, true) };
    if (f.x + f.w > p.w || f.y + f.h > p.h) return null;
    let end = f.at + f.h * 2;
    if (end > data.length) return null;
    for (let r = 0; r < f.h; r++) end += view.getUint16(f.at + r * 2, true);
    if (end > data.length) return null;
    p.frames.push(f);
  }
  return p;
}

/** Letters of one size (TFN1), or null. */
export function openLetters(data) {
  if (data.length < 8 || !magic(data, "TFN1")) return null;
  const view = viewOf(data), count = view.getUint16(4, true), letters = new Map();
  if (!count || 8 + count * 16 > data.length) return null;
  for (let i = 0; i < count; i++) {
    const o = 8 + i * 16;
    letters.set(view.getUint32(o, true), { at: view.getUint32(o + 4, true), w: data[o + 8], h: data[o + 9], x: view.getInt8(o + 10), y: view.getInt8(o + 11), step: data[o + 12] });
  }
  return { data, height: view.getUint16(6, true), letters };
}

const TURN = [-1, -1, -1, -1, 2, 4, 6, 8];
const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190,
  209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
  2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500,
  20350, 22385, 24623, 27086, 29794, 32767];

/** A mono IMA ADPCM wave unpacked: { rate, samples }, or null. */
export function openWave(data) {
  if (data.length < 12 || !magic(data, "RIFF") || !magic(data.subarray(8), "WAVE")) return null;
  const view = viewOf(data);
  let block = 0, rate = 0;
  for (let pos = 12; pos + 8 <= data.length;) {
    const n = Math.min(view.getUint32(pos + 4, true), data.length - pos - 8), name = String.fromCharCode(...data.subarray(pos, pos + 4));
    pos += 8;
    if (name === "fmt ") {
      if (n < 16 || view.getUint16(pos, true) !== 0x11 || view.getUint16(pos + 2, true) !== 1 || view.getUint16(pos + 14, true) !== 4) return null;
      rate = view.getUint32(pos + 4, true); block = view.getUint16(pos + 12, true);
    } else if (name === "data") {
      if (block < 8 || rate < 4000 || rate > RATE || n < 8) return null;
      const out = [];
      for (let at = pos, end = pos + n; end - at >= 5; at += block) {
        let value = view.getInt16(at, true), index = Math.min(data[at + 2], 88);
        out.push(value);
        for (let i = at + 4; i < Math.min(at + block, end); i++) {
          for (const code of [data[i] & 15, data[i] >> 4]) {
            const step = STEPS[index];
            const by = (step >> 3) + (code & 1 ? step >> 2 : 0) + (code & 2 ? step >> 1 : 0) + (code & 4 ? step : 0);
            value = within(value + (code & 8 ? -by : by), -32768, 32767);
            index = within(index + TURN[code & 7], 0, 88);
            out.push(value);
          }
        }
      }
      return { rate, samples: Int16Array.from(out) };
    }
    pos += n + (n & 1);
  }
  return null;
}

/** Four tones, a voice and a piece of music, mixed at 32 kHz. */
export class Sounds {
  constructor() { this.tones = Array.from({ length: 4 }, () => ({ left: 0 })); this.waves = [null, null]; }

  tone(hertz, ms, volume, shape) {
    if (hertz < 20 || hertz > 12000 || ms <= 0 || volume <= 0) return;
    const i = this.tones.reduce((best, x, n) => (x.left < this.tones[best].left ? n : best), 0), left = Math.min(ms, 5000) * (RATE / 1000);
    this.tones[i] = { phase: 0, step: Math.floor((hertz * 2 ** 32) / RATE), noise: 0x5eed, left, all: left, volume: Math.min(volume, 100), shape };
  }

  play(which, wave, volume, again) {
    if (which !== 0 && which !== 1) return false;
    this.waves[which] = wave && { ...wave, volume: within(volume, 0, 100), again, next: 0, part: 0, last: 0 };
    return Boolean(wave);
  }

  mix(frames) {
    const out = new Float32Array(frames), add = (i, v) => { out[i] = within(out[i] + v, -32768, 32767); };
    this.waves.forEach((w, n) => {
      if (!w) return;
      const step = Math.floor((w.rate * 65536) / RATE);
      for (let i = 0; i < frames; i++) {
        if (w.next >= w.samples.length) {
          if (!w.again) { this.waves[n] = null; break; }
          w.next = 0;
        }
        add(i, ((w.last + ((w.samples[w.next] - w.last) * w.part) / 65536) * w.volume) / 100);
        for (w.part += step; w.part >= 65536; w.part -= 65536) w.last = w.samples[w.next++] ?? 0;
      }
    });
    for (const o of this.tones) {
      for (let i = 0; i < frames && o.left > 0; i++, o.left--) {
        const was = o.phase;
        o.phase = (o.phase + o.step) >>> 0;
        let v = o.phase >>> 31 ? 6000 : -6000;
        if (o.shape === 1) { const ramp = o.phase >>> 16; v = (((ramp < 32768 ? ramp : 65535 - ramp) - 16384) * 9) / 16; }
        else if (o.shape === 2) {
          if (o.phase < was) o.noise = (Math.imul(o.noise, 1664525) + 1013904223) >>> 0;
          v = o.noise >>> 31 ? 5000 : -5000;
        }
        v *= Math.min((o.all - o.left) / 128, 1) * Math.min(o.left / 1024, 1);
        add(i, (v * o.volume) / 100);
      }
    }
    for (let i = 0; i < frames; i++) out[i] /= 32768;
    return out;
  }
}

/** The pieces of a pack by name, unpacked. `raw` tells the ones that lay in it as they are. */
export async function openPack(data) {
  const bad = () => new Error("not a .foil file");
  if (data.length < 12 || !magic(data, "FOILAPP1")) throw bad();
  const view = viewOf(data), count = view.getUint16(8, true), pieces = new Map();
  if (!count || count > PIECES_MAX || 12 + count * 32 > data.length) throw bad();
  await Promise.all(Array.from({ length: count }, async (_, i) => {
    const o = 12 + i * 32, name = new TextDecoder().decode(data.subarray(o, o + 20)).replace(/\0.*$/s, "");
    const at = view.getUint32(o + 20, true), packed = view.getUint32(o + 24, true), size = view.getUint32(o + 28, true);
    if (at + packed > data.length || packed > size) throw bad();
    let bytes = data.subarray(at, at + packed);
    if (packed !== size) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
    if (bytes.length !== size) throw bad();
    pieces.set(name, { bytes, raw: packed === size });
  }));
  return pieces;
}

/** A game started from its pack: frame({ x, y, pad }) runs one 30th of a second and gives its sound. */
export async function openGame(pieces, { kept = null, keep = () => {}, api = API } = {}) {
  const program = pieces.get("app.wasm");
  if (!program) throw new Error("no program in this file");
  const about = pieces.has("app.json") ? JSON.parse(new TextDecoder().decode(pieces.get("app.json").bytes)) : {};
  if ((about.api ?? 1) > api) throw new Error("this needs a newer player");
  const canvas = new Canvas(SIDE, SIDE), sounds = new Sounds(), pictures = [], fonts = [], waves = new Map();
  let memory, drawing = false, drew = false, ticks = 0, input = { x: -1, y: -1, pad: 0 };
  const bytes = (at, n) => new Uint8Array(memory.buffer, at >>> 0, n >>> 0); // out of the game's memory: throws, which ends the game
  const word = (at) => { const all = new Uint8Array(memory.buffer), from = at >>> 0, end = all.indexOf(0, from); return all.slice(from, end < 0 ? all.length : end); };
  const text = (at) => new TextDecoder().decode(word(at));
  const codes = (at) => Array.from(text(at), (c) => c.codePointAt(0));
  const draw = (fn) => (...a) => { if (drawing) { drew = true; fn(...a); } };
  const open = (list, most, reader) => (name) => {
    const piece = pieces.get(text(name));
    for (let i = 0; piece && i < most; i++) if (!list[i]) { list[i] = reader(piece.bytes); return list[i] ? i + 1 : 0; }
    return 0;
  };
  const wave = (name) => {
    const piece = pieces.get(name);
    if (!waves.has(name)) waves.set(name, piece?.raw ? openWave(piece.bytes) : null);
    return waves.get(name);
  };
  const foil = {
    clip: (x, y, w, h) => { if (drawing) canvas.clip(x, y, w, h); },
    box: draw((x, y, w, h, r, color, alpha) => canvas.box(x, y, w, h, r, color & 0xffff, alpha)),
    frame: draw((x, y, w, h, r, t, color) => canvas.frame(x, y, w, h, r, t, color & 0xffff)),
    triangle: draw((x0, y0, x1, y1, x2, y2, color) => canvas.triangle(x0, y0, x1, y1, x2, y2, color & 0xffff)),
    line: draw((x0, y0, x1, y1, t, color) => canvas.line(x0, y0, x1, y1, t, color & 0xffff)),
    picture_open: open(pictures, PICTURES, openPicture),
    picture_close: (h) => { pictures[h - 1] = null; },
    picture_frames: (h) => pictures[h - 1]?.frames.length ?? 0,
    picture_size: (h) => { const p = pictures[h - 1]; return p ? (p.h << 16) | p.w : 0; },
    picture: draw((h, frame, x, y, scale, flip, tint) => canvas.picture(pictures[h - 1], frame, x, y, scale, flip !== 0, tint)),
    letters_open: open(fonts, LETTERS, openLetters),
    letters_height: (h) => fonts[h - 1]?.height ?? 0,
    letters_width: (h, name, scale) => {
      const f = fonts[h - 1];
      let w = 0;
      for (const code of f ? codes(name) : []) { if (code === 10) break; w += f.letters.get(code)?.step ?? f.height >> 1; }
      return w * scale;
    },
    text: draw((h, name, x, y, scale, color) => canvas.text(fonts[h - 1], codes(name), x, y, scale, color & 0xffff)),
    data_size: (name) => pieces.get(text(name))?.bytes.length ?? 0,
    data: (name, to, max) => { const p = pieces.get(text(name)); if (!p || p.bytes.length > max >>> 0) return 0; bytes(to, p.bytes.length).set(p.bytes); return p.bytes.length; },
    tone: (hertz, ms, volume, shape) => sounds.tone(hertz, ms, volume, shape),
    sound: (which, name, volume, again) => (sounds.play(which, wave(text(name)), volume, again !== 0) ? 1 : 0),
    sound_stop: (which) => { if (which === 0 || which === 1) sounds.waves[which] = null; },
    sound_on: (which) => (sounds.waves[which] ? 1 : 0),
    touch: () => (input.x < 0 || input.y < 0 ? -1 : (input.y << 16) | input.x),
    pad: () => input.pad,
    now: () => { const d = new Date(); return BigInt(Math.floor(d.getTime() / 1000) - d.getTimezoneOffset() * 60); },
    ms: () => Math.trunc((ticks * 100) / 3) | 0,
    random: () => Math.floor(Math.random() * 0x7fffffff),
    keep: (at, size) => { if (size >>> 0 > KEPT_MAX) return 0; kept = bytes(at, size).slice(); keep(kept); return 1; },
    kept: (to, max) => { if (!kept || kept.length > max >>> 0) return 0; bytes(to, kept.length).set(kept); return kept.length; },
    note: () => {},
    slot_info: (to, size) => {
      const slot = new Uint8Array(Int32Array.of(SIDE, SIDE, 0, 1, 0, 0, 0, 0, SAFE_RADIUS).buffer), n = Math.min(size >>> 0, slot.length);
      bytes(to, n).set(slot.subarray(0, n));
      return n;
    },
    done: () => {}, request_refresh: () => {},
    config_get: () => -1, config_has_auth: () => 0,
    http_start: () => -2, http_poll: () => -1, http_close: () => {}, wol: () => 0,
  };
  const { instance } = await WebAssembly.instantiate(program.bytes, { foil });
  const run = instance.exports;
  memory = run.memory;
  if (!run.update || !run.draw) throw new Error("this file has no game");
  run._initialize?.();
  run.start?.();
  return {
    canvas,
    frame(now, show = true) {
      input = now;
      ticks++;
      run.update();
      drew = false;
      if (show) { drawing = true; canvas.clip(0, 0, SIDE, SIDE); try { run.draw(); } finally { drawing = false; } }
      return { drew, sound: sounds.mix(ticks % 3 ? 1067 : 1066) };
    },
    leave() { run.leave?.(); },
  };
}

const KEYS = { ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8, KeyZ: 16, Enter: 16, Space: 16, KeyX: 32 };

/**
 * Plays the game at `url` on `screen` (a <canvas>) until the returned stop(). `sound` is an AudioContext made in the
 * click, where a phone lets sound begin. What the game keeps stays in this browser, under `key`.
 */
export async function playFoil({ url, key, screen, sound, onEnd }) {
  let saved = null;
  try { const s = localStorage.getItem(key); if (s) saved = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { /* this visit only */ }
  const keep = (data) => { try { localStorage.setItem(key, btoa(Array.from(data, (b) => String.fromCharCode(b)).join(""))); } catch { /* this visit only */ } };
  const game = await openGame(await openPack(await fetchPart(url, { tries: 5, waitMs: 3000 })), { kept: saved, keep });
  screen.width = screen.height = SIDE;
  const glass = screen.getContext("2d"), image = glass.createImageData(SIDE, SIDE), rgba = new Uint32Array(image.data.buffer);
  const finger = { x: -1, y: -1, pad: 0 };
  let tapped = false; // a tap shorter than a frame still counts for one
  let raf = 0, due = 0, heard = 0, over = false;

  const at = (e) => { const r = screen.getBoundingClientRect(); finger.x = within(Math.floor(((e.clientX - r.left) * SIDE) / r.width), 0, SIDE - 1); finger.y = within(Math.floor(((e.clientY - r.top) * SIDE) / r.height), 0, SIDE - 1); };
  let down = false;
  const on = {
    pointerdown: (e) => { e.preventDefault(); screen.setPointerCapture(e.pointerId); down = tapped = true; at(e); },
    pointermove: (e) => { if (down) at(e); },
    pointerup: () => { down = false; }, pointercancel: () => { down = false; },
  };
  const keys = (e) => { const k = KEYS[e.code]; if (!k) return; e.preventDefault(); if (e.type === "keydown") finger.pad |= k; else finger.pad &= ~k; };
  for (const [name, fn] of Object.entries(on)) screen.addEventListener(name, fn);
  addEventListener("keydown", keys); addEventListener("keyup", keys);

  function stop() {
    if (over) return;
    over = true;
    cancelAnimationFrame(raf);
    for (const [name, fn] of Object.entries(on)) screen.removeEventListener(name, fn);
    removeEventListener("keydown", keys); removeEventListener("keyup", keys);
    try { game.leave(); } catch { /* it had stopped */ }
    sound?.close().catch(() => {});
  }
  function hear(samples) {
    if (sound?.state !== "running") return;
    const buffer = sound.createBuffer(1, samples.length, RATE), source = sound.createBufferSource();
    buffer.copyToChannel(samples, 0);
    source.buffer = buffer; source.connect(sound.destination);
    if (heard < sound.currentTime + 0.02) heard = sound.currentTime + 0.06;
    source.start(heard);
    heard += samples.length / RATE;
  }
  function turn(now) {
    if (over) return;
    raf = requestAnimationFrame(turn);
    if (!due || now - due > 200) due = now; // begins, or was away: the time between is not played
    try {
      let drew = false;
      for (; due <= now; due += 1000 / 30) {
        const r = game.frame(down || tapped ? { ...finger } : { x: -1, y: -1, pad: finger.pad }, due + 1000 / 30 > now);
        tapped = false; drew ||= r.drew;
        hear(r.sound);
      }
      if (!drew) return;
      const px = game.canvas.px;
      for (let i = 0; i < px.length; i++) {
        const c = px[i], r = c >> 11, g = (c >> 5) & 63, b = c & 31;
        rgba[i] = 0xff000000 | (((b << 3) | (b >> 2)) << 16) | (((g << 2) | (g >> 4)) << 8) | ((r << 3) | (r >> 2));
      }
      glass.putImageData(image, 0, 0);
    } catch (err) { stop(); onEnd?.(err); }
  }
  raf = requestAnimationFrame(turn);
  return stop;
}
