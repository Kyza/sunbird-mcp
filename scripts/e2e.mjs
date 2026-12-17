// End-to-end: the REAL bundle driving the REAL bridge, with a fake phoenix and canned Discord.
//
//   PORT=8899 ./target/debug/sunbird-mcp &      # any port but 8787 (the live one)
//   PORT=8899 node scripts/e2e.mjs
//
// The bundle hardcodes 127.0.0.1:8787, so the harness repoints it at PORT before loading — the only
// thing this file changes about what ships.
import { readFileSync } from "node:fs";

const PORT = process.env.PORT ?? "8899";
const BRIDGE = `http://127.0.0.1:${PORT}`;
const secret = readFileSync(`${process.env.HOME}/.config/sunbird-mcp/secret`, "utf8").trim();
const src = readFileSync(new URL("../plugin/sunbird-mcp.js", import.meta.url), "utf8").replaceAll(
  "http://127.0.0.1:8787",
  BRIDGE,
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const user = (id, username, global_name = null) => ({
  id, username, global_name, discriminator: "0", avatar: "abc",
  collectibles: { nameplate: { asset: "nameplates/zodiac/gemini/", label: "X", palette: "berry", sku_id: "1", expires_at: null } },
  avatar_decoration_data: { asset: "y", sku_id: "2", expires_at: null },
  display_name_styles: null, primary_guild: null, public_flags: 256, flags: 256,
});

const CHANNELS = [
  { id: "000000000000000000", type: 1, name: null, recipients: [user("000000000000000000", "tachibanasaza", "橘沙砂saza")], last_message_id: "9" },
  { id: "000000000000000000", type: 3, name: "squad", recipients: ["a", "b", "c", "d", "e"].map((n) => user(`u-${n}`, n)), last_message_id: "8" },
];
const GUILDS = [{ id: "000000000000000000", name: "Rust Programming Language Community", owner: false, features: [], permissions: "104324673", icon: null }];
const MESSAGES = [
  {
    id: "000000000000000000", channel_id: "000000000000000000", content: "",
    timestamp: "2026-11-28T02:23:35.779000+00:00", edited_timestamp: null,
    author: user("000000000000000000", "tachibanasaza", "橘沙砂saza"),
    attachments: [{ id: "a1", filename: "shot.png", url: "https://cdn.discordapp.com/x.png", proxy_url: "https://media/x.png", content_type: "image/png", size: 184320, width: 10, height: 10 }],
    reactions: [{ count: 2, me: false, emoji: { id: null, name: "👍" } }],
    message_reference: { message_id: "m0", channel_id: "000000000000000000" },
    referenced_message: { id: "m0", channel_id: "000000000000000000", content: "ok", timestamp: "2026-11-28T02:20:00Z", author: user("000000000000000000", "tester"), attachments: [], embeds: [], mentions: [], mention_roles: [], pinned: false, tts: false, type: 0, flags: 0, components: [], edited_timestamp: null },
    embeds: [], components: [], flags: 0, mention_everyone: false, mentions: [], mention_roles: [], pinned: false, tts: false, type: 0,
  },
  { id: "m2", channel_id: "000000000000000000", content: "plain", timestamp: "2026-11-28T02:19:00Z", edited_timestamp: null, author: user("000000000000000000", "tester"), attachments: [], reactions: [], message_reference: null, referenced_message: null, embeds: [], components: [], flags: 0, mention_everyone: false, mentions: [], mention_roles: [], pinned: false, tts: false, type: 0 },
];
const WHOLE_USER = user("000000000000000000", "tachibanasaza", "橘沙砂saza");

const calls = [];
const fakeFetch = async (url, init = {}) => {
  const opts = { method: init.method ?? "GET", headers: { ...(init.headers ?? {}) } };
  if (init.body !== undefined) {
    if (typeof init.body === "string") opts.body = init.body;
    else {
      opts.body = JSON.stringify(init.body);
      opts.headers["Content-Type"] = "application/json";
    }
  }
  const res = await fetch(url, opts);
  const text = await res.text();
  return { status: res.status, ok: res.ok, text: () => text, json: () => JSON.parse(text) };
};

// every switch on except `delete`, to prove the bridge hides what the plugin reports off
const settings = { secret };
const storage = {
  data: {},
  get(key) {
    return storage.data[key];
  },
  set(key, value) {
    storage.data[key] = value;
  },
  delete(key) {
    delete storage.data[key];
  },
  keys() {
    return Object.keys(storage.data);
  },
};
let specTouched = null;
const response = (body, status = 200) => ({ status, ok: status < 300, text: () => JSON.stringify(body), json: () => body });
const phoenix = {
  storage,
  settings: {
    define: (spec) => {
      specTouched = spec;
      for (const [key, s] of Object.entries(spec)) if (s.type === "switch" && key !== "delete") settings[key] = true;
      return settings;
    },
  },
  log: { debug() {}, info: console.error, warn: console.error, error: console.error },
  onUnload: () => {},
  fetch: fakeFetch,
  discord: {
    request: async (path, init) => {
      calls.push({ path, body: init?.body });
      if (path.startsWith("/users/@me/channels")) return response(CHANNELS);
      if (path.startsWith("/users/@me/guilds")) return response(GUILDS);
      if (path.startsWith("/channels/000000000000000000/messages")) return response(MESSAGES);
      if (path === "/users/000000000000000000") return response(WHOLE_USER);
      return response({ message: "Not Found", code: 10003 }, 404);
    },
  },
  ui: { root: () => 1, node: () => null, find: () => [], dispatch: () => true, patchProps: () => true },
};

// The chain dies for good if the bridge is down at load (no timers to retry with), so wait for it and,
// if it came up late, press Reconnect the way a user would.
async function waitForBridge(ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const res = await fetch(`${BRIDGE}/health`, { headers: { "X-Bridge-Secret": secret } });
      if (res.ok) return (await res.json()).plugin === true;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  throw new Error(`bridge at ${BRIDGE} never came up`);
}

await waitForBridge();
new Function("phoenix", src)(phoenix);
// The policy starts locked: enter a password and press Unlock the way a user does.
settings.password = "e2e";
specTouched?.unlock?.onPress();
if (!(await waitForBridge(3000))) {
  specTouched?.reconnect?.onPress();
  if (!(await waitForBridge(3000))) throw new Error("chain did not arm after Reconnect");
}
await sleep(300); // let the switch report land

let session = null;
function payload(text) {
  if (!text || !text.trim()) return null;
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
    if (data) return JSON.parse(data);
  }
  return JSON.parse(text);
}
async function rpc(body) {
  const res = await fetch(`${BRIDGE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(session ? { "Mcp-Session-Id": session } : {}) },
    body: JSON.stringify(body),
  });
  const sid = res.headers.get("mcp-session-id");
  if (sid) session = sid;
  const text = await res.text();
  if (!res.ok) throw new Error(`mcp ${res.status}: ${text.slice(0, 200)}`);
  return payload(text);
}
let id = 100;
async function call(name, args = {}) {
  const res = await rpc({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } });
  const text = res?.result?.content?.[0]?.text ?? JSON.stringify(res);
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // a refusal or Discord error is a JSON object too; only a crash is not
  }
  return { text, json, isError: !!res?.result?.isError, bytes: Buffer.byteLength(text) };
}

await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } } });
await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
const names = (list?.result?.tools ?? []).map((t) => t.name).sort();

const conversations = await call("discord_get_conversations");
const messages = await call("discord_get_messages", { channel_id: "000000000000000000", limit: 5 });
const who = await call("discord_get_user", { user_id: "000000000000000000" });
const denied = await call("discord_delete_message", { channel_id: "1", message_id: "2" });
const evaluated = await call("discord_eval", { code: "1+1" });

const row0 = conversations.json?.rows?.[0] ?? {};
const msg0 = messages.json?.rows?.[0] ?? {};
const keys = (value) => JSON.stringify(Object.keys(value ?? {}).sort());
const checks = {
  seventeenTools: names.length === 17,
  deleteHidden: !names.includes("discord_delete_message"),
  getMessagesNamed: names.includes("discord_get_messages"),
  convEnvelope: Array.isArray(conversations.json?.rows) && conversations.json.more === null,
  convRowWhitelist: keys(row0) === '["id","last_message_id","name","recipients","type"]',
  convKindIsWord: row0.type === "dm",
  convNoJunk: !conversations.text.includes("collectibles"),
  msgWhitelist: keys(msg0) === '["attachments","author","content","edited_timestamp","id","reactions","reply_to","timestamp"]',
  replyFromReferenced: msg0.reply_to?.content === "ok",
  attachmentWhitelist: keys(msg0.attachments?.[0]) === '["content_type","filename","size","url"]',
  detailWhole: !!who.json?.user?.collectibles,
  detailMemberNull: who.json?.member === null,
  refusalNamesSwitch: denied.isError && /\(switch: delete\)/.test(denied.text),
  evalRan: evaluated.json === 2,
};

console.log(Object.entries(checks).map(([k, v]) => `${v ? "ok  " : "FAIL"} ${k}`).join("\n"));
console.log(
  `\nsizes: conversations ${conversations.bytes} B · messages(${messages.json?.rows?.length ?? 0}) ${messages.bytes} B · get_user ${who.bytes} B`,
);
const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
if (failed.length) {
  console.error(`\nE2E FAIL: ${failed.join(", ")}`);
  console.error(JSON.stringify({ conversations: conversations.text.slice(0, 500), messages: messages.text.slice(0, 500), who: who.text.slice(0, 400), denied: denied.text }, null, 1));
  process.exit(1);
}
console.log("E2E PASS");
process.exit(0);
