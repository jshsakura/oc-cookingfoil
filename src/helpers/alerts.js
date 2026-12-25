/**
 * Operator alerts on Telegram, set up from the admin page's alerts tab (kept as
 * the "telegram" integration). Each alert names one of EVENTS, and it is sent
 * only when the admin left that event on.
 *
 * Kept quiet on purpose:
 *   - the same subject (a console, an address) is told once per DEDUPE_MS, so a
 *     console that keeps polling does not flood the chat;
 *   - a digest event (dangerous access) sends its first hit at once, then
 *     gathers the rest for DIGEST_MS and sends one summary with the count, the
 *     number of addresses and the paths tried most.
 *   - approval alerts (a console, a Google account) send the first
 *     APPROVAL_BURST of each APPROVAL_WINDOW_MS at once, buttons and all; the
 *     rest are counted and told in one summary without buttons when the window
 *     ends, so a flood of strangers can neither bury the chat nor use up the
 *     buttons a real console needs. A chat request (`burst`) is held the same
 *     way, without buttons.
 *   - an event told in one message however its items trickle in (new games) is
 *     held by gather() for DIGEST_MS from the first item.
 * Every alert, sent or not, lands in a short history the alerts tab shows.
 *
 * Alerts carry no passwords, keys, addresses or e-mail: only enough to know
 * what happened and that something may need doing on the admin page.
 *
 * They are written in the language the admin picked (`lang`, alert-messages.js):
 * callers pass a function of `t`, rendered once when the alert is raised.
 *
 * An approval alert (a console, a Google account) also carries [승인] [거절]
 * buttons unless the admin turned them off; each stands for a one-time token
 * (approval-tokens.js) and telegram-updates.js receives the presses.
 */
import fs from "fs";
import path from "path";
import debug from "../debug.js";
import { dataDir, publicBaseUrl } from "./envs.js";
import * as integrations from "../security/integrations.js";
import * as approvalTokens from "../security/approval-tokens.js";
import { DEFAULT_LANG, LANGS, render, translator } from "./alert-messages.js";
import { downloadSecurityHistory } from "./download-security-history.js";

/** What can be told, with what the admin page says about each; `on` is the default. */
export const EVENTS = {
  device: { label: translator("ko")("event.device"), desc: translator("ko")("eventDesc.device"), on: true },
  deviceApproved: { label: translator("ko")("event.deviceApproved"), desc: translator("ko")("eventDesc.deviceApproved"), on: true },
  account: { label: translator("ko")("event.account"), desc: translator("ko")("eventDesc.account"), on: true },
  lockout: { label: translator("ko")("event.lockout"), desc: translator("ko")("eventDesc.lockout"), on: true },
  probe: { label: translator("ko")("event.probe"), desc: translator("ko")("eventDesc.probe"), on: true },
  inbox: { label: translator("ko")("event.inbox"), desc: translator("ko")("eventDesc.inbox"), on: true },
  direct: { label: translator("ko")("event.direct"), desc: translator("ko")("eventDesc.direct"), on: true },
  nsz: { label: translator("ko")("event.nsz"), desc: translator("ko")("eventDesc.nsz"), on: true },
  security: { label: translator("ko")("event.security"), desc: translator("ko")("eventDesc.security"), on: true },
  server: { label: translator("ko")("event.server"), desc: translator("ko")("eventDesc.server"), on: true },
  plugin: { label: translator("ko")("event.plugin"), desc: translator("ko")("eventDesc.plugin"), on: true },
  damaged: { label: translator("ko")("event.damaged"), desc: translator("ko")("eventDesc.damaged"), on: true },
  chat: { label: translator("ko")("event.chat"), desc: translator("ko")("eventDesc.chat"), on: true },
  added: { label: translator("ko")("event.added"), desc: translator("ko")("eventDesc.added"), on: true },
};
export const DEDUPE_MS = 30 * 60 * 1000;
export const DIGEST_MS = 10 * 60 * 1000;
export const APPROVAL_BURST = 3;
export const APPROVAL_WINDOW_MS = 10 * 60 * 1000;
// The repeat guard forgets a subject after DEDUPE_MS, and never holds more than this many.
export const DEDUPE_MAX = 1000;
const SEND_TIMEOUT_MS = 10_000;
const HISTORY_MAX = 50;
const CAPTION_MAX = 1024;
const API = "https://api.telegram.org";
const HISTORY_FILE = path.join(dataDir, "security", "alerts-history.json");

const lastSent = new Map();
const digests = new Map(); // event → { since, count, subjects: Set, paths: Map, timer }
const bursts = new Map(); // event → { since, sent, held, timer }
let fetchImpl = (...args) => fetch(...args);
let history = null;

function readHistory() {
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed.slice(-HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

function remember(entry) {
  history ??= readHistory();
  history.push(entry);
  if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
  try {
    fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${HISTORY_FILE}.tmp`, JSON.stringify(history), { mode: 0o600 });
    fs.renameSync(`${HISTORY_FILE}.tmp`, HISTORY_FILE);
  } catch (err) {
    debug.log("alerts: history not saved: %s", err.message);
  }
  return entry;
}

/**
 * The newest alerts first: [{ at, event, text, status: sent|failed|held|off, detail? }].
 * By when each happened: a sent one is written down only once Telegram answers.
 */
export const recent = () => [...(history ??= readHistory()), ...downloadSecurityHistory(alertLang())]
  .map((e, i) => [e, i])
  .sort((a, b) => b[0].at - a[0].at || b[1] - a[1])
  .map(([e]) => e);

/** One history entry as a viewer reads it: its words and its note in `lang`, or as written when it has no such words. */
export function historyIn({ texts, detailKey, ...entry }, lang) {
  const l = LANGS.includes(lang) ? lang : "en";
  return { ...entry, text: texts?.[l] ?? entry.text, ...(detailKey ? { detail: translator(l)(detailKey) } : {}) };
}

/** The events the admin has on: a saved comma list, "-" for none, empty for the defaults. */
export function enabledEvents(list = integrations.get("telegram").events) {
  if (!list) return Object.keys(EVENTS).filter((k) => EVENTS[k].on);
  if (list === "-") return [];
  return list.split(",").filter((k) => k in EVENTS);
}

/** Whether the admin wants this event (see enabledEvents). */
export const wanted = (event, list) => enabledEvents(list).includes(event);

/** The language alerts are written in: the admin's pick, Korean by default. */
export const alertLang = (conf = integrations.get("telegram")) => conf.lang || DEFAULT_LANG;

/** Whether approval alerts carry buttons: on unless the admin saved "off". */
export const buttonsOn = (conf = integrations.get("telegram")) => conf.buttons !== "off";

/**
 * Calls one Bot API method; resolves to Telegram's answer ({ ok, result?, description? }).
 * `signal` cuts it short as well as the timeout.
 */
export async function callTelegram(botToken, method, body, { timeoutMs = SEND_TIMEOUT_MS, signal } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const r = await fetchImpl(`${API}/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  return r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
}

/** Sends one message; resolves to Telegram's answer ({ ok, description? }). */
export function sendTelegram({ botToken, chatId }, text, extra = {}) {
  return callTelegram(botToken, "sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
}

/** The approve / refuse row for a request; each button carries "y:" or "n:" and the token. */
export const approvalKeyboard = (token, t = translator(alertLang())) => ({
  inline_keyboard: [[{ text: t("approveButton"), callback_data: `y:${token}` }, { text: t("refuseButton"), callback_data: `n:${token}` }]],
});

/** The bot's own name, to show which bot is set up; null when the token is refused. */
export async function botName(botToken) {
  const r = await fetchImpl(`${API}/bot${botToken}/getMe`, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  const d = await r.json().catch(() => ({ ok: false }));
  return d.ok ? d.result?.username ?? "" : null;
}

/** The chat an update came from, as the alerts tab lists it: { id, title }, or null. */
export function updateChat(u) {
  const c = (u.message ?? u.channel_post ?? u.my_chat_member ?? u.callback_query?.message ?? {}).chat;
  return c ? { id: String(c.id), title: c.title ?? c.first_name ?? c.username ?? "" } : null;
}

/**
 * The chats that wrote to the bot lately, for filling in the chat id: [{ id, title }].
 * Asks Telegram directly, so only for when the button loop isn't reading
 * updates (telegram-updates.js answers from its own while it runs).
 */
export async function recentChats(botToken) {
  const r = await fetchImpl(`${API}/bot${botToken}/getUpdates`, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  const d = await r.json().catch(() => ({ ok: false }));
  if (!d.ok) return null;
  const chats = new Map();
  for (const u of d.result ?? []) {
    const c = updateChat(u);
    if (c) chats.set(c.id, c);
  }
  return [...chats.values()];
}

const link = () => (publicBaseUrl ? `\n\n🔗 ${publicBaseUrl.replace(/\/$/, "")}/admin` : "");
// Each kind of alert leads with its own emoji, so the chat reads at a glance.
const EVENT_ICON = { device: "💌", account: "🙋", lockout: "🔒", security: "🛡️", probe: "🚨", inbox: "📥", direct: "🌐", nsz: "🗜️", server: "🚀", plugin: "🧩", damaged: "🩹", chat: "💬", added: "🎮", test: "🔔" };

/** Sends now and records how it went. Resolves to the history entry. */
async function deliver(event, text, now, title = translator(alertLang())(`event.${event}`), extra = {}, texts = null, photo = null) {
  const conf = integrations.get("telegram");
  try {
    const body = `${EVENT_ICON[event] ?? "🔔"} ${title} · CookingFoil\n\n${text}${link()}`;
    let d = photo && body.length <= CAPTION_MAX ? await callTelegram(conf.botToken, "sendPhoto", { chat_id: conf.chatId, photo, caption: body }) : null;
    // No picture, too long for a caption, or Telegram could not take the picture: the words alone.
    if (!d?.ok) d = await sendTelegram(conf, body, extra);
    if (!d.ok) debug.log("alerts: telegram refused: %s", d.description ?? "unknown");
    return remember({ at: now, event, text, ...(texts ? { texts } : {}), status: d.ok ? "sent" : "failed", ...(d.ok ? {} : { detail: d.description ?? "" }) });
  } catch (err) {
    debug.log("alerts: telegram unreachable: %s", err.message);
    return remember({ at: now, event, text, ...(texts ? { texts } : {}), status: "failed", detail: translator("ko")("detailTelegramFail"), detailKey: "detailTelegramFail" });
  }
}

function flushDigest(event) {
  const d = digests.get(event);
  digests.delete(event);
  clearTimeout(d?.timer);
  if (d?.done) return d.done([...d.items]);
  if (!d?.count) return;
  const top = [...d.paths].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p, n]) => `${p} (${n})`).join(", ");
  const mins = Math.round(DIGEST_MS / 60000);
  deliver(event, render((t) => t("probeDigest", { mins, count: d.count, addresses: d.subjects.size, top }), alertLang()), Date.now());
}

/**
 * Holds `items` for DIGEST_MS from the first of them, then hands all of them, each once, to
 * `done`, which raises the one alert.
 */
export function gather(event, items, done) {
  let d = digests.get(event);
  if (!d) {
    const timer = setTimeout(() => flushDigest(event), DIGEST_MS);
    timer.unref?.();
    d = { items: new Set(), done, timer };
    digests.set(event, d);
  }
  for (const item of items) d.items.add(item);
}

/** Forgets subjects told longer ago than DEDUPE_MS, then the oldest beyond DEDUPE_MAX. */
function pruneLastSent(now) {
  for (const [key, at] of lastSent) if (now - at >= DEDUPE_MS) lastSent.delete(key);
  while (lastSent.size > DEDUPE_MAX) lastSent.delete(lastSent.keys().next().value);
}

/** Ends an approval window: the requests held back in it are told in one summary, with no buttons. */
function flushBurst(event) {
  const b = bursts.get(event);
  bursts.delete(event);
  if (!b) return;
  clearTimeout(b.timer);
  if (!b.held) return;
  deliver(event, render((t) => t("moreWaiting", { count: b.held, kind: event }), alertLang()), Date.now());
}

/** Whether an approval alert may go out now with its buttons, or waits for the window's summary. */
function burstAllows(event, now) {
  let b = bursts.get(event);
  if (b && now - b.since >= APPROVAL_WINDOW_MS) {
    flushBurst(event);
    b = null;
  }
  if (!b) {
    const timer = setTimeout(() => flushBurst(event), APPROVAL_WINDOW_MS);
    timer.unref?.();
    b = { since: now, sent: 0, held: 0, timer };
    bursts.set(event, b);
  }
  if (b.sent < APPROVAL_BURST) {
    b.sent++;
    return true;
  }
  b.held++;
  return false;
}

/**
 * Raises an alert. `subject` tells repeats apart (a device key, an address) and
 * is never sent. `digest: { path }` gathers the event as described at the top.
 * `approval: { kind, ref }` names the request the buttons approve or refuse.
 * `burst` holds the alert like an approval alert, without buttons.
 * `photo` is a public picture URL; the message goes as its caption when it fits.
 * Fire and forget; returns whether a message is on its way.
 */
export function alert(event, message, { subject = "", now = Date.now(), digest = null, approval = null, burst = false, photo = null } = {}) {
  if (!(event in EVENTS)) return false;
  const text = render(message, alertLang());
  // The history page reads in its viewer's language, whichever one Telegram is written in.
  const texts = typeof message === "function" ? Object.fromEntries(LANGS.map((l) => [l, render(message, l)])) : null;
  const said = texts ? { text, texts } : { text };
  if (!integrations.configured("telegram") || !wanted(event)) {
    remember({ at: now, event, ...said, status: "off" });
    return false;
  }
  if (digest) {
    const d = digests.get(event);
    if (d) {
      d.count++;
      d.subjects.add(subject);
      if (digest.path) d.paths.set(digest.path, (d.paths.get(digest.path) ?? 0) + 1);
      return false;
    }
    const timer = setTimeout(() => flushDigest(event), DIGEST_MS);
    timer.unref?.();
    digests.set(event, { since: now, count: 0, subjects: new Set(), paths: new Map(), timer });
  } else {
    const key = `${event}:${subject}`;
    if (now - (lastSent.get(key) ?? -Infinity) < DEDUPE_MS) {
      remember({ at: now, event, ...said, status: "held", detail: translator("ko")("detailHeldSame"), detailKey: "detailHeldSame" });
      return false;
    }
    lastSent.delete(key);
    lastSent.set(key, now);
    pruneLastSent(now);
  }
  if ((approval || burst) && !burstAllows(event, now)) {
    remember({ at: now, event, ...said, status: "held", detail: translator("ko")("detailHeldBurst"), detailKey: "detailHeldBurst" });
    return false;
  }
  const extra = approval && buttonsOn() ? { reply_markup: approvalKeyboard(approvalTokens.issue(approval.kind, approval.ref, now)) } : {};
  deliver(event, text, now, undefined, extra, texts, photo);
  return true;
}

/** Sends a test message now, whatever the events; resolves to { ok, message }. */
export async function test() {
  if (!integrations.configured("telegram")) return { ok: false, message: translator("ko")("testNeedSetup") };
  const t = translator(alertLang());
  const on = enabledEvents().map((k) => t(`event.${k}`)).join(", ") || t("none");
  const e = await deliver("test", t("testSent", { on }), Date.now());
  return e.status === "sent" ? { ok: true, message: translator("ko")("testOk") } : { ok: false, message: e.detail || translator("ko")("testFail") };
}

/** Test-only: swap the fetch used and forget what was sent and gathered. */
export function setFetchForTests(impl) {
  fetchImpl = impl;
  lastSent.clear();
  for (const d of digests.values()) clearTimeout(d.timer);
  digests.clear();
  for (const b of bursts.values()) clearTimeout(b.timer);
  bursts.clear();
  history = [];
  approvalTokens.resetForTests();
}

/** Test-only: send a gathered digest, or end an approval window, now. */
export const flushForTests = (event) => (bursts.has(event) ? flushBurst(event) : flushDigest(event));

/** Test-only: how many subjects the repeat guard holds. */
export const dedupeSizeForTests = () => lastSent.size;
