/**
 * Every capability, checked together: no two share an id, no two claim one route.
 *
 * To add one: write it with defineCapability() in src/capabilities/<area>.js, import the module here
 * and spread it into ENTRIES. Then take its route out of LEGACY_UNREGISTERED in opt-out.js.
 *
 * Each area module exports one array named `<area>Capabilities` (gamesCapabilities from games.js,
 * retroCapabilities from retro.js, libraryCapabilities from library.js), so ENTRIES reads the same
 * however many areas join.
 */
import { routesOf, ACCESS } from "./define.js";
import { gamesCapabilities } from "./games.js";
import { libraryCapabilities } from "./library.js";
import { libraryFilesCapabilities } from "./library-files.js";
import { filesCapabilities } from "./files.js";
import { retroCapabilities } from "./retro.js";
import { retroConfigCapabilities } from "./retro-config.js";
import { retroGamesCapabilities } from "./retro-games.js";
import { retroArtCapabilities } from "./retro-art.js";
import { gameArtCapabilities } from "./game-art.js";
import { patchesCapabilities } from "./patches.js";
import { serverCapabilities } from "./server.js";
import { trashCapabilities } from "./trash.js";
import { devicesCapabilities } from "./devices.js";
import { wishlistCapabilities } from "./wishlist.js";
import { chatGamesCapabilities } from "./chat-games.js";
import { accountsCapabilities } from "./accounts.js";
import { serverAdminCapabilities } from "./server-admin.js";
import { alertsCapabilities } from "./alerts.js";
import { integrationsCapabilities } from "./integrations.js";
import { pluginsCapabilities } from "./plugins.js";
import { firmwareCapabilities } from "./firmware.js";
import { vitaLibraryCapabilities } from "./vita-library.js";
import { vitaPluginsCapabilities } from "./vita-plugins.js";
import { watchCapabilities } from "./watch.js";
import { nszCapabilities } from "./nsz.js";
import { libraryCheckCapabilities } from "./library-check.js";
import { packUploadCapabilities } from "./pack-uploads.js";
import { retroCoresAdminCapabilities } from "./retro-cores-admin.js";
import { curationCapabilities } from "./curation.js";
import { retroUpkeepCapabilities } from "./retro-upkeep.js";
import { contentCapabilities } from "./content.js";
import { patchInfoCapabilities } from "./patch-info.js";
import { itemCapabilities } from "./items.js";
import { homebrewCapabilities } from "./homebrew.js";

// Area modules, each exporting an array of defineCapability() results.
const ENTRIES = [...packUploadCapabilities, ...retroCoresAdminCapabilities, ...curationCapabilities, ...retroUpkeepCapabilities, ...contentCapabilities, ...patchInfoCapabilities, ...itemCapabilities, ...homebrewCapabilities, ...pluginsCapabilities, ...serverCapabilities, ...gamesCapabilities, ...gameArtCapabilities, ...patchesCapabilities, ...libraryCapabilities, ...libraryFilesCapabilities, ...filesCapabilities, ...retroCapabilities, ...retroConfigCapabilities, ...retroGamesCapabilities, ...retroArtCapabilities, ...trashCapabilities, ...devicesCapabilities, ...wishlistCapabilities, ...chatGamesCapabilities, ...accountsCapabilities, ...serverAdminCapabilities, ...alertsCapabilities, ...integrationsCapabilities, ...firmwareCapabilities, ...vitaLibraryCapabilities, ...vitaPluginsCapabilities, ...watchCapabilities, ...nszCapabilities, ...libraryCheckCapabilities];

/** A registry over checked capabilities. Throws listing every duplicate. */
export function buildRegistry(entries) {
  const byId = new Map();
  const byRoute = new Map();
  const problems = [];
  for (const cap of entries) {
    if (byId.has(cap.id)) problems.push(`duplicate id ${cap.id}`);
    else byId.set(cap.id, cap);
    for (const key of routesOf(cap)) {
      if (byRoute.has(key)) problems.push(`${key} is claimed by ${byRoute.get(key).id} and ${cap.id}`);
      else byRoute.set(key, cap);
    }
  }
  if (problems.length) throw new Error(`capability registry: ${problems.join("; ")}`);
  const all = Object.freeze([...entries]);
  return Object.freeze({
    all,
    byId: (id) => byId.get(id),
    byRoute: (key) => byRoute.get(key),
    /** What a token of this level may see and call, in registry order. */
    toolsFor: (level) => all.filter((c) => c.token && ACCESS.indexOf(c.access) <= ACCESS.indexOf(level)),
  });
}

export const registry = buildRegistry(ENTRIES);
