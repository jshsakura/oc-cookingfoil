import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fillTemplate, pageForViews } from "../../src/routes/landing.js";

// The web menu is drawn by the server: which tabs exist is in the HTML, so nothing appears or turns into something else after load.
const raw = fillTemplate(readFileSync(path.join(import.meta.dirname, "../../src/views/landing.html"), "utf8"));
const tab = (page, id) => new RegExp(`id="${id}"( hidden)?>`).exec(page);

test("a server with the Vita, ESP32 and retro draws those tabs, and the page starts with every view it offers", () => {
  const views = ["games", "preview", "esp32", "vita-games", "retro", "retro-home"];
  const page = pageForViews(raw, views);
  assert.equal(tab(page, "vita-tab")[1], undefined);
  assert.equal(tab(page, "esp32-tab")[1], undefined);
  assert.equal(tab(page, "retro-tab")[1], undefined);
  assert.ok(page.includes(`new Set(${JSON.stringify(views)})`));
  assert.ok(!page.includes("__VIEWS__") && !page.includes("__TAB_VITA__") && !page.includes("__TAB_ESP32__") && !page.includes("__TAB_RETRO__"));
});

test("a tab the server does not offer is hidden in the HTML itself", () => {
  const page = pageForViews(raw, ["games", "preview"]);
  assert.equal(tab(page, "vita-tab")[1], " hidden");
  assert.equal(tab(page, "esp32-tab")[1], " hidden");
  assert.equal(tab(page, "retro-tab")[1], " hidden");
});

test("the menu has no placeholder pills: a grey block is only for a number or a list being waited for", () => {
  assert.ok(!/menu-skel|tabs-skel/.test(raw));
});
