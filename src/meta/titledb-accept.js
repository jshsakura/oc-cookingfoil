/** Checks a downloaded region file and puts it, with its slim sibling, in place of the cached one. */
import { readFile, rename } from "fs/promises";
import { atomicWrite, keepDropped, slimFromJson } from "./titledb-slim.js";

// A mirror can answer 200 with the wrong file (an error page, another JSON).
// Saving that would replace a region's names with nothing, so a download is
// kept only when it holds games and doesn't shrink the region to under half.
export const MIN_ENTRIES = 10;

async function previousSlim(slimPath) {
  try {
    return JSON.parse(await readFile(slimPath, "utf-8"));
  } catch {
    return null;
  }
}

const countOf = (slim) => (slim ? Object.keys(slim).filter((k) => k !== "_schemaVersion").length : 0);

/** Why a downloaded region must not replace the cached one, or null when it may. */
export function rejectReason(count, before) {
  if (count < MIN_ENTRIES) return `only ${count} games`;
  if (count * 2 < before) return `${count} games, down from ${before}`;
  return null;
}

/** Throws, leaving the cached files as they are, when the download must not replace them. */
export async function acceptRegion({ tmpPath, finalPath, slimPath }) {
  const fresh = slimFromJson(JSON.parse(await readFile(tmpPath, "utf-8")));
  const before = await previousSlim(slimPath);
  const reason = rejectReason(fresh.count, countOf(before));
  if (reason) throw new Error(`refused, ${reason}`);
  const { slim, kept } = keepDropped(fresh.slim, before);
  await rename(tmpPath, finalPath);
  // The slim sibling spares the next start the raw parse. Without it the raw file is read.
  let slimError = null;
  try {
    await atomicWrite(slimPath, slim);
  } catch (err) {
    slimError = err.message;
  }
  return { count: fresh.count + kept, kept, slimError };
}
