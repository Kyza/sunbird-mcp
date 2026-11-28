// @description Control Discord from a local MCP bridge
// @version 0.1.0
// @author tester
// @permissions http discord hooks

// This file only holds the chain open and runs Ops with the user's own session. Every Tool's
// logic, its switch list and the UI map live in the bridge; nothing here decides what to ask.

const BRIDGE = "http://127.0.0.1:8787";

// Tool name (what the bridge sends) -> switch title. The key is the switch key as well.
const TOOLS = {
  discord_list_conversations: "List your direct messages",
  discord_list_guilds: "List your servers",
  discord_list_channels: "List a server's channels",
  discord_list_members: "List a server's members",
  discord_read_messages: "Read messages",
  discord_send_message: "Send a message",
  discord_reply: "Reply to a message",
  discord_edit_message: "Edit a message",
  discord_delete_message: "Delete a message",
  discord_react: "React to a message",
  discord_search_messages: "Search messages",
  discord_mark_read: "Mark a channel read",
  discord_set_presence: "Set your status (drives the UI)",
  discord_set_activity: "Set your activity (drives the UI)",
  discord_voice_state: "Change voice state (drives the UI)",
  discord_eval: "DANGER: run arbitrary JavaScript as you, bypassing every other switch",
};

const schema = {
  secret: {
    type: "secret",
    title: "Bridge secret",
    description: "Printed by the bridge on first run, ~/.config/sunbird-mcp/secret",
  },
  reconnect: {
    type: "button",
    title: "Reconnect",
    description: "Restart the chain after it stopped; resets the failure count",
    onPress: start,
  },
};
for (const [tool, title] of Object.entries(TOOLS)) {
  schema[tool] = { type: "switch", title, default: false, onChange: report };
}
const settings = phoenix.settings.define(schema);

let stopped = false; // set by onUnload: an in-flight /next must not re-arm after it
let busy = false; // one chain at a time
let failures = 0; // consecutive failures, cleared by any answer

function errText(err) {
  return String((err && err.message) || err);
}

function secretValue() {
  return String(settings.secret ?? "").trim();
}

function enabledTools() {
  return Object.keys(TOOLS).filter((tool) => settings[tool] === true);
}

async function report() {
  const secret = secretValue();
  if (!secret) return;
  try {
    await phoenix.fetch(`${BRIDGE}/tools`, {
      method: "POST",
      headers: { "X-Bridge-Secret": secret },
      body: { tools: enabledTools() },
    });
  } catch (err) {
    // advisory: the same set rides on every /next, so a failed report is not a chain failure
    phoenix.log.warn(`sunbird-mcp: could not report tools: ${errText(err)}`);
  }
}

function fail(reason) {
  failures += 1;
  if (failures >= 3) {
    phoenix.log.error(`sunbird-mcp: chain stopped after 3 failures (${reason}); press Reconnect`);
    return true;
  }
  phoenix.log.warn(`sunbird-mcp: chain failure ${failures}/3 (${reason})`);
  return false;
}

function send(body) {
  return phoenix.fetch(`${BRIDGE}/result`, {
    method: "POST",
    headers: { "X-Bridge-Secret": secretValue() },
    body,
  });
}

function bodyOf(res) {
  const text = res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// eval in a fresh function whose only local is phoenix: the file itself runs as
// Function("phoenix", source) with frozen globals, so an indirect eval would see no phoenix.
const evaluate = new Function("phoenix", "code", "return eval(code)");

function jsonSafe(value) {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : JSON.parse(json);
  } catch {
    return String(value);
  }
}

function tree(from, depth) {
  const root = from === undefined || from === null ? phoenix.ui.root() : from;
  // shortcut: depth defaults to 4 and caps at 10; raise both if a Tool needs the whole tree
  const max = Math.min(depth === undefined ? 4 : depth, 10);
  const nodes = [];
  const walk = (id, level) => {
    const node = phoenix.ui.node(id);
    if (!node) return;
    nodes.push({
      id: node.id,
      kind: node.kind,
      accessibilityId: node.accessibilityId,
      parent: node.parent,
      children: node.children,
    });
    if (level < max) for (const child of node.children) walk(child, level + 1);
  };
  if (root !== null && root !== undefined) walk(root, 0);
  return nodes;
}

async function run(op, args) {
  switch (op) {
    case "http": {
      const res = await phoenix.discord.request(args.path, {
        method: args.method,
        body: args.body,
      });
      return { status: res.status, body: bodyOf(res) };
    }
    case "ui.find":
      return phoenix.ui.find(args.match);
    case "ui.node":
      return phoenix.ui.node(args.id);
    case "ui.tree":
      return tree(args.from, args.depth);
    case "ui.dispatch":
      return phoenix.ui.dispatch(args.node, args.event, args.payload);
    case "ui.patchProps":
      return Boolean(phoenix.ui.patchProps(args.match, args.patch));
    case "eval":
      return jsonSafe(await evaluate(phoenix, args.code));
  }
  throw new Error(`unknown op ${op}`);
}

async function handle(cmd) {
  const { id, tool, op } = cmd || {};
  const args = (cmd && cmd.args) || {};
  if (settings[tool] !== true) {
    await send({ id, ok: false, error: `tool ${tool} is switched off in the Sunbird plugin settings` });
    return;
  }
  let reply;
  try {
    reply = { id, ok: true, value: await run(op, args) };
  } catch (err) {
    reply = { id, ok: false, error: errText(err) };
  }
  await send(reply); // throws only when the bridge is gone; the loop counts that
}

async function loop() {
  if (busy || stopped) return;
  busy = true;
  try {
    // the bridge gets the set here, then on every /next's query so a restart stays current
    await report();
    while (!stopped) {
      const secret = secretValue();
      if (!secret) {
        if (fail("no bridge secret set; paste it in the plugin settings")) return;
        continue;
      }
      let res;
      try {
        res = await phoenix.fetch(`${BRIDGE}/next?wait=10&tools=${enabledTools().join(",")}`, {
          headers: { "X-Bridge-Secret": secret },
        });
      } catch (err) {
        if (fail(errText(err))) return;
        continue;
      }
      if (res.status === 401) {
        phoenix.log.error(
          "sunbird-mcp: the bridge rejected the secret (401); stopped. Fix the secret, then press Reconnect",
        );
        return;
      }
      if (res.status !== 204 && !res.ok) {
        if (fail(`/next returned ${res.status}`)) return;
        continue;
      }
      failures = 0;
      if (res.status === 204) continue;
      let cmd;
      try {
        cmd = res.json();
      } catch (err) {
        if (fail(`bad command: ${errText(err)}`)) return;
        continue;
      }
      try {
        await handle(cmd);
      } catch (err) {
        if (fail(`/result: ${errText(err)}`)) return;
      }
    }
  } finally {
    busy = false;
  }
}

function start() {
  failures = 0;
  loop().catch((err) => phoenix.log.error(`sunbird-mcp: chain failed: ${errText(err)}`));
}

phoenix.onUnload(() => {
  stopped = true;
});

start();
