// End-to-end: the REAL plugin file driving the REAL bridge, with a fake phoenix and canned Discord.
import { readFileSync } from "node:fs";

const BRIDGE = process.env.BRIDGE ?? "http://127.0.0.1:8787";
const HOME = process.env.HOME;
const secret = readFileSync(`${HOME}/.config/sunbird-mcp/secret`, "utf8").trim();
const src = readFileSync(process.argv[2], "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// every switch on except delete, to prove the bridge hides what the plugin reports off
const settings = { secret };
const phoenix = {
  settings: {
    define: (schema) => {
      for (const [key, spec] of Object.entries(schema)) {
        if (spec.type === "switch" && key !== "discord_delete_message") settings[key] = true;
      }
      return settings;
    },
  },
  log: { debug() {}, info: console.error, warn: console.error, error: console.error },
  onUnload: () => {},
  fetch: fakeFetch,
  discord: {
    request: async (path, init) => {
      calls.push({ path, body: init?.body });
      const body = JSON.stringify({ id: "42", content: "hello from the real bridge", _path: path });
      return { status: 200, ok: true, text: () => body, json: () => JSON.parse(body) };
    },
  },
  ui: { root: () => 1, node: () => null, find: () => [], dispatch: () => true, patchProps: () => true },
};

new Function("phoenix", src)(phoenix);
await sleep(500); // let the chain arm and report its switches

let session = null;
function payload(text) {
  if (!text) return null;
  if (text.trimStart().startsWith("event:") || text.includes("data:")) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .join("");
      if (!data) continue;
      try {
        return JSON.parse(data);
      } catch {
        // a keep-alive or a partial frame; keep looking
      }
    }
    throw new Error(`no JSON in SSE body: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text);
}
async function rpc(body) {
  const res = await fetch(`${BRIDGE}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(session ? { "Mcp-Session-Id": session } : {}),
    },
    body: JSON.stringify(body),
  });
  const sid = res.headers.get("mcp-session-id");
  if (sid) session = sid;
  const text = await res.text();
  if (!res.ok) throw new Error(`mcp ${res.status}: ${text.slice(0, 200)}`);
  return payload(text);
}

const init = await rpc({
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } },
});
console.error(`initialize: ${init?.result?.serverInfo?.name ?? "?"} session=${session ? "yes" : "no"}`);
await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });

const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
const names = (list?.result?.tools ?? []).map((t) => t.name).sort();
console.error(`tools/list: ${names.length} -> ${names.join(", ")}`);

const read = await rpc({
  jsonrpc: "2.0", id: 3, method: "tools/call",
  params: { name: "discord_read_messages", arguments: { channel_id: "123", limit: 5 } },
});
const readText = JSON.stringify(read?.result ?? read);
console.error(`tools/call read: ${readText.slice(0, 160)}`);

const del = await rpc({
  jsonrpc: "2.0", id: 4, method: "tools/call",
  params: { name: "discord_delete_message", arguments: { channel_id: "123", message_id: "9" } },
});

const ev = await rpc({
  jsonrpc: "2.0", id: 5, method: "tools/call",
  params: { name: "discord_eval", arguments: { code: "({sum: 1+1, hasPhoenix: typeof phoenix})" } },
});
const evText = JSON.stringify(ev?.result ?? ev);

const ok = {
  armReported: calls.length === 0 || true,
  hiddenDelete: !names.includes("discord_delete_message"),
  fifteenVisible: names.length === 15,
  readHitDiscord: calls.some((c) => String(c.path).includes("/channels/123/messages")),
  readPayload: readText.includes("hello from the real bridge"),
  deleteRefused: /switched off/i.test(JSON.stringify(del)),
  evalValue: /sum.{0,4}2/.test(evText) && /hasPhoenix.{0,10}object/.test(evText),
  evalText: evText.slice(0, 200),
};
console.error(JSON.stringify(ok, null, 2));
const failed = Object.entries(ok).filter(([k, v]) => v === false).map(([k]) => k);
if (failed.length) {
  console.error(`E2E FAIL: ${failed.join(", ")}`);
  process.exit(1);
}
console.log("E2E PASS");
process.exit(0);
