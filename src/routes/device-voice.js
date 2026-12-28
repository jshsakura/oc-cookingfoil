/**
 * Reads an answer out loud on a paired console, at POST /api/device/voice. Signing in is that of POST /api/device/chat:
 * the console's own keys, held by an active account. Nothing is kept.
 *
 *   { text, lang? }   text: 1 to TEXT_MAX characters; lang: "ko" or "en"
 *   200 audio/wav     16 kHz mono IMA ADPCM, sent while it is being said; its head claims more than there is
 *   400 { error }     the body is not that
 *   401 { error }     not a paired console
 *   403 { error }     no active account holds this console
 *   429 { error }     too many; Retry-After set
 *   502 { error }     the voice server failed before it said anything (later, the connection is cut)
 *   503 { error, code: not_configured }   no voice server
 */
import express from "express";
import { DEVICE_REPLY_MAX } from "../chat/persona.js";
import debug from "../debug.js";
import { createKeyRate } from "../security/key-rate.js";
import { tooManyRequests } from "../security/retry-after.js";
import { sayAloud, voiceConfigured } from "../speech/voice.js";
import { accountHolding, consoleOf, LANGS } from "./device-chat.js";

export const TEXT_MAX = DEVICE_REPLY_MAX;
export const RATE_MAX = 30;
export const RATE_WINDOW_MS = 10 * 60 * 1000;
const SAY_TIMEOUT_MS = 120_000;

export default function deviceVoiceRouter({
  say = sayAloud,
  configured = voiceConfigured,
  ownerOf = accountHolding,
  rate = createKeyRate({ max: RATE_MAX, windowMs: RATE_WINDOW_MS }),
} = {}) {
  const router = express.Router();

  const gate = (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const deviceKey = consoleOf(req);
    if (!deviceKey) return res.status(401).json({ error: "a paired console only" });
    if (!ownerOf(deviceKey)?.owner) return res.status(403).json({ error: "no account holds this console" });
    if (!configured()) return res.status(503).json({ error: "reading aloud is not set up", code: "not_configured" });
    req.voiceConsole = deviceKey;
    next();
  };

  router.post("/", gate, express.json({ limit: "8kb" }), async (req, res) => {
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    const lang = req.body?.lang ?? "en";
    if (!text || [...text].length > TEXT_MAX) return res.status(400).json({ error: `text must be 1 to ${TEXT_MAX} characters` });
    if (!LANGS.includes(lang)) return res.status(400).json({ error: `lang must be ${LANGS.join(" or ")}` });
    const hit = rate.hit(req.voiceConsole);
    if (!hit.ok) return tooManyRequests(res, hit.retryAfterSec).json({ error: `too much to read; try again in ${hit.retryAfterSec} seconds` });

    const gone = new AbortController();
    res.on("close", () => gone.abort());
    try {
      for await (const sound of say({ text, lang, signal: AbortSignal.any([gone.signal, AbortSignal.timeout(SAY_TIMEOUT_MS)]) })) {
        if (!res.headersSent) res.type("audio/wav");
        if (!res.write(sound)) await new Promise((go) => { res.once("drain", go); res.once("close", go); });
        if (gone.signal.aborted) return;
      }
      res.end();
    } catch (err) {
      if (gone.signal.aborted) return;
      debug.error("device voice: %s", err?.message ?? err);
      if (res.headersSent) return res.destroy();
      res.status(502).json({ error: "it could not be read out" });
    }
  });

  router.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    res.status(400).json({ error: "send JSON: { text, lang }" });
  });

  return router;
}
