/**
 * A model's answer as plain text for a screen that draws no markdown (a console's single question,
 * routes/device-chat.js). The model is asked for plain text already; this is the server's own
 * guarantee, since a model does not always do as asked.
 *
 *   plainText(text, max) -> one line of at most `max` characters, "…" last when it was cut
 *
 * Fences, backticks, emphasis stars, heading marks and bullet marks go, a link keeps its words, and
 * every run of white space becomes one space. Underscores stay: ids such as retro_games_search have them.
 */
export function plainText(text, max) {
  const flat = String(text ?? "")
    .replace(/```[^\n]*\n?/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
