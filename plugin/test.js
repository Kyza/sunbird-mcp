// Runs the plugin the way Sunbird does, Function("phoenix", source), against a fake bridge.
// node plugin/test.js
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const source = readFileSync(join(__dirname, "sunbird-mcp.js"), "utf8");

function reply(status, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, text: () => text, json: () => JSON.parse(text) };
}

function makeBridge({ secret = "s3cret" } = {}) {
  const bridge = {
    secret,
    values: {},
    schema: null,
    held: [], // one entry per /next still waiting on the test
    calls: [],
    tools: [],
    results: [],
    http: [],
    logs: { warn: [], error: [] },
    nextCount: 0,
    fail: 0,
    unload: null,
  };

  const nodes = {
    1: { id: 1, kind: "view", accessibilityId: "root", parent: null, children: [2, 3] },
    2: { id: 2, kind: "text", accessibilityId: "a", parent: 1, children: [] },
    3: { id: 3, kind: "view", accessibilityId: "b", parent: 1, children: [4] },
    4: { id: 4, kind: "text", accessibilityId: "c", parent: 3, children: [] },
  };

  bridge.phoenix = {
    log: {
      debug() {},
      info() {},
      warn: (...args) => bridge.logs.warn.push(args.join(" ")),
      error: (...args) => bridge.logs.error.push(args.join(" ")),
    },
    settings: {
      define(spec) {
        bridge.schema = spec;
        const live = {};
        for (const [key, setting] of Object.entries(spec)) {
          if (setting.type === "button") continue;
          bridge.values[key] = key === "secret" ? secret : (setting.default ?? "");
          Object.defineProperty(live, key, { get: () => bridge.values[key], enumerable: true });
        }
        return live;
      },
    },
    onUnload(fn) {
      bridge.unload = fn;
    },
    discord: {
      request(path, init) {
        bridge.http.push({ path, init });
        return Promise.resolve(reply(200, { id: "msg1" }));
      },
    },
    ui: {
      find: () => [2],
      node: (id) => nodes[id] || null,
      root: () => 1,
      dispatch: () => true,
      patchProps: () => () => {},
    },
    fetch(url, init = {}) {
      const path = new URL(url).pathname;
      const sent = (init.headers || {})["X-Bridge-Secret"];
      bridge.calls.push({ path, url, secret: sent, body: init.body });
      if (path === "/tools") {
        bridge.tools.push({ secret: sent, body: init.body });
        return Promise.resolve(reply(200, {}));
      }
      if (path === "/result") {
        bridge.results.push(init.body);
        return Promise.resolve(reply(200, {}));
      }
      bridge.nextCount += 1;
      if (sent !== bridge.secret) return Promise.resolve(reply(401, {}));
      if (bridge.fail > 0) {
        bridge.fail -= 1;
        return Promise.resolve(reply(500, {}));
      }
      return new Promise((resolve) => bridge.held.push({ url, secret: sent, resolve }));
    },
  };
  return bridge;
}

function load(bridge) {
  globalThis.phoenix = bridge.phoenix;
  new Function("phoenix", source)(bridge.phoenix);
}

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
};

function nextHeld(bridge) {
  assert.equal(bridge.held.length, 1, "expected exactly one held /next");
  return bridge.held.shift();
}

function lastResult(bridge) {
  assert.ok(bridge.results.length > 0, "expected a /result POST");
  return bridge.results.at(-1);
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("arm on load sends the secret and the tool list", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  const held = nextHeld(b);
  const url = new URL(held.url);
  assert.equal(held.secret, "s3cret");
  assert.equal(url.pathname, "/next");
  assert.equal(url.searchParams.get("wait"), "10");
  assert.equal(url.searchParams.get("tools"), "");
  assert.deepEqual(b.tools[0], { secret: "s3cret", body: { tools: [] } });

  // a switch change reports the new set at once
  b.values.discord_read_messages = true;
  b.schema.discord_read_messages.onChange(true);
  await settle();
  assert.deepEqual(b.tools.at(-1).body, { tools: ["discord_read_messages"] });
  b.unload();
});

test("an http Op round-trips and returns the fake Discord body", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  b.values.discord_read_messages = true;
  b.schema.discord_read_messages.onChange(true);
  await settle();

  nextHeld(b).resolve(
    reply(200, {
      id: "c1",
      tool: "discord_read_messages",
      op: "http",
      args: { method: "GET", path: "/users/@me/channels" },
    }),
  );
  await settle();

  assert.equal(b.http.length, 1);
  assert.equal(b.http[0].path, "/users/@me/channels");
  assert.equal(b.http[0].init.method, "GET");
  assert.deepEqual(lastResult(b), { id: "c1", ok: true, value: { status: 200, body: { id: "msg1" } } });

  // re-armed, and the new /next carries the enabled set
  assert.equal(new URL(nextHeld(b).url).searchParams.get("tools"), "discord_read_messages");
  b.unload();
});

test("a switched-off Tool is refused with the protocol error and never reaches Discord", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  nextHeld(b).resolve(
    reply(200, {
      id: "c2",
      tool: "discord_send_message",
      op: "http",
      args: { method: "POST", path: "/channels/1/messages", body: { content: "hi" } },
    }),
  );
  await settle();

  assert.deepEqual(lastResult(b), {
    id: "c2",
    ok: false,
    error: "tool discord_send_message is switched off in the Sunbird plugin settings",
  });
  assert.equal(b.http.length, 0);
  b.unload();
});

test("204 re-arms at once", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  nextHeld(b).resolve(reply(204));
  await settle();

  assert.equal(b.results.length, 0);
  assert.equal(b.nextCount, 2);
  nextHeld(b);
  b.unload();
});

test("three consecutive failures stop the chain and Reconnect re-arms it", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  b.fail = 2;
  nextHeld(b).resolve(reply(500)); // failure 1, then 2 and 3 answered by the bridge
  await settle();

  assert.equal(b.nextCount, 3);
  assert.match(b.logs.error.at(-1), /chain stopped after 3 failures/);
  assert.equal(b.held.length, 0);
  await settle();
  assert.equal(b.nextCount, 3, "stayed stopped with no timer to restart it");

  b.schema.reconnect.onPress();
  await settle();
  assert.equal(b.nextCount, 4);
  assert.equal(b.held.length, 1);

  // the count was reset: one failure no longer stops it
  nextHeld(b).resolve(reply(500));
  await settle();
  assert.equal(b.held.length, 1);
  assert.equal(b.logs.error.length, 1, "only the original stop logged an error");
  b.unload();
});

test("eval returns a value, sees phoenix, and reports errors as a string", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  b.values.discord_eval = true;

  nextHeld(b).resolve(reply(200, { id: "e1", tool: "discord_eval", op: "eval", args: { code: "1 + 1" } }));
  await settle();
  assert.deepEqual(lastResult(b), { id: "e1", ok: true, value: 2 });

  nextHeld(b).resolve(reply(200, { id: "e2", tool: "discord_eval", op: "eval", args: { code: "typeof phoenix" } }));
  await settle();
  assert.deepEqual(lastResult(b), { id: "e2", ok: true, value: "object" });

  nextHeld(b).resolve(
    reply(200, { id: "e3", tool: "discord_eval", op: "eval", args: { code: 'throw new Error("boom")' } }),
  );
  await settle();
  const failed = lastResult(b);
  assert.equal(failed.ok, false);
  assert.equal(typeof failed.error, "string");
  assert.match(failed.error, /boom/);
  b.unload();
});

test("ui.tree walks from the root, bounded by depth", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  b.values.discord_set_presence = true;

  nextHeld(b).resolve(reply(200, { id: "t1", tool: "discord_set_presence", op: "ui.tree", args: { depth: 1 } }));
  await settle();
  assert.deepEqual(
    lastResult(b).value.map((node) => node.id),
    [1, 2, 3],
  );
  assert.deepEqual(Object.keys(lastResult(b).value[0]), ["id", "kind", "accessibilityId", "parent", "children"]);

  nextHeld(b).resolve(reply(200, { id: "t2", tool: "discord_set_presence", op: "ui.tree", args: { depth: 2 } }));
  await settle();
  assert.deepEqual(
    lastResult(b).value.map((node) => node.id),
    [1, 2, 3, 4],
  );
  b.unload();
});

test("a wrong secret stops the chain for good", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  nextHeld(b).resolve(reply(401));
  await settle();

  assert.match(b.logs.error.at(-1), /401/);
  assert.equal(b.held.length, 0);
  assert.equal(b.nextCount, 1);
  b.unload();
});

test("an empty secret does not throw and is bounded", async () => {
  const b = makeBridge({ secret: "" });
  assert.doesNotThrow(() => load(b));
  await settle();

  assert.equal(b.calls.length, 0, "never reached the bridge without a secret");
  assert.match(b.logs.error.at(-1), /press Reconnect/);
  assert.equal(b.held.length, 0);
});

test("onUnload stops an in-flight continuation from re-arming", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  const held = nextHeld(b);
  b.unload();
  held.resolve(reply(204));
  await settle();

  assert.equal(b.nextCount, 1);
  assert.equal(b.held.length, 0);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (err) {
      process.exitCode = 1;
      console.log(`not ok - ${name}`);
      console.log(err && err.stack ? err.stack : err);
    }
  }
})();
