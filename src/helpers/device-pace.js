/**
 * How fast an ESP32 device is in the hand, in the server's log.
 *
 * CookingFoil OS counts, since it was started, the slowest pictures of each screen and app and the holes in its
 * sound, and sends them along when it asks for the list of apps (X-Device-Pace). One line of the log for each new
 * answer: what is slow can then be looked up without a cable. Only a device that proved itself is listened to, and
 * only what has the expected form is written down.
 *
 *   X-Device-Pace: name drawn late worst open holes hole;...     (milliseconds, but for the counts)
 */
const MAX_LENGTH = 700;
const MAX_DEVICES = 200;
const ONE = /^([\w.-]{1,19}) (\d{1,10}) (\d{1,7}) (\d{1,7}) (\d{1,7}) (\d{1,7}) (\d{1,7})$/;

/** The rows of a header, or [] when any part of it has another form. Pure. */
export function readPace(header) {
  const text = String(header ?? "");
  if (!text || text.length > MAX_LENGTH) return [];
  const rows = text.split(";").map((part) => ONE.exec(part));
  if (rows.some((m) => !m)) return [];
  return rows.map(([, name, ...n]) => {
    const [drawn, late, worst, open, holes, hole] = n.map(Number);
    return { name, drawn, late, worst, open, holes, hole };
  });
}

/** One row for the log. Pure. */
export const paceText = (r) => `${r.name} worst ${r.worst} ms, 1% ${r.late} ms of ${r.drawn}${r.open ? `, opens in ${r.open} ms` : ""}${r.holes ? `, ${r.holes} sound gaps up to ${r.hole} ms` : ""}`;

export function devicePace(log = console.log) {
  const told = new Map();
  return (req, label) => {
    const device = req.pairedDevice;
    const header = device ? req.get("X-Device-Pace") : null;
    if (!header || told.get(device) === header) return;
    const rows = readPace(header);
    if (!rows.length) return;
    if (told.size >= MAX_DEVICES) told.clear();
    told.set(device, header);
    log(`device pace: ${label}: ${rows.map(paceText).join(" | ")}`);
  };
}
