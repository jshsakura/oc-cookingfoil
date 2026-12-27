/**
 * Background Korean translation for retro game descriptions via the configured
 * chat LLM. Runs during background metadata sync (sync.js) as new games are
 * registered and matched, saves into retro-meta.json (koFrom: "llm"), and never
 * overwrites existing Korean text or admin-written edits.
 */
import { streamChat } from "../../chat/llm.js";
import { isConfigured, llmFromSettings } from "../../chat/service.js";
import debug from "../../debug.js";
import * as edits from "./edits.js";
import * as store from "./store.js";

const MAX_TEXT = 6000;
const TRANSLATE_TIMEOUT_MS = 30_000;
export const TRANSLATE_PER_TICK = 10;
export const FAIL_COOLDOWN_MS = 10 * 60 * 1000;
const SYSTEM_PROMPT = [
  "Translate the following retro video game description from English into natural Korean formal polite prose.",
  "Keep game titles, proper nouns, and factual details accurate.",
  "Reply with only the Korean translation, without markdown, quotes, or extra notes.",
].join(" ");

const failedAt = new Map();

/** Records with an English description, no Korean description (in store or admin edits), and eligible for LLM translation. Pure. */
export function translateDue(records, now, limit = TRANSLATE_PER_TICK, {
  hasEdit = (key) => Boolean(edits.get(key)?.description?.ko),
  failed = failedAt,
  cooldownMs = FAIL_COOLDOWN_MS,
} = {}) {
  return Object.entries(records)
    .filter(([key, r]) => {
      if (!r || r.miss || r.description?.ko) return false;
      if (typeof r.description?.en !== "string" || !r.description.en.trim()) return false;
      // If the record links an English Wikipedia article, let koBatch try Korean Wikipedia first.
      if (r.wiki && !r.koTriedAt) return false;
      if (hasEdit(key)) return false;
      const lastFail = failed.get(key);
      return lastFail === undefined || now - lastFail >= cooldownMs;
    })
    .slice(0, limit);
}

/** Translates one English description into Korean via `stream`. Throws on empty or failed response. */
export async function translateDescription(sourceEn, { cfg, stream = streamChat, timeoutMs = TRANSLATE_TIMEOUT_MS } = {}) {
  let text = "";
  for await (const e of stream({
    ...cfg,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: sourceEn },
    ],
    timeoutMs,
  })) {
    if (e.type === "text") text += e.delta;
  }
  const ko = text.replace(/\r\n?/g, "\n").trim().slice(0, MAX_TEXT);
  if (!ko) throw new Error("empty translation");
  return ko;
}

const pause = (ms) => (ms ? new Promise((r) => setTimeout(r, ms)) : null);

/**
 * Translates up to `limit` retro descriptions lacking Korean text using the
 * configured chat LLM and saves them to retro-meta store without touching
 * admin edits or overwriting already-present Korean descriptions.
 */
export async function translateBatch({
  llmConfig = llmFromSettings,
  stream = streamChat,
  now = Date.now,
  pauseMs = 0,
  limit = TRANSLATE_PER_TICK,
} = {}) {
  const cfg = llmConfig();
  if (!isConfigured(cfg)) return 0;

  const due = translateDue(store.all(), now(), limit);
  if (!due.length) return 0;

  let done = 0;
  for (const [key, r] of due) {
    const sourceEn = r.description.en;
    try {
      const ko = await translateDescription(sourceEn, { cfg, stream });
      if (edits.get(key)?.description?.ko) continue;
      const latest = store.get(key);
      if (!latest || latest.miss || latest.description?.ko || latest.description?.en !== sourceEn) continue;
      failedAt.delete(key);
      store.replace({
        ...store.all(),
        [key]: { ...latest, description: { ...latest.description, ko }, koFrom: "llm" },
      });
      done++;
    } catch (err) {
      failedAt.set(key, now());
      const safeMsg = cfg.apiKey ? String(err?.message ?? err).split(cfg.apiKey).join("***") : String(err?.message ?? err);
      debug.error("retro meta: translate %s: %s", key, safeMsg);
    }
    if (pauseMs) await pause(pauseMs);
  }
  return done;
}

/** For tests: clears failure cooldown state. */
export function resetTranslator() {
  failedAt.clear();
}
