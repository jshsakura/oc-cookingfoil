/**
 * Speech-to-text from a paired console's microphone, at POST /api/device/speech.
 *
 * Uses the exact same console authentication as POST /api/device/chat: paired console keys
 * (X-Device-Key + X-Access-Key) or a console session token, bound to an active owner account.
 * Accepts 16kHz 16-bit mono PCM (WAV) up to 15 seconds (480,000 PCM bytes) with ?lang=ko|en
 * (defaulting from Accept-Language, else "en"). Audio stays in memory only and is never saved.
 *
 *   200 { text }                               transcribed words
 *   400 { error, code: bad_lang | bad_audio }  invalid lang or non-matching WAV/PCM format
 *   401 { error }                              not a paired console
 *   403 { error }                              no active account holds this console
 *   413 { error, code: audio_too_long }        over 15 seconds or 512 KB
 *   422 { error, code: empty_audio }           empty, silent, or unrecognizable speech
 *   429 { error, code: rate_limited }          rate limit hit; Retry-After set
 *   502 { error, code: speech_failed }         transcription engine failed
 *   503 { error, code: not_configured }        no transcription engine configured
 */
import express from "express";
import { requestLang } from "../meta/langs.js";
import { createKeyRate } from "../security/key-rate.js";
import { tooManyRequests } from "../security/retry-after.js";
import { BODY_MAX_BYTES, createSpeechService, MAX_PCM_BYTES, MAX_SECONDS, parseWav, SpeechError } from "../speech/service.js";
import { accountHolding, consoleOf, LANGS } from "./device-chat.js";
import debug from "../debug.js";

export { BODY_MAX_BYTES, MAX_PCM_BYTES, MAX_SECONDS };
export const RATE_MAX = 10;
export const RATE_WINDOW_MS = 10 * 60 * 1000;
const SPEECH_TIMEOUT_MS = 30_000;
const NOT_SET_UP = "speech recognition is not set up";

function resolveLang(req) {
  const raw = req.query?.lang;
  const asked = Array.isArray(raw) ? raw[0] : raw;
  if (asked !== undefined && asked !== "") return LANGS.includes(asked) ? asked : null;
  return requestLang(req) === "ko" ? "ko" : "en";
}

export default function deviceSpeechRouter({
  service = () => createSpeechService(),
  enabled = () => true,
  ownerOf = accountHolding,
  rate = createKeyRate({ max: RATE_MAX, windowMs: RATE_WINDOW_MS }),
} = {}) {
  const router = express.Router();

  const gate = (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const deviceKey = consoleOf(req);
    if (!deviceKey) return res.status(401).json({ error: "a paired console only" });
    const holder = ownerOf(deviceKey);
    if (!holder?.owner) return res.status(403).json({ error: "no account holds this console" });
    if (!enabled() || !service().configured()) return res.status(503).json({ error: NOT_SET_UP, code: "not_configured" });
    req.speechConsole = { deviceKey, ...holder };
    next();
  };

  router.post("/", gate, express.raw({ type: () => true, limit: BODY_MAX_BYTES }), async (req, res) => {
    const lang = resolveLang(req);
    if (!lang) return res.status(400).json({ error: `lang must be ${LANGS.join(" or ")}`, code: "bad_lang" });

    const parsed = parseWav(req.body);
    if (!parsed.ok) return res.status(parsed.status).json({ error: parsed.error, code: parsed.code });

    const hit = rate.hit(req.speechConsole.deviceKey);
    if (!hit.ok) {
      return tooManyRequests(res, hit.retryAfterSec).json({
        error: `too many speech requests; try again in ${hit.retryAfterSec} seconds`,
        code: "rate_limited",
      });
    }

    const gone = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) gone.abort();
    });

    try {
      const { text } = await service().transcribe({
        wav: req.body,
        pcm: parsed.pcm,
        sampleRate: parsed.sampleRate,
        channels: parsed.channels,
        bitsPerSample: parsed.bitsPerSample,
        durationMs: parsed.durationMs,
        lang,
        signal: AbortSignal.any([gone.signal, AbortSignal.timeout(SPEECH_TIMEOUT_MS)]),
      });
      res.json({ text });
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof SpeechError) {
        return res.status(err.status).json({ error: err.status === 503 ? NOT_SET_UP : err.message, code: err.code });
      }
      debug.error("device speech: %s", err?.stack ?? err);
      res.status(502).json({ error: "speech recognition failed", code: "speech_failed" });
    }
  });

  router.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    res.set("Cache-Control", "no-store");
    if (err?.type === "entity.too.large" || err?.status === 413) {
      return res.status(413).json({ error: `audio is longer than ${MAX_SECONDS} seconds`, code: "audio_too_long" });
    }
    res.status(400).json({ error: "send 16kHz 16-bit mono PCM WAV audio", code: "bad_audio" });
  });

  return router;
}
