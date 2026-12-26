/**
 * Pluggable speech-to-text service for paired consoles, plus pure 16kHz 16-bit
 * mono PCM WAV validation. Audio stays in memory only and is never written to
 * disk. The engine is a Wyoming server (wyoming.js); until an admin gives its
 * address, requests receive 503.
 */
import debug from "../debug.js";
import { wyomingEngine } from "./wyoming.js";

export const SAMPLE_RATE = 16000;
export const CHANNELS = 1;
export const BITS_PER_SAMPLE = 16;
export const BYTES_PER_SECOND = SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8);
export const MAX_SECONDS = 15;
export const MAX_PCM_BYTES = MAX_SECONDS * BYTES_PER_SECOND;
// Extra room for RIFF/WAV headers and metadata chunks ahead of the PCM data.
export const BODY_MAX_BYTES = MAX_PCM_BYTES + 32 * 1024;
const SILENCE_PEAK_MAX = 16;

let defaultEngine = wyomingEngine();

/** Replaces the active speech engine at runtime; pass null to disable. */
export function setSpeechEngine(engine) {
  defaultEngine = engine ?? null;
}

/** Returns the currently configured speech engine, or null. */
export function getSpeechEngine() {
  return defaultEngine;
}

export class SpeechError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "SpeechError";
    this.code = code;
    this.status = status;
  }
}

const isAudible = (pcm) => {
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    if (sample > SILENCE_PEAK_MAX || sample < -SILENCE_PEAK_MAX) return true;
  }
  return false;
};

/**
 * Validates a RIFF/WAVE buffer as 16kHz 16-bit mono PCM within MAX_SECONDS and
 * rejects empty or silent clips. Never copies PCM bytes or touches disk. Pure.
 */
export function parseWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { ok: false, status: 422, code: "empty_audio", error: "the audio is empty" };
  }
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return { ok: false, status: 400, code: "bad_audio", error: "send 16kHz 16-bit mono PCM WAV audio" };
  }

  let fmt = null;
  let pcm = null;
  let offset = 12;

  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > buf.length) {
      return { ok: false, status: 400, code: "bad_audio", error: "send 16kHz 16-bit mono PCM WAV audio" };
    }
    if (id === "fmt ") {
      if (size < 16) return { ok: false, status: 400, code: "bad_audio", error: "send 16kHz 16-bit mono PCM WAV audio" };
      fmt = {
        audioFormat: buf.readUInt16LE(start),
        channels: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4),
        bitsPerSample: buf.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      if (size % 2 !== 0) return { ok: false, status: 400, code: "bad_audio", error: "send 16kHz 16-bit mono PCM WAV audio" };
      pcm = buf.subarray(start, end);
      break;
    }
    offset = end + (size & 1);
  }

  if (!fmt || !pcm) {
    return { ok: false, status: 400, code: "bad_audio", error: "send 16kHz 16-bit mono PCM WAV audio" };
  }
  if (fmt.audioFormat !== 1 || fmt.channels !== CHANNELS || fmt.sampleRate !== SAMPLE_RATE || fmt.bitsPerSample !== BITS_PER_SAMPLE) {
    return { ok: false, status: 400, code: "bad_audio", error: "send 16kHz 16-bit mono PCM WAV audio" };
  }
  if (pcm.length === 0) {
    return { ok: false, status: 422, code: "empty_audio", error: "the audio is empty" };
  }
  if (pcm.length > MAX_PCM_BYTES) {
    return { ok: false, status: 413, code: "audio_too_long", error: `audio is longer than ${MAX_SECONDS} seconds` };
  }
  if (!isAudible(pcm)) {
    return { ok: false, status: 422, code: "empty_audio", error: "the audio is silent" };
  }

  return {
    ok: true,
    pcm,
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS,
    bitsPerSample: BITS_PER_SAMPLE,
    durationMs: Math.round((pcm.length / BYTES_PER_SECOND) * 1000),
  };
}

/** Creates a speech service around a pluggable engine provider `{ name, configured(), transcribe(...) }`. */
export function createSpeechService({ engine = getSpeechEngine } = {}) {
  const resolve = () => (typeof engine === "function" ? engine() : engine);
  const ready = (e) => Boolean(e && typeof e.transcribe === "function" && (typeof e.configured === "function" ? e.configured() : true));

  return {
    configured: () => ready(resolve()),

    async transcribe({ wav, pcm, sampleRate, channels, bitsPerSample, durationMs, lang, signal }) {
      const current = resolve();
      if (!ready(current)) throw new SpeechError("not_configured", "speech recognition is not set up", 503);
      let out;
      try {
        out = await current.transcribe({ wav, pcm, sampleRate, channels, bitsPerSample, durationMs, lang, signal });
      } catch (err) {
        if (err instanceof SpeechError) throw err;
        debug.error("device speech (%s): %s", current.name ?? "engine", err?.message ?? err);
        throw new SpeechError("speech_failed", "speech recognition failed", 502);
      }
      const raw = typeof out === "string" ? out : out?.text;
      const text = typeof raw === "string" ? raw.trim() : "";
      if (!text) throw new SpeechError("empty_audio", "no speech in audio", 422);
      return { text };
    },
  };
}
