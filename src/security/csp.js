/**
 * Content-Security-Policy: the browser runs only the scripts the server itself wrote,
 * so text that slips into a page as markup stays text.
 *
 * A page built per request marks its inline scripts with NONCE, and the response
 * swaps the slot for a nonce of its own (security/headers.js). The slot is random
 * per process and never leaves it, so markup that came from outside cannot carry it.
 * A page encoded once and cached (routes/landing.js) lists the hashes of its scripts.
 *
 * Only script, plugin, base and framing rules are strict. Pictures, media and requests
 * go anywhere: art comes from the direct download address and from outside hosts.
 */
import crypto from "node:crypto";

export const NONCE_SLOT = `slot-${crypto.randomBytes(18).toString("base64url")}`;
/** Goes inside the opening tag of an inline script, right after the tag name. */
export const NONCE = ` nonce="${NONCE_SLOT}"`;

/**
 * The policy with these extra script sources ('nonce-…' or 'sha256-…'). Pure.
 * 'unsafe-inline' is for browsers older than nonces and hashes; one that knows either ignores it.
 */
export function policy(scriptSources = []) {
  const inline = scriptSources.length ? ` ${scriptSources.join(" ")} 'unsafe-inline'` : "";
  return [
    "default-src 'self'",
    `script-src 'self'${inline}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src * data: blob:",
    "media-src * data: blob:",
    "connect-src *",
    "frame-src https://www.youtube-nocookie.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** A fresh nonce and `html` with its slots filled, or null when the page marks no script. */
export function withNonce(html) {
  if (!html.includes(NONCE_SLOT)) return null;
  const nonce = crypto.randomBytes(16).toString("base64");
  return { html: html.replaceAll(NONCE_SLOT, nonce), policy: policy([`'nonce-${nonce}'`]) };
}

const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script/gi;
const DATA_BLOCK = /\btype="application\/(?:ld\+)?json"/i;

/** The 'sha256-…' source of every inline script in a page the server assembled itself. Pure. */
export function scriptHashes(html) {
  const out = new Set();
  for (const [, attrs, body] of html.matchAll(INLINE_SCRIPT)) {
    if (!DATA_BLOCK.test(attrs)) out.add(`'sha256-${crypto.createHash("sha256").update(body).digest("base64")}'`);
  }
  return [...out];
}

const RUNS_AS_SCRIPT = /\.(?:m?js|cjs)$/i;

/**
 * express.static's setHeaders for a folder of people's files: a script kept there is a download,
 * not a file a page of this server can load as its own ('self' trusts every path of the origin).
 */
export function asDownload(res, file) {
  if (RUNS_AS_SCRIPT.test(file)) res.set({ "Content-Type": "application/octet-stream", "Content-Disposition": "attachment" });
}
