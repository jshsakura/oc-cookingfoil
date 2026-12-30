/**
 * What the chat may do with each capability, decided by the server and never by the model.
 *
 *   auto     runs at once: a read, or a write named in AUTO_WRITES with its reason
 *   approve  every other write; shows a preview first; an admin approves with a button, anyone else sends a request
 *            the admin answers (Telegram)
 *   blocked  not offered and refused if called (every removal but trash_empty, which the admin approves after its preview)
 *
 * A capability missing from the table is blocked, so a feature added later cannot start running on
 * its own.
 */

const auto = (...ids) => ids.map((id) => [id, "auto"]);
const approve = (...ids) => ids.map((id) => [id, "approve"]);
const blocked = (...ids) => ids.map((id) => [id, "blocked"]);

/** The only writes that run without an approval, each with the reason. Every other write waits for one. */
export const AUTO_WRITES = Object.freeze({
  games_wishlist_set: "changes only the caller's own wishlist and is undone by the opposite call",
  my_send: "queues a library game for a console the caller approved themselves, which asks its player before it downloads; the person can withdraw it on the web page",
});

export const DEFAULT_TIERS = Object.freeze(Object.fromEntries([
  ...auto(
    "help", "games_search", "games_added", "game_get", "game_art_search", "retro_games_search", "retro_game_get", "retro_art_status",
    "retro_art_candidates", "retro_sgdb_search", "retro_sgdb_covers", "retro_ko_names", "retro_cores", "retro_core_files", "retro_config", "vita_library_list", "vita_plugin_list",
    "retro_requirements", "retro_rom_patches", "metadata_review", "library_storage_guide", "library_folder_guide", "library_suggestions", "library_variants", "files_list",
    "jobs_list", "server_status", "server_overview", "trash_list", "trash_journal", "plugin_list", "agent_list", "account_list", "backup_stats", "backup_games",
    "device_list", "integration_list", "alerts_get", "settings_get", "games_wishlist", "game_art", "games_show", "games_recommend",
    "firmware_status",
    "transfers_list", "client_logs_list", "client_log_get", "client_release", "admin_edits_list", "nsz_status", "nsz_log",
    "library_verify", "library_dropbox", "description_get", "inbox_list",
    "homebrew_list", "homebrew_sources", "homebrew_banner_candidates", "item_fields",
    "featured_get", "library_browse", "retro_pack", "uploads_list",
    "patches_list", "patch_get", "patch_updates", "saves_list", "retro_game_details", "retro_variants", "retro_trash_list",
    ...Object.keys(AUTO_WRITES),
  ),
  ...approve(
    "game_art_set", "game_art_crop", "retro_art_sync", "retro_art_match", "retro_cover_set", "retro_ko_name_decide", "retro_ko_index",
    "retro_cores_fetch_missing", "retro_cores_update", "retro_core_fetch", "retro_config_set", "retro_config_undo", "trash_restore", "trash_undo", "trash_empty",
    "settings_set", "integration_set", "account_set", "device_set", "sends_set", "alerts_set", "server_restart", "server_task", "library_rescan",
    "retro_core_enabled", "retro_core_source", "retro_core_repo", "agent_order", "agent_clear", "firmware_refresh", "vita_plugin_follow", "vita_plugin_check",
    "client_release_check", "denials_clear", "nsz_scan", "nsz_run", "nsz_run_files", "nsz_item", "library_verify_run", "library_dropbox_sweep",
    "description_set", "description_reset", "inbox_set",
    "homebrew_follow", "homebrew_follow_recommended", "homebrew_asset", "homebrew_check", "homebrew_description_set", "homebrew_name_set", "homebrew_adopt",
    "homebrew_banner_set", "item_field_set",
    "featured_set", "library_suggestion_keep", "retro_pack_fill", "retro_pack_recovery_dismiss", "uploads_apply", "retro_core_system_set",
    "patch_set", "save_set", "content_move", "retro_game_name_set", "retro_game_details_set", "retro_ratings_refresh", "retro_variant_pick", "retro_trash_restore",
  ),
  ...blocked("library_files_remove", "patches_remove", "game_art_remove", "trash_release", "job_cancel", "vita_plugin_unfollow",
    "nsz_clear_finished", "nsz_purge_kept", "votes_clear", "homebrew_unfollow", "homebrew_art_remove",
    "save_remove", "retro_game_remove", "retro_variant_trash", "retro_core_remove", "homebrew_remove", "homebrew_extra_remove", "uploads_remove"),
]));

/**
 * A signed-in person who is not the admin gets only these; every other capability is not offered
 * to them and is refused if called. Reads about the library and their own wishlist run at once
 * (the wishlist action works on the token owner's list, which is the caller's own), cards, recommendations
 * from their own history and their own consoles (my_send reaches only consoles the caller
 * approved; device_list and sends_set, which reach every console, stay admin only). The writes
 * here are library edits that become a request: an admin approves it before it runs. A kind of
 * "register" is worded for adding something new; none is served to people yet. Not here on
 * purpose: game_art_set (its preview downloads whatever address it is given) and every admin area
 * (accounts, devices, integrations, settings, server, agents, plugins, trash, jobs, alerts, cores).
 */
export const USER_READS = Object.freeze([
  "help", "games_search", "games_added", "game_get", "retro_games_search", "retro_game_get", "games_wishlist", "games_wishlist_set",
  "games_show", "games_recommend", "my_send",
]);
/** Each request with what approving it does (register, change), which picks the words the person is told. */
export const USER_REQUESTS = Object.freeze({
  retro_cover_set: "change",
  retro_art_match: "change",
});

export const USER_TIERS = Object.freeze(Object.fromEntries([...auto(...USER_READS), ...approve(...Object.keys(USER_REQUESTS))]));

/**
 * A paired console asking one question (routes/device-chat.js) gets only these, all reads: the
 * library's games and retro games, recommendations and the guide. Narrower than USER_READS on
 * purpose: no wishlist, no cards (a console draws none), no send, and nothing that becomes a
 * request, since nobody at a console can wait for or settle one. Every entry must also be in
 * USER_READS, so a console never does what its owner could not do on the web page.
 */
export const DEVICE_READS = Object.freeze(["help", "games_search", "games_added", "game_get", "retro_games_search", "retro_game_get", "games_recommend"]);

export const DEVICE_TIERS = Object.freeze(Object.fromEntries(auto(...DEVICE_READS)));

/** What approving request `capId` does, or null for the generic words. */
export const requestKind = (capId) => (Object.hasOwn(USER_REQUESTS, capId) ? USER_REQUESTS[capId] : null);

/**
 * The table a chat runs under: the admin's, or the allowlist of a person who is not the admin.
 * The "device" lane is a console's single question and gets DEVICE_TIERS whoever its owner is.
 */
export const tiersFor = (admin, lane) => (lane === "device" ? DEVICE_TIERS : admin === true ? DEFAULT_TIERS : USER_TIERS);

const TIERS = new Set(["auto", "approve", "blocked"]);

/** The tier of a capability id; anything the table does not list is blocked. */
export function tierOf(id, table = DEFAULT_TIERS) {
  if (typeof id !== "string" || !Object.hasOwn(table, id)) return "blocked";
  return TIERS.has(table[id]) ? table[id] : "blocked";
}

/** What the chat does with a call of this tier: run, preview (the admin approves), request (an admin is asked) or deny. */
export function decide(tier, { admin }) {
  if (tier === "auto") return "run";
  if (tier === "approve") return admin ? "preview" : "request";
  return "deny";
}
