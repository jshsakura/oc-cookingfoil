/**
 * Who a download token is made for (download-token.js): the console, with the
 * account behind it.
 *
 * One account may be signed in on two consoles at once, so a token belongs to
 * the device (the X-Device-Key header the client sends), together with the
 * account (a library account or a Google account). A paired console with no account is its own identity. A request
 * with an account but no device id (a browser) is told apart by a hash of its
 * User-Agent. A request with neither was not signed in, and gets no token.
 *
 * On the token lane (direct-lane.js) the identity is checked again on every request:
 * the account must still be allowed to sign in and, when the console was
 * approved (paired) at the time, it must still be approved. A token also
 * carries stamps of the account's password (a library account) and of the
 * paired console's access key: a new password or a new
 * pairing ends the tokens made before it.
 */
import crypto from "crypto";
import * as store from "./store.js";
import * as users from "./users.js";
import * as googleAccounts from "./google-accounts.js";
import { deviceKeyFromHeaders } from "./pairing.js";
import { passwordOwnerOk } from "./password-policy.js";
import { deviceOwner } from "./device-owner.js";

const AGENT_CHARS = 12;

/** The account behind a signed-in request ({ kind, id }), or null. */
export function accountOf(req) {
  if (req.webUser?.kind === "google") return { kind: "google", id: req.webUser.sub };
  if (req.auth?.user) return { kind: "user", id: req.auth.user };
  return null;
}

/**
 * The account a request reads as, written as an approval writes it (a library account's name, or
 * "google:<sub>"), or null: the account holding the console that asks, else the one signed in on the web.
 */
export function approverName(req) {
  const o = req.deviceOwner ?? (req.sessionDevice ? deviceOwner(req.sessionDevice) : null);
  if (o || req.pairedDevice || req.sessionDevice) return o?.state === "bound" ? nameOf(o.owner) : null;
  const acct = req.directSub?.acct ?? accountOf(req);
  return acct ? nameOf(acct) : null;
}
const nameOf = ({ kind, id }) => (kind === "google" ? googleAccounts.ownerOf(id) : id);

/** A short key for whom a request counts against: "<kind>:<id>" of its account, else its paired console. */
export function ownerKey(req) {
  const acct = accountOf(req);
  if (acct) return `${acct.kind}:${acct.id}`;
  if (req.pairedDevice) return `paired:${String(req.pairedDevice).slice(0, 8).toLowerCase()}`;
  return "anonymous";
}

const fingerprint = (v) => crypto.createHash("sha256").update(String(v)).digest("base64url").slice(0, 16);

/** The current stamp of an account's password, or null where it has none (Google). */
function accountStamp({ kind, id }) {
  if (kind === "user") return users.sessionStamp(id);
  return null;
}

/** The current stamp of an approved console's access key, or null. */
function deviceStamp(dev) {
  const hash = store.getDeviceAccessKeyHash(dev);
  return hash ? fingerprint(hash) : null;
}

/**
 * { acct, dev, agent, paired, stamp, dstamp } for a request that signed in, or null.
 * `paired` is whether the console is approved now; the token then requires it.
 */
export function requester(req) {
  const signedIn = accountOf(req);
  if (!signedIn && !req.pairedDevice) return null;
  // A token never pairs an account with a console the account does not hold (stillAllowed relies on it).
  // A console that proved itself with its access key stays the identity, and an account that does not hold it is
  // left out. A device key in a header proves nothing: beside an account it names a console only when that
  // account holds it, or anyone signed in could borrow another account's console by sending its key.
  const acct = signedIn && (!req.pairedDevice || holdsConsole(signedIn, req.pairedDevice)) ? signedIn : null;
  const header = req.pairedDevice ? null : deviceKeyFromHeaders(req);
  const dev = req.pairedDevice ?? (header && acct && holdsConsole(acct, header) ? header : null);
  const agent = dev ? null : crypto.createHash("sha256").update(String(req.get("user-agent") ?? "")).digest("base64url").slice(0, AGENT_CHARS);
  const paired = Boolean(dev && store.isDeviceApproved(dev));
  return { acct, dev: dev ?? null, agent, paired, stamp: acct ? accountStamp(acct) : null, dstamp: paired ? deviceStamp(dev) : null };
}

function accountAllowed({ kind, id }) {
  if (kind === "google") return googleAccounts.isApproved(id);
  // Session and download tokens traded for an account's password stop while that sign-in is off.
  return passwordOwnerOk() && users.isActive(id);
}

/**
 * Whether tokens made for `who` stopped only because the console's access key was replaced while it
 * stays approved and its account allowed (an enroll again, a new key from the admin). The console then
 * holds the new key, or is getting it: a request it sent with the old session is told to sign in
 * again, not to pair again.
 */
export function keyReplaced(who) {
  if (!who?.paired || !store.isDeviceApproved(who.dev) || deviceStamp(who.dev) === (who.dstamp ?? null)) return false;
  return stillAllowed({ ...who, dstamp: deviceStamp(who.dev) });
}

/** Whether the account `acct` ({ kind, id }) holds the approved console `dev`. */
function holdsConsole(acct, dev) {
  const o = deviceOwner(dev);
  return o?.state === "bound" && o.owner.kind === acct.kind && o.owner.id === acct.id;
}

/** Whether tokens made for `who` may still be used. */
export function stillAllowed(who) {
  if (!who || (!who.acct && !who.paired)) return false;
  if (who.acct && (!accountAllowed(who.acct) || accountStamp(who.acct) !== (who.stamp ?? null))) return false;
  // An account's token made on a console stays good only while that account holds the console.
  if (who.acct && who.dev && !holdsConsole(who.acct, who.dev)) return false;
  return !who.paired || (store.isDeviceApproved(who.dev) && deviceStamp(who.dev) === (who.dstamp ?? null));
}
