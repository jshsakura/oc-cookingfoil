/**
 * One question from a paired console to the chat, at POST /api/device/chat.
 *
 * This is a deliberate, narrow exception to "the chat is a person's tool" (routes/chat.js, whose
 * chatWho still turns every console away): one read-only question from a console its owner
 * approved. The handheld has no keyboard, so it sends a short preset or dictated question and shows
 * the answer. What keeps the exception narrow:
 *   - only a console that proved itself with its own keys (X-Device-Key and X-Access-Key, or the
 *     session token made from them) gets in; a web sign-in, an account's session that names a
 *     console by header, and an automation token are all 401
 *   - it runs as the account that approved the console, under policy.DEVICE_TIERS: lookups in the
 *     library, recommendations and the guide. No write, no send, no wishlist change, and nothing
 *     that waits for a decision, so the admin is never asked anything on a console's behalf
 *   - one turn: no conversation is read or kept here; the console keeps its own and sends the end of it as history
 *   - each console may ask RATE_MAX times per RATE_WINDOW_MS
 *
 *   POST /api/device/chat   { message, lang?, stream?, history? }
 *        message  text, 1 to 500 characters once trimmed
 *        lang     "en" (default) or "ko": the language of the answer
 *        stream   true: the answer as it is written, one JSON object a line (application/x-ndjson)
 *        history  what was said before, oldest first: up to 8 of { role: "user" | "assistant", text }, text up to
 *                 600 characters. Only words: it gives the console nothing it could not ask for
 *     → 200 { reply }       plain text, no markdown, at most 600 characters
 *       400 { error }       the body is not that
 *       401 { error }       not a paired console
 *       403 { error }       no account holds this console (approved by the admin, automatically or from Telegram)
 *       429 { error }       too many questions; Retry-After says how many seconds to wait
 *       502 { error }       the model failed or said nothing
 *       503 { error: "chat is not set up" }   the chat is off, or has no model
 *     Every answer carries Cache-Control: no-store.
 *     With stream, everything refused before the model is asked is answered as above. Then 200 and:
 *       {"delta":"…"}     more words, as the model wrote them, at most DELTA_MAX characters
 *       {"clear":true}    the words so far were not the answer: it went to look something up
 *       (an empty line)   nothing new; the console gives up on a connection silent for 8 seconds
 *       {"reply":"…"}     last: the whole answer as above, which replaces the words shown so far
 *       {"error":"…"}     last instead: the model failed or said nothing
 */
import express from "express";
import * as env from "../helpers/envs.js";
import { chatService, ChatError } from "../chat/service.js";
import { createKeyRate } from "../security/key-rate.js";
import { DEVICE_REPLY_MAX } from "../chat/persona.js";
import { tooManyRequests } from "../security/retry-after.js";
import { deviceOwner } from "../security/device-owner.js";
import * as store from "../security/store.js";
import debug from "../debug.js";

export const RATE_MAX = 10;
export const RATE_WINDOW_MS = 10 * 60 * 1000;
export const MESSAGE_MAX = 500;
export const LANGS = ["en", "ko"];
export const HISTORY_MAX = 8;
const ROLES = ["user", "assistant"];
// The longest thing either side can have said.
const HISTORY_TEXT_MAX = Math.max(MESSAGE_MAX, DEVICE_REPLY_MAX);
// A console waits on one plain answer, so the whole turn is given up after this long.
const TURN_TIMEOUT_MS = 60_000;
const NOT_SET_UP = "chat is not set up";
const KEEP_ALIVE_MS = 5000;
// The console reads a delta into 256 bytes, and a character is at most four.
export const DELTA_MAX = 60;

/**
 * The console a request proved itself as, or null. req.pairedDevice is set only for the console's
 * own keys or a session made from them; a session made from an account's sign-in names a console by
 * a header anyone can send (req.sessionDevice), so it does not count, and neither does a token.
 */
export const consoleOf = (req) => (req.apiToken || !req.pairedDevice ? null : req.pairedDevice);

/** The account holding a console: { owner, name } with owner as the web chat names it, or null when no active account does. */
export function accountHolding(deviceKey) {
  const held = deviceOwner(deviceKey);
  if (held?.state !== "bound" || !held.active) return null;
  return { owner: store.deviceAddedBy(deviceKey), name: held.owner.displayName };
}

/** What was said before as [{ role, text }], [] when nothing is sent, or null when it is not that. Pure. */
export function parseHistory(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > HISTORY_MAX) return null;
  const said = value.map((h) => ({ role: h?.role, text: typeof h?.text === "string" ? h.text.trim() : "" }));
  return said.every((h) => ROLES.includes(h.role) && h.text && h.text.length <= HISTORY_TEXT_MAX) ? said : null;
}

/** The request body as { message, lang, history }, or null when it is not one. Pure. */
export function parseQuestion(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { message, lang = "en" } = body;
  if (typeof message !== "string" || !LANGS.includes(lang)) return null;
  const text = message.trim();
  const history = parseHistory(body.history);
  return text && text.length <= MESSAGE_MAX && history ? { message: text, lang, history } : null;
}

/** Opens `res` as lines of JSON, kept awake with empty lines: { onEvent } for service.ask, { end } for the last line. */
function openLines(res, keepAliveMs) {
  res.status(200).set({ "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const line = (value) => res.write(`${JSON.stringify(value)}\n`);
  const awake = setInterval(() => res.write("\n"), keepAliveMs);
  res.on("close", () => clearInterval(awake));
  return {
    onEvent(e) {
      if (e.type === "clear") return line({ clear: true });
      const letters = [...e.delta];
      for (let i = 0; i < letters.length; i += DELTA_MAX) line({ delta: letters.slice(i, i + DELTA_MAX).join("") });
    },
    end(value) {
      clearInterval(awake);
      res.end(`${JSON.stringify(value)}\n`);
    },
  };
}

export default function deviceChatRouter({
  service = () => chatService(env.dataDir), enabled = () => env.chatEnabled, ownerOf = accountHolding,
  rate = createKeyRate({ max: RATE_MAX, windowMs: RATE_WINDOW_MS }), keepAliveMs = KEEP_ALIVE_MS,
} = {}) {
  const router = express.Router();

  // Who is asking comes first: a stranger learns nothing about the chat, and no body is read for one.
  const gate = (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const deviceKey = consoleOf(req);
    if (!deviceKey) return res.status(401).json({ error: "a paired console only" });
    const holder = ownerOf(deviceKey);
    if (!holder?.owner) return res.status(403).json({ error: "no account holds this console" });
    if (!enabled() || !service().configured()) return res.status(503).json({ error: NOT_SET_UP });
    req.chatConsole = { deviceKey, ...holder };
    next();
  };

  router.post("/", gate, express.json({ limit: "8kb" }), async (req, res) => {
    const question = parseQuestion(req.body);
    if (!question) return res.status(400).json({ error: `send { message, lang }: message is 1 to ${MESSAGE_MAX} characters, lang is ${LANGS.join(" or ")}, history is up to ${HISTORY_MAX} of { role, text }` });
    const { deviceKey, owner, name } = req.chatConsole;
    const hit = rate.hit(deviceKey);
    if (!hit.ok) return tooManyRequests(res, hit.retryAfterSec).json({ error: `too many questions; try again in ${hit.retryAfterSec} seconds` });
    const gone = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) gone.abort();
    });
    const lines = req.body.stream === true ? openLines(res, keepAliveMs) : null;
    try {
      // `device:` keeps the host apart from the owner's web chat (`user:`), which runs under a wider table.
      const { reply } = await service().ask({ account: `device:${owner}`, owner, name, ...question, signal: AbortSignal.any([gone.signal, AbortSignal.timeout(TURN_TIMEOUT_MS)]), onEvent: lines?.onEvent });
      if (lines) return lines.end({ reply });
      res.json({ reply });
    } catch (err) {
      const known = err instanceof ChatError;
      if (!known) debug.error("device chat: %s", err?.stack ?? err);
      const error = !known ? "the chat failed" : err.status === 503 ? NOT_SET_UP : err.message;
      if (lines) return lines.end({ error });
      if (res.headersSent) return res.end();
      res.status(known ? err.status : 500).json({ error });
    }
  });

  // A body express.json could not read (broken JSON, too large).
  router.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    res.set("Cache-Control", "no-store").status(400).json({ error: "the body is not JSON this route takes" });
  });

  return router;
}
