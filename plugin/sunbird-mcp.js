// @description Control Discord from a local MCP bridge
// @version 0.2.1
// @author tester
// @permissions http discord hooks
"use strict";
(() => {
  // src/ops.ts
  var evaluate = new Function("phoenix", "code", "return eval(code)");
  function jsonSafe(value) {
    try {
      const json = JSON.stringify(value);
      return json === void 0 ? String(value) : JSON.parse(json);
    } catch {
      return String(value);
    }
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
  function tree(from, depth) {
    const root = from === void 0 || from === null ? phoenix.ui.root() : from;
    const max = Math.min(depth === void 0 ? 4 : depth, 10);
    const nodes = [];
    const walk = (id, level) => {
      const node = phoenix.ui.node(id);
      if (!node) return;
      const { id: nodeId, kind, accessibilityId, parent, children } = node;
      nodes.push({ id: nodeId, kind, accessibilityId, parent, children });
      if (level < max) for (const child of children) walk(child, level + 1);
    };
    if (root !== null && root !== void 0) walk(root, 0);
    return nodes;
  }
  async function run(op, args) {
    switch (op) {
      case "http": {
        const res = await phoenix.discord.request(args.path, { method: args.method, body: args.body });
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
      case "discord_eval":
      // PROTOCOL.md's op name; `eval` kept as the short form
      case "eval":
        return jsonSafe(await evaluate(phoenix, args.code));
    }
    throw new Error(`unknown op ${op}`);
  }

  // src/settings.ts
  var SWITCHES = {
    read_messages: "Read messages",
    read_channels: "List your channels",
    read_guilds: "List your servers",
    read_users: "Read users and members",
    send: "Send and reply to messages",
    edit: "Edit messages",
    delete: "Delete messages",
    react: "React to messages and mark channels read",
    presence: "Change your status and voice state (drives the UI)",
    eval: "DANGER: run arbitrary JavaScript as you, bypassing every other switch"
  };
  var KEYS = Object.keys(SWITCHES);
  var spec = {
    secret: {
      type: "secret",
      title: "Bridge secret",
      description: "Printed by the bridge on first run, ~/.config/sunbird-mcp/secret",
      onChange: () => report()
    },
    reconnect: {
      type: "button",
      title: "Reconnect",
      description: "Restart the chain after it stopped; resets the failure count",
      onPress: () => start()
    }
  };
  for (const key of KEYS) {
    spec[key] = { type: "switch", title: SWITCHES[key], default: false, onChange: () => report() };
  }
  var settings = phoenix.settings.define(spec);
  var secretValue = () => String(settings.secret ?? "").trim();
  var enabledSwitches = () => KEYS.filter((key) => settings[key] === true);

  // src/chain.ts
  var BRIDGE = "http://127.0.0.1:8787";
  var stopped = false;
  var busy = false;
  var failures = 0;
  var errText = (err) => String(err?.message || err);
  var brief = (value, limit = 240) => {
    let text;
    if (typeof value === "string") {
      text = value;
    } else {
      try {
        text = JSON.stringify(value) ?? String(value);
      } catch {
        text = String(value);
      }
    }
    return text.length > limit ? `${text.slice(0, limit)}\u2026` : text;
  };
  var size = (value) => {
    try {
      return JSON.stringify(value)?.length ?? 0;
    } catch {
      return 0;
    }
  };
  async function report() {
    const secret = secretValue();
    if (!secret) return;
    try {
      await phoenix.fetch(`${BRIDGE}/switches`, {
        method: "POST",
        headers: { "X-Bridge-Secret": secret },
        body: { switches: enabledSwitches() }
      });
    } catch (err) {
      phoenix.log.warn(`sunbird-mcp: could not report switches: ${errText(err)}`);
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
      body
    });
  }
  async function handle(cmd) {
    const { id, tool, switch: sw, op } = cmd;
    const args = cmd.args ?? {};
    phoenix.log.info(`sunbird-mcp: op ${tool} (${sw}) ${op} ${brief(args)}`);
    const reply = settings[sw] === true ? await run(op, args).then(
      (value) => ({ id, ok: true, value }),
      (err) => ({ id, ok: false, error: errText(err) })
    ) : { id, ok: false, error: `tool ${tool} is switched off in the Sunbird plugin settings (switch: ${sw})` };
    if (reply.ok) phoenix.log.info(`sunbird-mcp: ok ${tool} ${size(reply.value)} B`);
    else phoenix.log.warn(`sunbird-mcp: err ${tool}: ${brief(reply.error, 200)}`);
    await send(reply);
  }
  async function loop() {
    if (busy || stopped) return;
    busy = true;
    try {
      await report();
      while (!stopped) {
        const secret = secretValue();
        if (!secret) {
          if (fail("no bridge secret set; paste it in the plugin settings")) return;
          continue;
        }
        let res;
        try {
          res = await phoenix.fetch(`${BRIDGE}/next?wait=10&switches=${enabledSwitches().join(",")}`, {
            headers: { "X-Bridge-Secret": secret }
          });
        } catch (err) {
          if (fail(errText(err))) return;
          continue;
        }
        if (res.status === 401) {
          phoenix.log.error(
            "sunbird-mcp: the bridge rejected the secret (401); stopped. Fix the secret, then press Reconnect"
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
    phoenix.log.info(`sunbird-mcp: chain armed (switches: ${enabledSwitches().join(",") || "none"})`);
    loop().catch((err) => phoenix.log.error(`sunbird-mcp: chain failed: ${errText(err)}`));
  }
  phoenix.onUnload(() => {
    stopped = true;
  });

  // src/index.ts
  start();
})();
