/**
 * Songs for ESP32 consoles. Whatever an admin hands over (MP3, FLAC, WAV, M4A, ...) becomes one small Opus file:
 * one channel at 32 kbit/s, about a megabyte for four minutes, with the title, the artist and a 300 pixel cover as
 * its own tags, which is what the player reads. A file that is Opus already keeps its sound untouched.
 *
 * `work` is the caller's folder for this one job; what is left in it goes with it.
 * ffmpeg does the work; COOK_FFMPEG_BIN and COOK_FFPROBE_BIN name it when it is not on the PATH.
 */
import { execFile } from "child_process";
import fsp from "fs/promises";
import path from "path";
import debug from "../debug.js";
import { SONG_COVER, shrink } from "./art-ingest.js";

export const SONG_EXT_RE = /\.(mp3|flac|wav|m4a|aac|ogg|oga|opus|wma|aiff?|webm)$/i;
const RATE = "32k";
const TIMEOUT_MS = 10 * 60_000;
const MAX_SECONDS = 3 * 3600;
// Only plain audio files: a playlist renamed to .mp3 could name other files of the server.
const FORMATS = "mp3,flac,wav,w64,mov,mp4,m4a,3gp,3g2,mj2,aac,ogg,asf,aiff,matroska,webm";
const SAFE = ["-protocol_whitelist", "file", "-format_whitelist", FORMATS];

/** `code` is "missing" (no ffmpeg on this server) or "unreadable" (not a song it can read). */
export class SongError extends Error {
  constructor(code, detail = code) {
    super(detail);
    this.code = code;
  }
}

const run = (bin, args) => new Promise((resolve, reject) => {
  execFile(bin, args, { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (!err) return resolve(stdout);
    reject(err.code === "ENOENT" ? new SongError("missing") : new SongError("unreadable", String(stderr || err.message).trim().split("\n").at(-1)));
  });
});
const ffmpeg = (args) => run(process.env.COOK_FFMPEG_BIN || "ffmpeg", ["-nostdin", "-v", "error", "-y", ...args]);

const clean = (v, max) => String(v ?? "").replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, max).trim() || null;

/** What a song is called by its file name: "Artist - Title.mp3", a track number in front left out. Pure. */
export function nameFromFile(fileName) {
  const stem = path.posix.basename(String(fileName)).replace(/\.[^.]+$/, "").replace(/_/g, " ").replace(/^\d{1,3}[.)\s-]+(?=\S)/, "");
  const [artist, ...rest] = stem.split(" - ");
  return rest.length ? { title: clean(rest.join(" - "), 80), artist: clean(artist, 80) } : { title: clean(stem, 80), artist: null };
}

/** { codec, seconds, title, artist, cover } of a file: `cover` says it carries a picture. Throws SongError. */
export async function readSong(file) {
  const out = JSON.parse(await run(process.env.COOK_FFPROBE_BIN || "ffprobe", ["-v", "error", ...SAFE, "-show_format", "-show_streams", "-of", "json", file]));
  const sound = out.streams?.find((s) => s.codec_type === "audio");
  if (!sound) throw new SongError("unreadable", "no sound in it");
  const seconds = Number(out.format?.duration ?? sound.duration) || null;
  if (seconds > MAX_SECONDS) throw new SongError("unreadable", "longer than three hours");
  // MP3 and M4A keep tags on the file, Ogg on the stream.
  const tags = Object.fromEntries(Object.entries({ ...sound.tags, ...out.format?.tags }).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    codec: sound.codec_name, seconds, title: clean(tags.title, 80), artist: clean(tags.artist ?? tags.album_artist, 80),
    cover: out.streams.some((s) => s.codec_type === "video" && s.disposition?.attached_pic === 1),
  };
}

/** A picture as the player's cover. */
export const coverJpeg = (input) => shrink(input, SONG_COVER);

/** The picture a file carries as a cover, or null: a broken one is no reason to refuse the song. */
export async function coverOf(file, work) {
  const png = path.join(work, "cover.png");
  try {
    await ffmpeg([...SAFE, "-i", file, "-map", "0:v:0", "-frames:v", "1", "-f", "image2", "-update", "1", png]);
    return await coverJpeg(await fsp.readFile(png));
  } catch (err) {
    if (err.code === "missing") throw err;
    debug.error("song: the cover could not be read: %s", err.message);
    return null;
  }
}

/** [width, height] a JPEG says it has, or [0, 0] when it does not. Pure. */
function sizeOfJpeg(b) {
  for (let at = 2; at + 9 < b.length && b[at] === 0xff; at += 2 + b.readUInt16BE(at + 2)) {
    if (b[at + 1] >= 0xc0 && b[at + 1] <= 0xc2) return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)];
  }
  return [0, 0];
}

/** The picture block FLAC and Ogg share, base64, as a METADATA_BLOCK_PICTURE comment holds it. Pure. */
export function pictureBlock(jpeg) {
  const mime = Buffer.from("image/jpeg");
  const u32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32BE(v, i * 4)); return b; };
  return Buffer.concat([u32(3, mime.length), mime, u32(0, ...sizeOfJpeg(jpeg), 24, 0, jpeg.length), jpeg]).toString("base64");
}

const escaped = (v) => v.replace(/[=;#\\\n]/g, "\\$&");

/** Writes `from` to `to` as the player's Opus with these tags only. `copy` keeps the sound as it is. One at a time: it takes a whole core. */
let last = Promise.resolve();
export function writeSong(from, to, { title, artist, cover = null, copy = false }, work) {
  const job = last.then(async () => {
    const tags = path.join(work, "tags.txt");
    const said = { title, artist, METADATA_BLOCK_PICTURE: cover ? pictureBlock(cover) : null };
    await fsp.writeFile(tags, `;FFMETADATA1\n${Object.entries(said).filter(([, v]) => v).map(([k, v]) => `${k}=${escaped(v)}`).join("\n")}\n`);
    await ffmpeg([
      ...SAFE, "-i", from, "-f", "ffmetadata", "-i", tags, "-map", "0:a:0", "-map_metadata", "1", "-map_metadata:s:a:0", "-1", "-map_chapters", "-1",
      ...(copy ? ["-c:a", "copy"] : ["-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", RATE, "-vbr", "on", "-application", "audio"]),
      "-f", "opus", to,
    ]);
  });
  last = job.catch(() => {});
  return job;
}
