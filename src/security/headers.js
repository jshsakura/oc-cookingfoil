/**
 * Defensive response headers. Nothing fancy — just stop us from
 * volunteering information attackers like.
 */
import { policy, withNonce } from "./csp.js";

const NO_INLINE = policy();

export default function defensiveHeaders() {
  return (req, res, next) => {
    res.removeHeader("X-Powered-By");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("X-Frame-Options", "DENY");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-DNS-Prefetch-Control", "off");
    // A personal server: no index, no snippets or cached copies, no AI training (no-crawl.js turns crawlers away).
    res.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex, noai, noimageai");
    // Permissions-Policy: drop a few we'll never need from a library server.
    res.set("Permissions-Policy", "interest-cohort=(), camera=(), geolocation=(), microphone=()");
    // No inline script unless the page marks its own (csp.js); a route that sets its own policy keeps it.
    res.set("Content-Security-Policy", NO_INLINE);
    const send = res.send;
    res.send = function sendWithNonce(body) {
      const marked = typeof body === "string" ? withNonce(body) : null;
      if (!marked) return send.call(this, body);
      this.set("Content-Security-Policy", marked.policy);
      return send.call(this, marked.html);
    };
    next();
  };
}
