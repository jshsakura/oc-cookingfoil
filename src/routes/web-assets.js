import express from "express";
import { fileURLToPath } from "node:url";

// /assets sits behind the library's sign-in, so a shared cache must not keep it.
export const ASSET_CACHE_CONTROL = "private, max-age=3600";
// A script belongs to the page that loads it: an older one kept for the hour would run under a newer page.
export const SCRIPT_CACHE_CONTROL = "no-store";

export default express.static(fileURLToPath(new URL("../views/assets/", import.meta.url)), {
  index: false,
  cacheControl: false,
  fallthrough: false,
  setHeaders: (res, file) => res.setHeader("Cache-Control", file.endsWith(".js") ? SCRIPT_CACHE_CONTROL : ASSET_CACHE_CONTROL),
});
