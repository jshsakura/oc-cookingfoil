import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

// One read-only question from a paired console (routes/device-chat.js). The model is a script and
// the MCP server a stand-in, so nothing here reaches a network.
const data = fs.mkdtempSync(path.join(os.tmpdir(), "cf-device-chat-"));
Object.assign(process.env, {
  COOK_DATA_DIR: data, COOK_GAMES_DIR: path.join(data, "games"), COOK_DEVICE_PAIRING: "true", COOK_DEVICE_AUTO_APPROVE: "false",
  COOK_AUTH_USERS: "alice:alice-password", COOK_TITLEDB_AUTO_FETCH: "false", COOK_PUBLIC_BASE_URL: "",
});
const { default: express } = await import("express");
const { Client, InMemoryTransport } = await import("@modelcontextprotocol/client");
const { McpServer, fromJsonSchema } = await import("@modelcontextprotocol/server");
const { createChatService } = await import("../../src/chat/service.js");
const { createMcpHost } = await import("../../src/chat/mcp-host.js");
const { DEFAULT_TIERS, DEVICE_READS, DEVICE_TIERS, USER_TIERS, AUTO_WRITES, decide, tierOf, tiersFor } = await import("../../src/chat/policy.js");
const { devicePrompt, DEVICE_REPLY_MAX } = await import("../../src/chat/persona.js");
const { plainText } = await import("../../src/chat/plain-text.js");
const { createKeyRate } = await import("../../src/security/key-rate.js");
const { default: deviceChatRouter, consoleOf, DELTA_MAX, HISTORY_MAX, MESSAGE_MAX, parseHistory, parseQuestion, RATE_MAX, RATE_WINDOW_MS } = await import("../../src/routes/device-chat.js");
const { chatWho } = await import("../../src/routes/chat.js");
const { registry } = await import("../../src/capabilities/registry.js");
const store = await import("../../src/security/store.js");
const { hashAccessKey } = await import("../../src/security/pairing.js");
const { default: pairingGate } = await import("../../src/security/pairing-gate.js");
const { default: authGuard } = await import("../../src/security/auth-guard.js");

const cfg = { baseUrl: "https://llm.example.com/v1", model: "m", apiKey: "sk-test-secret-0000" };
const KEY_A = "A".repeat(64);
const KEY_B = "B".repeat(64);
const servers = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  fs.rmSync(data, { recursive: true, force: true });
});

/** A model that answers from a script: each call takes the next step (text, one tool call, or a failure). */
function scriptedModel(steps, seen = []) {
  let i = 0;
  return async function* (o) {
    seen.push({ messages: o.messages.map((m) => ({ ...m })), tools: (o.tools ?? []).map((t) => ({ name: t.name, actions: t.inputSchema?.properties?.action?.enum ?? [] })) });
    const step = steps[Math.min(i++, steps.length - 1)];
    if (step.wait) await step.wait;
    if (step.say) yield { type: "text", delta: step.say };
    if (step.fail) throw new Error(step.fail);
    if (step.tool) yield { type: "tool_calls", calls: [{ id: `c${i}`, name: step.tool, arguments: JSON.stringify(step.args ?? {}) }] };
    else for (const delta of [step.text].flat()) yield { type: "text", delta };
    yield { type: "done" };
  };
}

/** A stand-in MCP server shaped like CookingFoil's; it records who each call ran as and under which lane. */
async function fakeHost({ owner, admin, lane }, ran, made = []) {
  made.push({ owner, admin, lane });
  const server = new McpServer({ name: "fake", version: "1" });
  const area = (name, actions) => server.registerTool(name, {
    description: name,
    inputSchema: fromJsonSchema({ type: "object", properties: { action: { type: "string", enum: actions }, args: { type: "object" }, confirm: { type: "string" } }, required: ["action"] }),
  }, async ({ action, args }) => {
    ran.push({ owner, action, args });
    const body = action === "games_recommend" ? { cards: [{ kind: "switch", id: "0100000000010000", name: "Test Game", platform: "Nintendo Switch" }] } : { ran: action };
    return { content: [{ type: "text", text: JSON.stringify(body) }] };
  });
  area("games", ["games_search", "game_get", "games_recommend", "games_show", "games_wishlist", "games_wishlist_set", "my_send"]);
  area("retro", ["retro_games_search", "retro_cover_set"]);
  area("admin", ["settings_set", "account_list", "device_list"]);
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  return createMcpHost({ client, base: tiersFor(admin, lane) });
}

/** The route alone: the gates ahead of it are stood in by test headers, as chat-user.test.js does for the web. */
async function start({ enabled = true, llmConfig = () => cfg, steps = [{ text: "hello" }], rate, keepAliveMs, ownerOf = (key) => (key === KEY_A ? { owner: "alice", name: "alice" } : null) } = {}) {
  const seen = [];
  const ran = [];
  const made = [];
  const dir = fs.mkdtempSync(path.join(data, "chat-"));
  const service = createChatService({ dir, llmConfig, stream: scriptedModel(steps, seen), notify() {}, makeHost: (who) => fakeHost(who, ran, made) });
  const app = express();
  app.use((req, res, next) => {
    if (req.get("x-test-console")) req.pairedDevice = req.get("x-test-console");
    if (req.get("x-test-token")) req.apiToken = { id: "t1", owner: "alice" };
    if (req.get("x-test-web")) req.auth = { user: req.get("x-test-web") };
    if (req.get("x-test-account-session")) Object.assign(req, { sessionLane: true, sessionDevice: req.get("x-test-account-session"), auth: { user: "alice" } });
    next();
  });
  app.use("/api/device/chat", deviceChatRouter({ service: () => service, enabled: () => enabled, ownerOf, ...(rate ? { rate } : {}), ...(keepAliveMs ? { keepAliveMs } : {}) }));
  const server = http.createServer(app);
  servers.push(server);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const root = `http://127.0.0.1:${server.address().port}`;
  const ask = (body, headers = { "x-test-console": KEY_A }) => fetch(`${root}/api/device/chat`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { root, ask, seen, ran, made, service, dir };
}

test("the device allowlist is reads only, each a real capability whose safety is read, and nothing waits for an approval", () => {
  assert.deepEqual(Object.keys(DEVICE_TIERS).sort(), [...DEVICE_READS].sort());
  const byId = new Map(registry.all.map((c) => [c.id, c]));
  for (const id of DEVICE_READS) {
    assert.equal(tierOf(id, DEVICE_TIERS), "auto", id);
    assert.equal(tierOf(id, USER_TIERS), "auto", `${id} is something a person may already do`);
    assert.equal(byId.get(id)?.safety, "read", `${id} only reads`);
    assert.ok(!Object.hasOwn(AUTO_WRITES, id), `${id} is not a write`);
  }
  for (const id of ["games_wishlist_set", "my_send", "games_show", "retro_cover_set", "retro_art_match", "settings_get", "settings_set", "device_list", "account_list", "sends_set", "library_files_remove"]) {
    assert.equal(decide(tierOf(id, DEVICE_TIERS), { admin: false }), "deny", id);
  }
  assert.ok(Object.values(DEVICE_TIERS).every((t) => t === "auto"), "no approve tier, so nothing can be parked for a decision");
  assert.equal(tiersFor(false, "device"), DEVICE_TIERS);
  assert.equal(tiersFor(true, "device"), DEVICE_TIERS, "the lane wins: a console is never given the admin's table");
  assert.equal(tiersFor(false), USER_TIERS);
  assert.equal(tiersFor(true), DEFAULT_TIERS);
});

test("the device's host offers no write, and refuses one the model calls anyway", async () => {
  const ran = [];
  const host = await fakeHost({ owner: "alice", admin: false, lane: "device" }, ran);
  const offered = (await host.tools()).flatMap((t) => t.inputSchema.properties.action.enum).sort();
  assert.deepEqual(offered, ["game_get", "games_recommend", "games_search", "retro_games_search"]);
  for (const [tool, action] of [["games", "games_wishlist_set"], ["games", "my_send"], ["retro", "retro_cover_set"], ["admin", "settings_set"], ["admin", "device_list"]]) {
    const out = await host.call({ account: "device:alice", admin: false }, { tool, arguments: { action, args: {} } });
    assert.equal(out.status, "denied", action);
  }
  assert.equal(ran.length, 0);
  assert.equal(host.pending("device:alice").length, 0);
});

test("only a paired console gets in: no keys, a web sign-in alone, an account's session and an automation token are 401", async () => {
  const s = await start();
  const body = { message: "what is new?" };
  for (const [what, headers] of [
    ["no keys", {}],
    ["a web sign-in", { "x-test-web": "alice" }],
    ["an account session naming a console by header", { "x-test-account-session": KEY_A }],
    ["an automation token", { "x-test-token": "1" }],
    ["an automation token beside a console", { "x-test-token": "1", "x-test-console": KEY_A }],
  ]) {
    const res = await s.ask(body, headers);
    assert.equal(res.status, 401, what);
    assert.equal(res.headers.get("cache-control"), "no-store", what);
    assert.equal((await res.json()).error, "a paired console only", what);
  }
  assert.equal(s.seen.length, 0, "the model was never asked");
  assert.equal(consoleOf({ pairedDevice: KEY_A }), KEY_A);
  assert.equal(consoleOf({ pairedDevice: KEY_A, apiToken: {} }), null);
  assert.equal(consoleOf({ sessionLane: true, sessionDevice: KEY_A }), null);
});

test("the web chat still turns a console away", () => {
  assert.equal(chatWho({ pairedDevice: KEY_A, auth: { user: "alice" }, get: () => undefined, headers: {} }), null);
});

test("a console no account holds is answered 403 and the model is not asked", async () => {
  const s = await start();
  const res = await s.ask({ message: "hi" }, { "x-test-console": KEY_B });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(s.seen.length, 0);
});

test("a question is answered once, as the console's owner, in plain text, and nothing is stored", async () => {
  const s = await start({ steps: [{ tool: "games", args: { action: "games_search", args: { q: "zelda" } } }, { text: "**Two** games match:\n\n- `Test Game`\n- Other" }] });
  const res = await s.ask({ message: "  any zelda?  ", lang: "ko" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("content-type"), /^application\/json/);
  const out = await res.json();
  assert.deepEqual(Object.keys(out), ["reply"]);
  assert.equal(out.reply, "Two games match: Test Game Other");

  assert.equal(s.made.length, 1);
  assert.deepEqual(s.made[0], { owner: "alice", admin: false, lane: "device" });
  assert.deepEqual(s.ran.map((r) => [r.owner, r.action]), [["alice", "games_search"]]);
  const first = s.seen[0];
  assert.deepEqual(first.messages.map((m) => m.role), ["system", "user"], "one turn: no history is sent");
  assert.equal(first.messages[1].content, "any zelda?");
  assert.match(first.messages[0].content, /Answer in Korean/);
  assert.deepEqual(first.tools.flatMap((t) => t.actions).sort(), ["game_get", "games_recommend", "games_search", "retro_games_search"], "no write is offered to the model");

  assert.equal(s.service.list("device:alice").length, 0, "no conversation is kept");
  assert.equal(s.service.list("user:alice").length, 0);
  assert.equal(fs.readdirSync(s.dir).length, 0, "nothing is written under the chat folder");

  await s.ask({ message: "again" });
  assert.equal(s.made.length, 1, "the owner's device host is reused");
  assert.deepEqual(s.seen.at(-1).messages.map((m) => m.role), ["system", "user"], "the second question knows nothing of the first");
  assert.match(s.seen.at(-1).messages[0].content, /Answer in English/, "English is the default");
});

test("a write the model tries from a console is refused and the answer still comes", async () => {
  const s = await start({ steps: [{ tool: "games", args: { action: "games_wishlist_set", args: { op: "add", titleId: "0100000000010000" } } }, { tool: "games", args: { action: "my_send", args: { game: "0100000000010000" } } }, { text: "I can only look things up." }] });
  const res = await s.ask({ message: "add it to my wishlist and send it" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).reply, "I can only look things up.");
  assert.equal(s.ran.length, 0, "neither write ran");
  const refusals = s.seen.at(-1).messages.filter((m) => m.role === "tool" && /not available in chat/.test(m.content));
  assert.equal(refusals.length, 2);
  assert.equal((await s.service.pending("device:alice")).length, 0, "nothing waits for a decision");
  assert.equal((await s.service.requests("admin")).length, 0, "and the admin is asked nothing");
});

test("recommendations reach the model as names, since a console draws no cards", async () => {
  const s = await start({ steps: [{ tool: "games", args: { action: "games_recommend", args: {} } }, { text: "Try Test Game." }] });
  assert.equal((await (await s.ask({ message: "recommend one" })).json()).reply, "Try Test Game.");
  const result = JSON.parse(s.seen.at(-1).messages.find((m) => m.role === "tool").content);
  assert.equal(result.games.length, 1);
  assert.equal(result.games[0].name, "Test Game");
  assert.equal(result.cards, undefined);
  assert.equal(result.note, undefined, "it is not told the person already sees cards");
});

test("a long answer is cut to the reply cap", async () => {
  const s = await start({ steps: [{ text: "word ".repeat(400) }] });
  const { reply } = await (await s.ask({ message: "tell me everything" })).json();
  assert.equal(reply.length, DEVICE_REPLY_MAX);
  assert.equal(DEVICE_REPLY_MAX, 600);
  assert.ok(reply.endsWith("…"));
});

test("plainText drops markdown and keeps the words", () => {
  assert.equal(plainText("# Title\n\n1. **one**\n2. *two*\n\n```js\ncode\n```\nsee [the page](https://example.com/x)", 600), "Title 1. one 2. two code see the page");
  assert.equal(plainText("retro_games_search stays", 600), "retro_games_search stays");
  assert.equal(plainText("abcdef", 4), "abc…");
  assert.equal(plainText("   ", 10), "");
});

test("the device prompt asks for the language, plain text and the cap, and promises no change", () => {
  const en = devicePrompt({}, { lang: "en" });
  const ko = devicePrompt({ name: "Mochi", text: "Speak like a calm librarian." }, { lang: "ko" });
  assert.match(en, /Answer in English/);
  assert.match(ko, /Answer in Korean/);
  assert.match(ko, /Your name is Mochi\./);
  assert.match(ko, /calm librarian/);
  for (const p of [en, ko]) {
    assert.match(p, /at most 600 characters/);
    assert.match(p, /no markdown/);
    assert.match(p, /You can only look things up/);
    assert.match(p, /Never reveal, look up or guess anything about other people/);
    assert.doesNotMatch(p, /my_send|games_show|games_wishlist/);
  }
});

test("a bad body is 400 before the model is asked or the allowance is touched", async () => {
  const s = await start({ rate: createKeyRate({ max: 1, windowMs: 60_000 }) });
  for (const [what, body] of [
    ["no message", {}],
    ["an empty message", { message: "   " }],
    ["a message that is not text", { message: 5 }],
    ["a message over the cap", { message: "a".repeat(MESSAGE_MAX + 1) }],
    ["an unknown language", { message: "hi", lang: "fr" }],
    ["a language that is not text", { message: "hi", lang: 1 }],
    ["a body that is a list", [1]],
    ["broken JSON", "{\"message\": "],
  ]) {
    const res = await s.ask(body);
    assert.equal(res.status, 400, what);
    assert.equal(res.headers.get("cache-control"), "no-store", what);
    assert.equal(typeof (await res.json()).error, "string", what);
  }
  assert.equal(MESSAGE_MAX, 500);
  assert.equal(s.seen.length, 0);
  assert.equal((await s.ask({ message: "a".repeat(MESSAGE_MAX) })).status, 200, "the cap itself is fine, and the bad bodies used none of the allowance");
});

test("each console may ask 10 times in 10 minutes; past that it is 429 with Retry-After", async () => {
  assert.equal(RATE_MAX, 10);
  assert.equal(RATE_WINDOW_MS, 10 * 60 * 1000);
  const s = await start({ ownerOf: () => ({ owner: "alice", name: "alice" }) });
  for (let i = 0; i < RATE_MAX; i++) assert.equal((await s.ask({ message: `q${i}` })).status, 200, `call ${i + 1}`);
  const over = await s.ask({ message: "one more" });
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers.get("retry-after")) > 0);
  assert.equal(over.headers.get("cache-control"), "no-store");
  assert.equal(typeof (await over.json()).error, "string");
  assert.equal(s.seen.length, RATE_MAX, "the refused call asked the model nothing");
  assert.equal((await s.ask({ message: "mine" }, { "x-test-console": KEY_B })).status, 200, "the allowance is per console, not per owner");
});

test("a chat that is off or has no model is 503 with the words the console shows", async () => {
  const off = await start({ enabled: false });
  const unset = await start({ llmConfig: () => ({ baseUrl: "", model: "", apiKey: "" }) });
  for (const s of [off, unset]) {
    const res = await s.ask({ message: "hi" });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal((await res.json()).error, "chat is not set up");
    assert.equal(s.seen.length, 0);
  }
  assert.equal((await off.ask({ message: "hi" }, {})).status, 401, "a stranger learns nothing about whether the chat is on");
});

test("a failed model call is 502 and its words, which may name the key, are not passed on", async () => {
  const failing = await start({ steps: [{ fail: `upstream said no to ${cfg.apiKey}` }] });
  const res = await failing.ask({ message: "hi" });
  assert.equal(res.status, 502);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const text = await res.text();
  assert.ok(!text.includes(cfg.apiKey));
  assert.equal(JSON.parse(text).error, "the model did not answer");

  const silent = await start({ steps: [{ text: "   " }] });
  assert.equal((await silent.ask({ message: "hi" })).status, 502, "an empty answer is a failure too");
  const looping = await start({ steps: [{ tool: "games", args: { action: "games_search", args: { q: "x" } } }] });
  assert.equal((await looping.ask({ message: "hi" })).status, 502, "a model that only calls tools never answers");
});

const linesOf = (text) => text.split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("with stream the words come as lines, a lookup clears them, and the whole reply is last", async () => {
  const s = await start({ steps: [{ say: "Let me look.", tool: "games", args: { action: "games_search", args: { q: "x" } } }, { text: ["**Two** ", "games"] }] });
  const res = await s.ask({ message: "any?", stream: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^application\/x-ndjson/);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.deepEqual(linesOf(await res.text()), [{ delta: "Let me look." }, { clear: true }, { delta: "**Two** " }, { delta: "games" }, { reply: "Two games" }]);
});

test("a streamed answer is sent before the model is done, and empty lines keep the console waiting", async () => {
  let go;
  const wait = new Promise((r) => { go = r; });
  const s = await start({ steps: [{ say: "First.", tool: "games", args: { action: "games_search", args: { q: "x" } } }, { wait, text: "Done." }], keepAliveMs: 20 });
  const reader = (await s.ask({ message: "any?", stream: true })).body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (!/\n\n/.test(text)) {
    const { done, value } = await reader.read();
    assert.ok(!done, "the answer ended before an empty line came");
    text += value;
  }
  assert.deepEqual(linesOf(text), [{ delta: "First." }, { clear: true }], "nothing of the second step yet");
  go();
  for (let r = await reader.read(); !r.done; r = await reader.read()) text += r.value;
  assert.deepEqual(linesOf(text).at(-1), { reply: "Done." });
});

test("streamed words are split to what a console can read and stop at the reply cap", async () => {
  const s = await start({ steps: [{ text: "가".repeat(700) }] });
  const lines = linesOf(await (await s.ask({ message: "all", stream: true })).text());
  const deltas = lines.slice(0, -1).map((l) => l.delta);
  assert.ok(deltas.every((d) => [...d].length <= DELTA_MAX && Buffer.byteLength(d) < 256));
  assert.equal(deltas.join("").length, DEVICE_REPLY_MAX);
  assert.equal(lines.at(-1).reply.length, DEVICE_REPLY_MAX);
});

test("a streamed failure ends in an error line without the model's words, and a refusal keeps its status", async () => {
  const s = await start({ steps: [{ say: "Well", fail: `no to ${cfg.apiKey}` }], rate: createKeyRate({ max: 1, windowMs: 60_000 }) });
  assert.equal((await s.ask({ message: "", stream: true })).status, 400);
  assert.equal((await s.ask({ message: "hi", stream: true }, {})).status, 401);
  const text = await (await s.ask({ message: "hi", stream: true })).text();
  assert.ok(!text.includes(cfg.apiKey));
  assert.deepEqual(linesOf(text), [{ delta: "Well" }, { error: "the model did not answer" }]);
  assert.equal((await s.ask({ message: "hi", stream: true })).status, 429);
});

test("behind the real gates: a console's own keys get in as its owner, and nothing else does", async () => {
  const seen = [];
  const made = [];
  const service = createChatService({ dir: fs.mkdtempSync(path.join(data, "chat-")), llmConfig: () => cfg, stream: scriptedModel([{ text: "hi there" }], seen), makeHost: (who) => fakeHost(who, [], made) });
  const app = express();
  app.use(pairingGate(), authGuard());
  app.use("/api/device/chat", deviceChatRouter({ service: () => service, enabled: () => true }));
  const server = http.createServer(app);
  servers.push(server);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const ask = (headers) => fetch(`http://127.0.0.1:${server.address().port}/api/device/chat`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ message: "hi" }) });

  store.approveDevice(KEY_A, { label: "handheld", addedBy: "alice", accessKeyHash: hashAccessKey("access-key-of-a") });
  store.approveDevice(KEY_B, { label: "nobody's", addedBy: "admin", accessKeyHash: hashAccessKey("access-key-of-b") });

  assert.equal((await ask({})).status, 401, "no keys");
  assert.equal((await ask({ "X-Device-Key": KEY_A })).status, 401, "a device key alone is anyone's to send");
  assert.equal((await ask({ "X-Device-Key": KEY_A, "X-Access-Key": "wrong" })).status, 401, "a wrong access key");
  assert.equal((await ask({ "X-Device-Key": "C".repeat(64), "X-Access-Key": "access-key-of-a" })).status, 401, "a console that was never approved");
  assert.equal((await ask({ Authorization: `Bearer cft_${"a".repeat(8)}_${"a".repeat(64)}` })).status, 401, "an automation token");
  assert.equal(seen.length, 0);

  const ok = await ask({ "X-Device-Key": KEY_A, "X-Access-Key": "access-key-of-a" });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).reply, "hi there");
  assert.deepEqual(made[0], { owner: "alice", admin: false, lane: "device" });

  const unbound = await ask({ "X-Device-Key": KEY_B, "X-Access-Key": "access-key-of-b" });
  assert.ok([401, 403].includes(unbound.status), "a console no account holds never reaches the model");
  assert.equal(seen.length, 1);
});

test("CookingFoil's own MCP server, under the device table, offers the model exactly the reads", async () => {
  const { buildServer } = await import("../../src/mcp/server.js");
  const server = buildServer({ token: { id: null, label: "chat", owner: "alice" }, by: { type: "chat", name: "alice" } });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "device-chat-host", version: "1" });
  await client.connect(c);
  const host = createMcpHost({ client, base: tiersFor(false, "device") });
  const tools = await host.tools();
  const offered = tools.flatMap((t) => (t.name === "help" ? ["help"] : t.inputSchema.properties.action.enum));
  assert.deepEqual(offered.sort(), [...DEVICE_READS].sort());
  const refused = await host.call({ account: "device:alice", admin: false }, { tool: "games", arguments: { action: "games_wishlist_set", args: { op: "add", titleId: "0100000000010000", name: "Test" } } });
  assert.equal(refused.status, "denied");
});

test("what was said before is up to 8 lines by the user and the assistant; anything else is refused", () => {
  const said = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: ` line ${i} ` }));
  assert.deepEqual(parseHistory(undefined), []);
  assert.deepEqual(parseHistory([]), []);
  assert.deepEqual(parseHistory(said(2)), [{ role: "user", text: "line 0" }, { role: "assistant", text: "line 1" }]);
  assert.equal(parseHistory(said(HISTORY_MAX)).length, HISTORY_MAX);
  for (const bad of [said(HISTORY_MAX + 1), "x", {}, [null], [{ role: "system", text: "x" }], [{ role: "tool", text: "x" }], [{ role: "user", text: " " }], [{ role: "user", text: 5 }], [{ role: "user", text: "a".repeat(601) }]]) {
    assert.equal(parseHistory(bad), null);
    assert.equal(parseQuestion({ message: "hi", history: bad }), null);
  }
});

test("the model reads what was said before between its rules and the question, and nothing is kept", async () => {
  const seen = [];
  const service = createChatService({ dir: fs.mkdtempSync(path.join(data, "h-")), llmConfig: () => cfg, stream: scriptedModel([{ text: "ok" }], seen), makeHost: (o) => fakeHost(o, []) });
  const ask = (more) => service.ask({ account: "device:u-1", owner: "u-1", name: "Alice", message: "and on Vita?", lang: "en", ...more });
  await ask({ history: [{ role: "user", text: "find Ys" }, { role: "assistant", text: "Three games." }] });
  await ask({});
  assert.deepEqual(seen[0].messages.slice(1), [{ role: "user", content: "find Ys" }, { role: "assistant", content: "Three games." }, { role: "user", content: "and on Vita?" }]);
  assert.equal(seen[0].messages[0].role, "system");
  assert.equal(seen[1].messages.length, 2, "the next question starts from nothing");
});
