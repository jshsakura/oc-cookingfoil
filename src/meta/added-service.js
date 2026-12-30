/**
 * The "new game" alert: what appears in the library after the first look is told once, every file
 * of the gathering window in one message, a game's base, update and DLC together.
 *
 * A file is known by its title ID and version, else by its file name without the extension, so a
 * move, a rename into the game's folder or an NSZ conversion is not a new file. Known files are
 * kept in <data>/added-known.json and never forgotten: a rescan, a restart or a disk that comes
 * back tells nothing again, and files added while the server was down are told at the next start.
 */
import path from "path";
import debug from "../debug.js";
import * as env from "../helpers/envs.js";
import * as libraryCache from "./library-cache.js";
import * as contentMeta from "./content-meta.js";
import * as titledbStore from "./titledb-store.js";
import { addedLog, safely } from "./added-log.js";
import { titleDetail } from "./title-detail.js";
import { normalizeSupportedLanguages } from "./supported-languages.js";
import { alert, alertLang, gather } from "../helpers/alerts.js";
import { jsonFile } from "../helpers/json-file.js";
import { sizeText } from "../helpers/transfer-log.js";

const DLC_LINES_MAX = 3;
// Telegram refuses a message over 4096 characters; the title and the admin link go around this.
const TEXT_MAX = 3500;
const KIND_ORDER = ["base", "update", "dlc"];

const keyOf = (f) => (f.titleId
  ? `${f.titleId}:${f.version ?? 0}`
  : `file:${path.parse(f.rel).name.toLowerCase()}`);

const dateText = (d) => String(d).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");

/** What the message says about one game: its arrived files and what titledb or the game file knows. */
async function gameFacts(files, catalog, lang) {
  const [first] = files;
  const base = first.baseTitleId;
  if (!base) return { name: path.basename(first.rel), files };
  const detail = await titleDetail(base, { lang, asked: lang });
  const baseFile = catalog.find((f) => f.titleId === base);
  const known = titledbStore.get(base);
  // An update's listed name is its game's; an add-on's is its own, so it cannot stand for the game.
  const listed = baseFile ?? files.find((f) => f.kind !== "dlc");
  return {
    name: detail?.name || listed?.name || path.basename(first.rel),
    titleId: base,
    files,
    releaseDate: detail?.releaseDate,
    publisher: detail?.publisher,
    genres: detail?.categoryLabels?.join(", "),
    players: detail?.numberOfPlayers,
    speaks: normalizeSupportedLanguages(known?.languages)?.includes(lang),
    cover: /^https?:\/\//.test(known?.iconUrl ?? "") ? known.iconUrl : null,
  };
}

function fileLines(t, files) {
  const of = (kind) => files.filter((f) => (f.kind ?? "base") === kind).sort((a, b) => (a.version ?? 0) - (b.version ?? 0));
  const line = (what, f) => `- ${what}: ${sizeText(f.size)}`;
  const dlc = of("dlc");
  const dlcLines = dlc.length > DLC_LINES_MAX
    ? [`- ${t("added.dlcMany", { n: dlc.length })}: ${sizeText(dlc.reduce((sum, f) => sum + f.size, 0))}`]
    : dlc.map((f) => line(t("added.dlc", { name: f.name }), f));
  return [
    ...of("base").map((f) => line(t("added.base"), f)),
    ...of("update").map((f) => line(t("added.update", { v: contentMeta.get(f.titleId, f.version)?.displayVersion ?? `v${f.version}` }), f)),
    ...dlcLines,
  ];
}

function gameBlock(t, game) {
  const about = [
    game.releaseDate && t("added.released", { date: dateText(game.releaseDate) }),
    game.publisher,
    game.genres,
    game.players > 1 && t("added.players", { n: game.players }),
    game.speaks && t("added.speaks"),
  ].filter(Boolean).join(" · ");
  return [game.name, ...fileLines(t, game.files), game.titleId && t("added.titleId", { id: game.titleId }), about]
    .filter(Boolean).join("\n");
}

function messageText(t, games, fileCount) {
  const blocks = [];
  let length = 0;
  for (const game of games) {
    const block = gameBlock(t, game);
    if (blocks.length && length + block.length > TEXT_MAX) break;
    blocks.push(block);
    length += block.length;
  }
  if (games.length > blocks.length) blocks.push(t("andMore", { n: games.length - blocks.length }));
  return [t("added.head", { games: games.length, files: fileCount }), ...blocks].join("\n\n");
}

/**
 * `catalog()` lists the library's files (library-cache files()), `stateFile` keeps what is known,
 * `onFresh(files)` hears of new files before their window ends, `onAdded(groups)` of the files told,
 * by game, whether or not an alert goes out.
 */
export function createAddedWatch({ catalog, stateFile, onFresh = () => {}, onAdded = () => {} }) {
  const store = jsonFile(stateFile, { indent: 0 });
  let known = null;

  const save = () => {
    try {
      store.write({ known: [...known] });
    } catch (err) {
      debug.error("added: known files not saved: %s", err.message);
    }
  };

  function load() {
    try {
      const saved = store.read().known;
      return Array.isArray(saved) ? new Set(saved) : null;
    } catch (err) {
      debug.error("added: known files not read: %s", err.message);
      return null;
    }
  }

  async function tell(keys) {
    const due = new Set(keys);
    const all = catalog();
    // One file per key, so a copy and its converted twin are one line. A file gone again is left
    // unknown and told if it comes back.
    const arrived = new Map(all.filter((f) => due.has(keyOf(f)) && !known.has(keyOf(f))).map((f) => [keyOf(f), f]));
    if (!arrived.size) return;
    for (const key of arrived.keys()) known.add(key);
    save();
    const byGame = Map.groupBy(arrived.values(), (f) => f.baseTitleId ?? keyOf(f));
    onAdded([...byGame.values()]);
    const lang = alertLang();
    const games = await Promise.all([...byGame.values()].map((files) => gameFacts(files, all, lang)));
    games.sort((a, b) => a.name.localeCompare(b.name, lang));
    for (const g of games) g.files.sort((a, b) => KIND_ORDER.indexOf(a.kind ?? "base") - KIND_ORDER.indexOf(b.kind ?? "base") || a.name.localeCompare(b.name));
    alert("added", (t) => messageText(t, games, arrived.size), {
      subject: [...arrived.keys()].sort().join("|"),
      photo: games.length === 1 ? games[0].cover : null,
    });
  }

  /** After a library rebuild: the first look is taken as it is, later ones gather what is new. */
  function onLibraryUpdate() {
    const files = catalog();
    // Nothing listed is no first look: a games disk not mounted yet must not make everything new.
    if (!files.length) return;
    known ??= load();
    if (!known) {
      known = new Set(files.map(keyOf));
      save();
      return;
    }
    const fresh = files.filter((f) => !known.has(keyOf(f)));
    if (!fresh.length) return;
    onFresh(fresh);
    gather("added", fresh.map(keyOf), (keys) => tell(keys).catch((err) => debug.error("added: not told: %s", err.message)));
  }

  return { onLibraryUpdate };
}

/** Has the new files' insides read now, so an update is told by its display version ("1.2.0"). */
function readInsides(files) {
  if (env.extractIcons === "off") return;
  for (const f of files) {
    if (f.kind !== "update") continue;
    contentMeta.enqueue({ absPath: path.join(env.romsDirPath, f.rel), titleId: f.titleId, version: f.version, contentType: f.kind });
  }
}

let started = false;
/** Looks at the library after each rebuild. */
export function start() {
  if (started) return;
  started = true;
  const watch = createAddedWatch({
    catalog: () => libraryCache.files(),
    stateFile: path.join(env.dataDir, "added-known.json"),
    onFresh: readInsides,
    onAdded: (groups) => safely("not kept", () => addedLog().add(groups)),
  });
  const look = () => {
    safely("not started", () => addedLog().seed());
    watch.onLibraryUpdate();
  };
  libraryCache.onUpdate(look);
  // The first rebuild may have happened before this subscribed.
  look();
}
