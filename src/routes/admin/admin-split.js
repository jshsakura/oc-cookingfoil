import { LIBRARY_HTML, LIBRARY_PAGE_SCRIPT } from "./library-page.js";
import { LIBRARY_FILES_CSS, LIBRARY_FILES_SCRIPT } from "./library-files-panel.js";
import { ORGANIZE_CSS, ORGANIZE_HTML, ORGANIZE_SCRIPT } from "./library-organize-panel.js";
import { PATCHES_SCRIPT } from "./patches-panel.js";
import { HOMEBREW_HTML, HOMEBREW_DIALOG_HTML, HOMEBREW_SCRIPT } from "./homebrew-page.js";
import { LIST_HELPERS_CSS, LIST_HELPERS_SCRIPT } from "./list-helpers.js";
import { CONTENT_EDITOR_SCRIPT } from "./content-editor.js";
import { CONTENT_DIALOG_HTML, PATCHES_CSS } from "./patches-panel.js";
import { OVERVIEW_CSS, OVERVIEW_HTML, OVERVIEW_SCRIPT } from "./overview-page.js";
import { UPLOAD_HTML, UPLOAD_SCRIPT } from "./upload-page.js";
import { GAME_PICKER_CSS, GAME_PICKER_SCRIPT } from "./game-picker.js";
import { GOOGLE_SETTINGS_HTML, ADMIN_PASSKEY_CSS, ADMIN_SECURITY_HTML, ADMIN_SECURITY_SCRIPT } from "./security-pages.js";
import { GOOGLE_SETTINGS_SCRIPT } from "./google-settings-script.js";
import { FEATURED_HTML, FEATURED_SCRIPT } from "./featured-page.js";
import { CHAT_CSS, CHAT_HTML, CHAT_SCRIPT } from "./chat-page.js";
import { CHAT_WIDGET_CSS, CHAT_WIDGET_HTML, CHAT_WIDGET_SCRIPT } from "./chat-widget.js";
/**
 * The split pages of the admin redesign (Stage B, first bundle): trash, inbox,
 * NSZ conversion and the three records pages. Each page carries only its own
 * markup, styles and script around the shared shell (sidebar, header, ask
 * dialog, activity menu, the path bridge), loads its own data, and its polls
 * run through admInterval so a hidden tab or a left page stops asking.
 *
 * The still-whole dashboard keeps serving the pages not split yet; it inlines
 * the same panel modules, so each behaviour has one owner.
 */
import { ADMIN_CSS, ADMIN_HEAD } from "./styles.js";
import { BRAND_MOTION_CSS } from "../../views/brand-motion.js";
import { ICON_CSS, icon } from "../../views/icons.js";
import { GRID_CSS, GRID_HEAD, GRID_SCRIPT } from "./grid.js";
import { ADMIN_TITLE_HTML, ASK_DIALOG_HTML, PAGE_CSS, adminChrome } from "./dashboard-page.js";
import { POLISH_CSS, POLISH_SCRIPT } from "./polish.js";
import { ACTIVITY_CSS, ACTIVITY_SCRIPT } from "./activity-panel.js";
import { BOX_CSS, BOX_SCRIPT } from "./boxes.js";
import { top, TOP_I18N_SCRIPT, TOP_LANG_CSS } from "./top-i18n.js";
import { NAV_CSS, NAV_SCRIPT } from "./nav-structure.js";
import { ADM_SHELL_CSS, admRouterScript, rowTabsHtml } from "./admin-pages.js";
import { COMMON_SCRIPT } from "./common-script.js";
import { CHROME_SCRIPT } from "./chrome-script.js";
import { INBOX_CSS, INBOX_HTML, INBOX_SCRIPT } from "./inbox-panel.js";
import { NSZ_CSS, NSZ_HTML, NSZ_SCRIPT } from "./nsz-panel.js";
import { TRASH_CSS, TRASH_HTML, TRASH_SCRIPT } from "./trash-panel.js";
import { FILES_CSS, FOLDER_HTML, FOLDER_MARK, FILES_SCRIPT } from "./files-panel.js";
import { PATCHES_HTML, SAVES_HTML } from "./patches-panel.js";
import { PLUGINS_CSS, PLUGINS_HTML, PLUGINS_SCRIPT } from "./plugins-panel.js";
import { TRANSFERS_CSS, TRANSFERS_HTML, TRANSFERS_SCRIPT } from "./transfers-panel.js";
import { LOGS_CLIENT_HTML, LOGS_CSS, LOGS_SCRIPT, LOGS_SECURITY_HTML } from "./logs-pages.js";
import { PEOPLE_SCRIPT } from "./people-script.js";
import { CRED_DIALOG_HTML, devicesHtml, IP_DIALOG_HTML, USERS_HTML } from "./people-pages.js";
import { ALERTS_CSS, ALERTS_SCRIPT, ALERTS_HTML } from "./alerts-panel.js";
import { SERVER_SETTINGS_CSS, SERVER_SETTINGS_HTML, SERVER_SETTINGS_SCRIPT } from "./server-settings-panel.js";
import { INTEGRATIONS_CSS, INTEGRATIONS_HTML, INTEGRATIONS_SCRIPT } from "./integrations-panel.js";
import { TOKENS_HTML, TOKENS_SCRIPT } from "./tokens-panel.js";
import { RETRO_ART_CSS, RETRO_ART_HTML, RETRO_ART_SCRIPT } from "./retro-art-panel.js";
import { METADATA_CSS, METADATA_REVIEW_HTML, METADATA_REVIEW_SCRIPT, METADATA_ART_HTML, METADATA_ART_SCRIPT, METADATA_TITLES_HTML, METADATA_TITLES_SCRIPT } from "./metadata-panel.js";
import { PIC_SLOT_CSS } from "./picture-slot.js";
import { RQ_CSS, RQ_PAGE_HTML, RQ_PAGE_SCRIPT, RQ_SCRIPT } from "./retro-requirements-panel.js";
import { CLIENT_RELEASE_HTML, CLIENT_RELEASE_SCRIPT } from "./client-release-panel.js";
import { ESP32_CSS, ESP32_HTML, ESP32_SCRIPT } from "./esp32-page.js";
import { PLATFORM_CSS, PLATFORM_HTML, PLATFORM_SCRIPT } from "./platform-pages.js";
import { NONCE } from "../../security/csp.js";

/** One split page: its own styles, body and scripts around the shared shell. */
function splitPage(page, { css = "", body = "", script = "", init = "" }, view = "") {
  const current = { path: page.path, view };
  // The panel sections ship with `hidden` for the whole-page tab switching;
  // on a page of their own the one section is the page, so it opens.
  const markup = typeof body === 'function' ? body() : body;
  const open = markup.replace(FOLDER_MARK, FOLDER_HTML).replace(/(<section id="tab-[a-z-]+") hidden>/, "$1>");
  return /* html */ `<!doctype html><html lang="ko" class="adm"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${ADMIN_TITLE_HTML}${ADMIN_HEAD}${GRID_HEAD}<style>${ADMIN_CSS}${BRAND_MOTION_CSS}${PAGE_CSS}${POLISH_CSS}${ACTIVITY_CSS}${ICON_CSS}${BOX_CSS}${GRID_CSS}${css}${page.path === "/admin/chat" ? "" : CHAT_WIDGET_CSS}${TOP_LANG_CSS}${NAV_CSS}${ADM_SHELL_CSS}</style></head>
<body class="adm-shell">
${adminChrome(current)}
<div class="wrap">
<main>
${rowTabsHtml(page)}${open}
</main>
</div>
${ASK_DIALOG_HTML}
${page.path === "/admin/chat" ? "" : CHAT_WIDGET_HTML}
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script${NONCE}>${admRouterScript(page)}${TOP_I18N_SCRIPT}${GRID_SCRIPT}${COMMON_SCRIPT}${CHROME_SCRIPT}${script}${page.path === "/admin/chat" ? "" : CHAT_WIDGET_SCRIPT}${ACTIVITY_SCRIPT}${POLISH_SCRIPT}${BOX_SCRIPT}${NAV_SCRIPT}${init}</script></body></html>`;
}

const bundle = (extra) => extra;

/** One part of the holding area: its heading, then the panel's section opened (each ships hidden for tab switching). */
const incomingPart = (key, ic, label, html) => `<div class="inc-part" id="inc-${key}"><h2 class="inc-h">${icon(ic)}${top(label)}</h2>${html.replace(/(<section id="tab-[a-z-]+") hidden>/, "$1>")}</div>`;
const INCOMING_CSS = ".inc{display:grid;gap:36px}.inc-part{min-width:0;scroll-margin-top:72px}.inc-h{display:flex;align-items:center;gap:8px;margin:0 0 4px;font-size:var(--fs-lg)}.inc-h .ico{width:20px;height:20px;color:var(--muted)}"
  // The explorer here sits under two other parts, so it takes a window's height of its own instead of the rest of
  // the window; on a phone its count bar stays at its foot, and only a pick's actions take the screen's bottom edge.
  + "@media (min-width:900px){.inc #fb{height:calc(100dvh - 150px)}}"
  + "@media (max-width:760px){.inc #fb .fb-foot:not([data-sel]){position:static;padding:8px 0;background:none}.inc #fb:not(:has(#fb-foot[data-sel])){padding-bottom:0}}";

/** The pages whose "파일" tab is the file browser of their own folder: each bundle adds its CSS and script. */
const withFolder = (extra) => ({ ...extra, css: (extra.css ?? "") + FILES_CSS, script: FILES_SCRIPT + (extra.script ?? "") });

/** A list page of its own (patches, saves): the folder first, then the list. */
const listPage = (tab, root, listHtml) => withFolder({
  css: LIST_HELPERS_CSS+PATCHES_CSS+GAME_PICKER_CSS,
  body: `<section id="tab-${tab}"><nav class="subtabs hide-bar" id="${tab}-subtabs" role="tablist" data-top-label="m.${tab}">
    <button type="button" role="tab" data-sub="folder" aria-selected="true">${icon("folder")}${top("m.files")}</button>
    <button type="button" role="tab" data-sub="list" aria-selected="false">${icon(tab === "patches" ? "puzzle" : "save")}${top("m.list")}</button></nav>
  <div data-sub-panel="folder">${FOLDER_MARK}</div><div data-sub-panel="list" hidden>${listHtml}</div></section>${CONTENT_DIALOG_HTML}`,
  script: GAME_PICKER_SCRIPT+LIST_HELPERS_SCRIPT+PATCHES_SCRIPT,
  init: `fbTabs('${tab}','${root}');loadPatches();`,
});

/** The first bundle's pages, by the path the router already knows. */
export const SPLIT_PAGES = {
  "/admin/not-found": bundle({ body: `<section id="tab-not-found"><div class="hd"><h2>${top("nf.title")}</h2></div><p class="muted">${top("nf.body")}</p><p><a class="btn primary" href="/admin">${top("nf.home")}</a></p></section>`, script: "", init: "" }),
  "/admin/games": withFolder({
    css: LIST_HELPERS_CSS+PATCHES_CSS+GAME_PICKER_CSS+LIBRARY_FILES_CSS,
    body: LIBRARY_HTML+CONTENT_DIALOG_HTML,
    script: GAME_PICKER_SCRIPT+LIST_HELPERS_SCRIPT+LIBRARY_PAGE_SCRIPT+PATCHES_SCRIPT+LIBRARY_FILES_SCRIPT,
    init: "libShowSub(location.hash.split('/')[1]||'folder',true);loadLibrary();libOpenGame();",
  }),
  "/admin/homebrew": withFolder({
    css: LIST_HELPERS_CSS+PATCHES_CSS+GAME_PICKER_CSS,
    body: HOMEBREW_HTML+HOMEBREW_DIALOG_HTML+CONTENT_DIALOG_HTML,
    script: GAME_PICKER_SCRIPT+LIST_HELPERS_SCRIPT+HOMEBREW_SCRIPT+CONTENT_EDITOR_SCRIPT,
    init: "fbTabs('homebrew','homebrew');loadHomebrew();",
  }),
  "/admin/patches": listPage("patches", "patches", PATCHES_HTML),
  "/admin/saves": listPage("saves", "saves", SAVES_HTML),
  // The overview's added patches open the patches page's edit dialog.
  "/admin": bundle({
    css: OVERVIEW_CSS+PATCHES_CSS+GAME_PICKER_CSS, body: OVERVIEW_HTML+CONTENT_DIALOG_HTML,
    script: GAME_PICKER_SCRIPT+LIST_HELPERS_SCRIPT+OVERVIEW_SCRIPT+CONTENT_EDITOR_SCRIPT,
    init: "admInterval(loadOverview,15000);",
  }),
  "/admin/settings/login": bundle({ body: '<section id="tab-settings">'+GOOGLE_SETTINGS_HTML+'</section>', script: GOOGLE_SETTINGS_SCRIPT, init: "loadGoogleSettings();" }),
  "/admin/settings/admin": bundle({ css: ADMIN_PASSKEY_CSS, body: '<section id="tab-settings">'+ADMIN_SECURITY_HTML+'</section>', script: ADMIN_SECURITY_SCRIPT, init: "loadTfa();loadPasskeys();" }),
  "/admin/chat": bundle({ css: CHAT_CSS, body: CHAT_HTML, script: CHAT_SCRIPT, init: "loadChat();" }),
  "/admin/featured": bundle({ body: FEATURED_HTML, script: FEATURED_SCRIPT, init: "loadFeatured();" }),
  "/admin/settings/plugins": bundle({ css: PLUGINS_CSS, body: PLUGINS_HTML, script: PLUGINS_SCRIPT, init: "loadPlugins();" }),
  // The PS Vita row of the library (platform-pages.js).
  // As the Switch's games page: the vita folder's files first, then the games as cards.
  "/admin/vita/games": withFolder({
    css: PLATFORM_CSS,
    body: `<section id="tab-vita-games"><nav class="subtabs hide-bar" id="vita-games-subtabs" role="tablist" data-top-label="mn.vita">
    <button type="button" role="tab" data-sub="folder" aria-selected="true">${icon("folder")}${top("m.files")}</button>
    <button type="button" role="tab" data-sub="list" aria-selected="false">${icon("grid")}${top("m.list")}</button></nav>
  <div data-sub-panel="folder">${FOLDER_MARK}</div><div data-sub-panel="list" hidden>${PLATFORM_HTML.vitaGamesList}</div></section>`,
    script: PLATFORM_SCRIPT,
    init: "fbTabs('vita-games','vita');loadVitaGames();",
  }),
  "/admin/vita/homebrew": bundle({ css: PLATFORM_CSS, body: PLATFORM_HTML.vitaHomebrew, script: PLATFORM_SCRIPT, init: "loadVitaHomebrew();" }),
  "/admin/vita/plugins": bundle({ css: PLATFORM_CSS, body: PLATFORM_HTML.vitaPlugins, script: PLATFORM_SCRIPT, init: "loadVitaPlugins();" }),
  "/admin/vita/saves": bundle({ css: PLATFORM_CSS, body: PLATFORM_HTML.vitaSaves, script: PLATFORM_SCRIPT, init: "loadVitaSaves();" }),
  "/admin/vita/retroarch": bundle({ css: PLATFORM_CSS, body: PLATFORM_HTML.vitaRetroArch, script: PLATFORM_SCRIPT, init: "loadVitaRetroArch();" }),
  // The ESP32 row (esp32-page.js): one list, by what is in it.
  "/admin/esp32/homebrew": bundle({ css: ESP32_CSS, body: ESP32_HTML.homebrew, script: ESP32_SCRIPT, init: "loadEsp32('homebrew');" }),
  "/admin/esp32/music": bundle({ css: ESP32_CSS, body: ESP32_HTML.music, script: ESP32_SCRIPT, init: "loadEsp32('music');" }),
  "/admin/esp32/firmware": bundle({ css: ESP32_CSS, body: ESP32_HTML.firmware, script: ESP32_SCRIPT, init: "loadEsp32('firmware');" }),
  // Switch › RetroArch: the retro page's cores and RetroArch settings, without its other views.
  "/admin/switch/retroarch": withFolder({ css: RETRO_ART_CSS, body: RETRO_ART_HTML, script: RETRO_ART_SCRIPT, init: "setTimeout(retroArchOpen,0);" }),
  "/admin/trash": bundle({ css: TRASH_CSS, body: TRASH_HTML, script: TRASH_SCRIPT, init: "loadTrash();" }),
  // The holding area: what is being uploaded, what people left in the temp share, and the temp folder the sorter
  // empties, one under the other. An old address or "#upload", "#inbox", "#organize" lands on its part.
  "/admin/incoming": withFolder({
    css: GAME_PICKER_CSS + INBOX_CSS + ORGANIZE_CSS + INCOMING_CSS,
    body: () => `<div class="inc">${incomingPart("upload", "upload", "m.upload", UPLOAD_HTML)}${incomingPart("inbox", "send", "m.inbox", INBOX_HTML)}
  ${incomingPart("organize", "folder", "m.organize", `<section id="tab-organize"><nav class="subtabs hide-bar inc-sub" id="organize-subtabs" role="tablist" data-top-label="m.organize">
    <button type="button" role="tab" data-sub="folder" aria-selected="true">${icon("folder")}${top("m.files")}</button>
    <button type="button" role="tab" data-sub="sort" aria-selected="false">${icon("sparkles")}${top("fb.tidy")}</button></nav>
  <div data-sub-panel="folder">${FOLDER_MARK}</div><div data-sub-panel="sort" hidden>${ORGANIZE_HTML}</div></section>`)}</div>`,
    script: GAME_PICKER_SCRIPT + UPLOAD_SCRIPT + INBOX_SCRIPT + ORGANIZE_SCRIPT,
    init: "fbTabs('organize','incoming');{const st=SUBTABS.organize,show=st.show;st.show=(sub)=>{show(sub);if(sub==='sort')loLoad();};}loadUpload();loadInbox();loLoad();"
      + "{const part=document.getElementById('inc-'+location.hash.slice(1).split('/')[0]);if(part&&part!==document.getElementById('inc-upload'))part.scrollIntoView({block:'start'});}",
  }),
  "/admin/convert": bundle({ css: NSZ_CSS, body: NSZ_HTML, script: NSZ_SCRIPT, init: "loadNsz();" }),
  "/admin/logs/downloads": bundle({ css: TRANSFERS_CSS + LOGS_CSS, body: TRANSFERS_HTML, script: TRANSFERS_SCRIPT, init: "setTimeout(xfOpen);" }),
  "/admin/logs/clients": bundle({
    css: LOGS_CSS, body: LOGS_CLIENT_HTML, script: LOGS_SCRIPT,
    init: "admInterval(loadClientLogs,30000);",
  }),
  "/admin/logs/security": bundle({
    css: LOGS_CSS, body: LOGS_SECURITY_HTML, script: LOGS_SCRIPT,
    init: "admInterval(loadSecurity,15000);",
  }),
  // Third bundle: the pages whose panels were already modules of their own.
  // One alerts panel, two pages: the settings here, what was sent under the records.
  "/admin/settings/notifications": bundle({
    css: ALERTS_CSS + "#alerts-subtabs{display:none}", body: ALERTS_HTML, script: ALERTS_SCRIPT,
    init: "subtabs('alerts');SUBTABS.alerts.show('setup');loadAlerts();",
  }),
  "/admin/logs/alerts": bundle({
    css: ALERTS_CSS + "#alerts-subtabs{display:none}", body: ALERTS_HTML.replace(top("m.alerts"), top("m.alertLog")), script: ALERTS_SCRIPT,
    init: "subtabs('alerts');SUBTABS.alerts.show('history');loadAlerts();",
  }),
  "/admin/client": bundle({
    body: `<section id="tab-client">${CLIENT_RELEASE_HTML}</section>`,
    script: CLIENT_RELEASE_SCRIPT,
    init: "loadClientRelease();",
  }),
  // Settings pages: each area is its own page now.
  "/admin/settings/server": bundle({
    css: SERVER_SETTINGS_CSS, body: SERVER_SETTINGS_HTML,
    script: SERVER_SETTINGS_SCRIPT, init: "loadServerSettings();loadServerAbout();",
  }),
  "/admin/settings/integrations": bundle({
    css: INTEGRATIONS_CSS, body: INTEGRATIONS_HTML,
    script: INTEGRATIONS_SCRIPT, init: "loadIntegrations();",
  }),
  "/admin/settings/automation": bundle({
    body: TOKENS_HTML,
    script: TOKENS_SCRIPT, init: "loadTokens();loadMcp();",
  }),
  // The retro games page: all eight sub-views in one section with their own subtabs.
  "/admin/retro": withFolder({
    css: RETRO_ART_CSS, body: RETRO_ART_HTML, script: RETRO_ART_SCRIPT,
    init: "setTimeout(retroOpen,0);",
  }),
  // 메타데이터: one job a page, the kind of item a filter over it. Box art and Korean names of retro games moved here.
  "/admin/metadata/review": bundle({ css: METADATA_CSS, body: METADATA_REVIEW_HTML, script: METADATA_REVIEW_SCRIPT, init: "loadMetadataReview();" }),
  "/admin/metadata/artwork": bundle({
    css: RETRO_ART_CSS + PIC_SLOT_CSS + METADATA_CSS, body: METADATA_ART_HTML, script: METADATA_ART_SCRIPT,
    init: "mtKind(new URLSearchParams(location.search).get('kind'));",
  }),
  "/admin/metadata/titles": bundle({
    css: RETRO_ART_CSS + METADATA_CSS, body: METADATA_TITLES_HTML, script: METADATA_TITLES_SCRIPT,
    init: "mtKind(new URLSearchParams(location.search).get('kind'));",
  }),
  // 시스템 › 필수 파일: the BIOS and cores the retro games need, which the retro page's art view used to carry.
  "/admin/system/requirements": bundle({ css: RQ_CSS, body: RQ_PAGE_HTML, script: RQ_SCRIPT + RQ_PAGE_SCRIPT, init: "loadRequirements();" }),
  // Second bundle: the people pages carry their own credential and IP dialogs.
  "/admin/users": bundle({
    body: USERS_HTML + CRED_DIALOG_HTML + IP_DIALOG_HTML, script: PEOPLE_SCRIPT,
    init: "admInterval(loadPeople,15000);",
  }),
  "/admin/devices": bundle({
    body: () => devicesHtml() + IP_DIALOG_HTML, script: PEOPLE_SCRIPT,
    init: "admInterval(loadPeople,15000);",
  }),
};

/** The rendered page, or null when the path is not one of the split ones. */
export function splitPageFor(page, view = "") {
  const extra = SPLIT_PAGES[page.path];
  return extra ? splitPage(page, extra, view) : null;
}
