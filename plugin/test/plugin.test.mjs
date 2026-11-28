// node --test plugin/test/ — runs the built artifact the way Sunbird loads it, against a fake bridge.
import assert from "node:assert/strict";
import test from "node:test";
import { lastResult, load, makeBridge, nextHeld, op, reply, settle, source } from "./fake.mjs";

test("the artifact is one file: manifest banner, no timers, loadable through the phoenix parameter", async () => {
  assert.match(
    source,
    /^\/\/ @description .+\n\/\/ @version 0\.2\.1\n\/\/ @author .+\n\/\/ @permissions http discord hooks\n/,
  );
  assert.doesNotMatch(source, /setTimeout|setInterval|requestAnimationFrame/);
  assert.doesNotMatch(source, /\brequire\(|globalThis\.phoenix|from "phoenix"/);

  const b = makeBridge();
  load(b);
  await settle();
  assert.equal(b.held.length, 1, "armed using nothing but the phoenix parameter");
  b.unload();
});

test("the settings are the ten capability switches off by default, plus secret and reconnect", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  const switches = Object.entries(b.schema).filter(([, setting]) => setting.type === "switch");
  assert.deepEqual(
    switches.map(([key]) => key),
    [
      "read_messages",
      "read_channels",
      "read_guilds",
      "read_users",
      "send",
      "edit",
      "delete",
      "react",
      "presence",
      "eval",
    ],
  );
  for (const [, setting] of switches) {
    assert.equal(setting.default, false);
    assert.equal(typeof setting.title, "string");
    assert.equal(typeof setting.onChange, "function");
  }
  assert.match(b.schema.eval.title, /^DANGER/);
  assert.equal(b.schema.secret.type, "secret");
  assert.equal(b.schema.reconnect.type, "button");
  assert.equal(typeof b.schema.reconnect.onPress, "function");
  b.unload();
});

test("arming reports the switch set, and a settings change reports it again", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  assert.deepEqual(b.switches[0], { switches: [] });
  const held = nextHeld(b);
  const url = new URL(held.url);
  assert.equal(held.secret, "s3cret");
  assert.equal(url.pathname, "/next");
  assert.equal(url.searchParams.get("wait"), "10");
  assert.equal(url.searchParams.get("switches"), "");

  b.values.read_messages = true;
  b.values.send = true;
  b.schema.read_messages.onChange(true);
  await settle();
  assert.deepEqual(b.switches.at(-1), { switches: ["read_messages", "send"] });

  held.resolve(reply(204));
  await settle();
  assert.equal(new URL(nextHeld(b).url).searchParams.get("switches"), "read_messages,send");
  b.unload();
});

test("an http Op round-trips through phoenix.discord and re-arms", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  b.values.read_messages = true;

  nextHeld(b).resolve(op("c1", "discord_get_messages", "read_messages", "http", { method: "GET", path: "/channels/1/messages" }));
  await settle();

  assert.deepEqual(b.http, [{ path: "/channels/1/messages", init: { method: "GET", body: undefined } }]);
  assert.deepEqual(lastResult(b), { id: "c1", ok: true, value: { status: 200, body: { id: "msg1" } } });
  nextHeld(b);
  b.unload();
});

test("a switched-off Tool is refused with the protocol error and never reaches Discord", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  nextHeld(b).resolve(op("c2", "discord_send_message", "send", "http", { method: "POST", path: "/channels/1/messages", body: { content: "hi" } }));
  await settle();

  assert.deepEqual(lastResult(b), {
    id: "c2",
    ok: false,
    error: "tool discord_send_message is switched off in the Sunbird plugin settings (switch: send)",
  });
  assert.deepEqual(b.http, []);
  b.unload();
});

test("an unknown or missing switch is refused", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  nextHeld(b).resolve(op("c3", "discord_get_messages", "no_such_switch", "http", { method: "GET", path: "/channels/1/messages" }));
  await settle();
  assert.deepEqual(lastResult(b), {
    id: "c3",
    ok: false,
    error: "tool discord_get_messages is switched off in the Sunbird plugin settings (switch: no_such_switch)",
  });

  nextHeld(b).resolve(reply(200, { id: "c4", tool: "discord_get_messages", op: "http", args: { method: "GET", path: "/x" } }));
  await settle();
  assert.equal(lastResult(b).ok, false);
  assert.match(lastResult(b).error, /is switched off in the Sunbird plugin settings \(switch: undefined\)/);
  assert.deepEqual(b.http, []);
  b.unload();
});

test("204 re-arms at once with no result posted", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  nextHeld(b).resolve(reply(204));
  await settle();

  assert.deepEqual(b.results, []);
  assert.equal(b.nextCount, 2);
  nextHeld(b);
  b.unload();
});

test("three consecutive failures stop the chain, and Reconnect re-arms it", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  b.fail = 2;
  nextHeld(b).resolve(reply(500)); // then the bridge answers two more with 500
  await settle();

  assert.equal(b.nextCount, 3);
  assert.match(b.logs.error.at(-1), /chain stopped after 3 failures/);
  assert.equal(b.held.length, 0);
  await settle();
  assert.equal(b.nextCount, 3, "stayed stopped; nothing can restart it but a button press");

  b.schema.reconnect.onPress();
  await settle();
  assert.equal(b.nextCount, 4);
  assert.equal(b.held.length, 1);

  nextHeld(b).resolve(reply(500)); // the count was reset, so one failure is not a stop
  await settle();
  assert.equal(b.held.length, 1);
  assert.equal(b.logs.error.length, 1);
  b.unload();
});

test("a wrong secret stops for good, and Reconnect is the only way back", async () => {
  const b = makeBridge({ pluginSecret: "wrong" });
  load(b);
  await settle();

  assert.equal(b.nextCount, 1);
  assert.match(b.logs.error.at(-1), /rejected the secret \(401\)/);
  assert.equal(b.held.length, 0);
  await settle();
  assert.equal(b.nextCount, 1, "no retry follows a 401");

  b.values.secret = "s3cret";
  b.schema.reconnect.onPress();
  await settle();
  nextHeld(b);
  b.unload();
});

test("a load with no secret, or a bridge that is down, never throws", async () => {
  const empty = makeBridge({ pluginSecret: "" });
  load(empty); // must not throw at load
  await settle();
  assert.equal(empty.nextCount, 0, "no secret, so /next is never attempted");
  assert.match(empty.logs.error.at(-1), /no bridge secret set/);

  const down = makeBridge({ down: true });
  load(down); // likewise: a refused fetch is a chain failure, not a load failure
  await settle();
  assert.match(down.logs.error.at(-1), /chain stopped after 3 failures \(bridge down\)/);
  assert.deepEqual(down.held, []);
});

test("onUnload prevents any re-arm", async () => {
  const b = makeBridge();
  load(b);
  await settle();

  const held = nextHeld(b);
  b.unload();
  held.resolve(reply(204));
  await settle();
  assert.equal(b.nextCount, 1);

  b.schema.reconnect.onPress();
  await settle();
  assert.equal(b.nextCount, 1, "the stop is permanent");
  assert.deepEqual(b.held, []);
});

test("eval returns a JSON value, sees phoenix, and reports a throw as an error string", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  b.values.eval = true;

  nextHeld(b).resolve(op("e1", "discord_eval", "eval", "eval", { code: "1 + 1" }));
  await settle();
  assert.deepEqual(lastResult(b), { id: "e1", ok: true, value: 2 });

  nextHeld(b).resolve(op("e2", "discord_eval", "eval", "discord_eval", { code: "typeof phoenix" }));
  await settle();
  assert.deepEqual(lastResult(b), { id: "e2", ok: true, value: "object" });

  nextHeld(b).resolve(op("e3", "discord_eval", "eval", "eval", { code: 'throw new Error("boom")' }));
  await settle();
  const failed = lastResult(b);
  assert.equal(failed.ok, false);
  assert.equal(typeof failed.error, "string");
  assert.match(failed.error, /boom/);
  b.unload();
});

test("ui.tree walks from the root, bounded by depth, keeping only the protocol fields", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  b.values.presence = true;

  nextHeld(b).resolve(op("t1", "discord_set_presence", "presence", "ui.tree", { depth: 1 }));
  await settle();
  assert.deepEqual(lastResult(b).value.map((node) => node.id), [1, 2, 3]);
  assert.deepEqual(Object.keys(lastResult(b).value[0]), ["id", "kind", "accessibilityId", "parent", "children"]);

  nextHeld(b).resolve(op("t2", "discord_set_presence", "presence", "ui.tree", { depth: 2 }));
  await settle();
  assert.deepEqual(lastResult(b).value.map((node) => node.id), [1, 2, 3, 4]);
  b.unload();
});

test("every Op and its answer land in the plugin log, and 204 stays silent", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  assert.match(b.logs.info.join("\n"), /chain armed \(switches: [^)]*\)/);

  b.values.read_messages = true;
  nextHeld(b).resolve(op("c7", "discord_get_messages", "read_messages", "http", { method: "GET", path: "/channels/1/messages?limit=5" }));
  await settle();

  const info = b.logs.info.join("\n");
  assert.match(info, /op discord_get_messages \(read_messages\) http \{"method":"GET","path":"\/channels\/1\/messages\?limit=5"\}/);
  assert.match(info, /ok discord_get_messages \d+ B/);

  // a refused Op is a warn, naming the switch, and still re-arms
  nextHeld(b).resolve(op("c8", "discord_send_message", "send", "http", { method: "POST", path: "/channels/1/messages" }));
  await settle();
  assert.match(b.logs.warn.join("\n"), /err discord_send_message: tool discord_send_message is switched off .*\(switch: send\)/);

  // 204 re-arms without a line
  const before = b.logs.info.length;
  nextHeld(b).resolve(reply(204));
  await settle();
  assert.equal(b.logs.info.length, before, "an empty poll is not an event");
  nextHeld(b);
  b.unload();
});

