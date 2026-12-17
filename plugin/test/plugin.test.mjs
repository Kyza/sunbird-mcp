// node --test plugin/test/ — runs the built artifact the way Sunbird loads it, against a fake bridge.
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { build } from "esbuild";
import {
  lastResult,
  load,
  makeBridge,
  nextHeld,
  op,
  reply,
  setSetting,
  settle,
  source,
  unlock,
} from "./fake.mjs";

// The policy envelope as policy.ts defines it, opened (and sealed) independently with Node's crypto:
// a round trip through the plugin alone would not prove the construction is standard.
const headerAad = (iterations, salt) => Buffer.from(`sunbird-mcp policy v1 ${iterations} ${salt}`, "utf8");
const nonceFor = (counter) => {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(BigInt(counter), 4);
  return nonce;
};

function openOutside(password, envelope) {
  const key = pbkdf2Sync(password, Buffer.from(envelope.salt, "hex"), envelope.iterations, 32, "sha256");
  const sealed = Buffer.from(envelope.blob, "hex");
  const decipher = createDecipheriv("chacha20-poly1305", key, nonceFor(envelope.counter), { authTagLength: 16 });
  decipher.setAAD(headerAad(envelope.iterations, envelope.salt));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const body = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  return JSON.parse(body.toString("utf8"));
}

function sealOutside(password, iterations, salt, counter, policy) {
  const key = pbkdf2Sync(password, Buffer.from(salt, "hex"), iterations, 32, "sha256");
  const cipher = createCipheriv("chacha20-poly1305", key, nonceFor(counter), { authTagLength: 16 });
  cipher.setAAD(headerAad(iterations, salt));
  const sealed = Buffer.concat([
    cipher.update(JSON.stringify(policy), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { v: 1, iterations, salt, counter, blob: sealed.toString("hex") };
}

// Loads the bundle and unlocks the policy, the way a user does it.
async function ready(options = {}) {
  const b = makeBridge(options);
  load(b);
  await settle();
  unlock(b);
  await settle();
  return b;
}

test("the artifact is one file: manifest banner, no timers, loadable through the phoenix parameter", async () => {
  assert.match(
    source,
    /^\/\/ @description .+\n\/\/ @version 0\.3\.0\n\/\/ @author .+\n\/\/ @permissions http discord hooks\n/,
  );
  assert.doesNotMatch(source, /setTimeout|setInterval|requestAnimationFrame/);
  assert.doesNotMatch(source, /\brequire\(|globalThis\.phoenix|from "phoenix"/);

  const b = makeBridge();
  load(b);
  await settle();
  assert.equal(b.held.length, 0, "locked: nothing arms before the password");
  unlock(b);
  await settle();
  assert.equal(b.held.length, 1, "armed using nothing but the phoenix parameter");
  b.unload();
});

test("the settings are the ten capability switches off by default, plus the policy rows and Reconnect", async () => {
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
  assert.equal(b.schema.password.type, "secret");
  assert.equal(b.schema.new_password.type, "secret");
  assert.equal(b.schema.secret.type, "secret");
  assert.equal(b.schema.unlock.type, "button");
  assert.equal(b.schema.lock.type, "button");
  assert.equal(b.schema.change_password.type, "button");
  assert.equal(typeof b.schema.change_password.onPress, "function");
  assert.equal(b.schema.reset.type, "button");
  assert.match(b.schema.reset.title, /^Reset Policy/);
  assert.equal(typeof b.schema.reset.onPress, "function");
  assert.equal(b.schema.reconnect.type, "button");
  assert.equal(typeof b.schema.unlock.onPress, "function");
  assert.equal(typeof b.schema.lock.onPress, "function");
  assert.equal(typeof b.schema.reconnect.onPress, "function");
  b.unload();
});

test("nothing arms until the password unlocks the policy; then the switch set is reported", async () => {
  const b = makeBridge();
  load(b);
  await settle();
  assert.equal(b.held.length, 0);
  assert.equal(b.nextCount, 0);
  assert.match(b.logs.info.join("\n"), /locked; enter the password/);

  unlock(b);
  await settle();
  assert.deepEqual(b.switches[0], { switches: [] });
  const held = nextHeld(b);
  const url = new URL(held.url);
  assert.equal(held.secret, "s3cret");
  assert.equal(url.pathname, "/next");
  assert.equal(url.searchParams.get("wait"), "10");
  assert.equal(url.searchParams.get("switches"), "");

  setSetting(b, "read_messages", true);
  setSetting(b, "send", true);
  await settle();
  assert.deepEqual(b.switches.at(-1), { switches: ["read_messages", "send"] });

  held.resolve(reply(204));
  await settle();
  assert.equal(new URL(nextHeld(b).url).searchParams.get("switches"), "read_messages,send");
  b.unload();
});

test("an http Op round-trips through phoenix.discord and re-arms", async () => {
  const b = await ready();
  setSetting(b, "read_messages", true);

  nextHeld(b).resolve(op("c1", "discord_get_messages", "read_messages", "http", { method: "GET", path: "/channels/1/messages" }));
  await settle();

  assert.deepEqual(b.http, [{ path: "/channels/1/messages", init: { method: "GET", body: undefined } }]);
  assert.deepEqual(lastResult(b), { id: "c1", ok: true, value: { status: 200, body: { id: "msg1" } } });
  nextHeld(b);
  b.unload();
});

test("a switched-off Tool is refused with the protocol error and never reaches Discord", async () => {
  const b = await ready();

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
  const b = await ready();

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
  const b = await ready();
  nextHeld(b).resolve(reply(204));
  await settle();

  assert.deepEqual(b.results, []);
  assert.equal(b.nextCount, 2);
  nextHeld(b);
  b.unload();
});

test("three consecutive failures stop the chain, and Reconnect re-arms it", async () => {
  const b = await ready();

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
  const b = await ready({ pluginSecret: "wrong" });

  assert.equal(b.nextCount, 1);
  assert.match(b.logs.error.at(-1), /rejected the secret \(401\)/);
  assert.equal(b.held.length, 0);
  await settle();
  assert.equal(b.nextCount, 1, "no retry follows a 401");

  setSetting(b, "secret", "s3cret");
  b.schema.reconnect.onPress();
  await settle();
  nextHeld(b);
  b.unload();
});

test("a load with no secret, or a bridge that is down, never throws", async () => {
  const empty = makeBridge({ pluginSecret: "" });
  load(empty); // must not throw at load
  await settle();
  assert.equal(empty.nextCount, 0, "locked, so /next is never attempted");

  unlock(empty); // unlocks, but the policy holds no bridge secret
  await settle();
  assert.equal(empty.nextCount, 0, "no bridge secret, so /next is never attempted");
  assert.match(empty.logs.info.at(-1), /no bridge secret set/);

  const down = makeBridge({ down: true });
  load(down); // likewise: a refused fetch is a chain failure, not a load failure
  await settle();
  unlock(down);
  await settle();
  assert.match(down.logs.error.at(-1), /chain stopped after 3 failures \(bridge down\)/);
  assert.deepEqual(down.held, []);
});

test("onUnload prevents any re-arm", async () => {
  const b = await ready();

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
  const b = await ready();
  setSetting(b, "eval", true);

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
  const b = await ready();
  setSetting(b, "presence", true);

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
  const b = await ready();
  assert.match(b.logs.info.join("\n"), /chain armed \(switches: [^)]*\)/);

  setSetting(b, "read_messages", true);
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

test("the policy is sealed: storage holds no secret or switch names, and Node's crypto opens it", async () => {
  const b = makeBridge({ pluginSecret: "" });
  load(b);
  await settle();

  // The host keeps what the user typed in the rows; the first Unlock seals them.
  b.values.secret = "topsecret";
  b.values.send = true;
  unlock(b, "correct horse battery");
  await settle();
  setSetting(b, "react", true);
  await settle();

  const envelope = b.storage.data.policy;
  assert.equal(envelope.v, 1);
  assert.match(envelope.salt, /^[0-9a-f]{32}$/);
  assert.match(envelope.blob, /^[0-9a-f]+$/);
  const stored = JSON.stringify(envelope);
  assert.doesNotMatch(stored, /topsecret|switches|"send"|"react"/);

  const policy = openOutside("correct horse battery", envelope);
  assert.equal(policy.secret, "topsecret");
  assert.equal(policy.switches.send, true);
  assert.equal(policy.switches.react, true);
  assert.equal(policy.switches.delete, false);
  b.unload();
});

test("a wrong password changes nothing; the right one brings the sealed switches back", async () => {
  const b = await ready();
  setSetting(b, "send", true);
  await settle();
  const held = nextHeld(b);

  b.schema.lock.onPress();
  await settle();
  assert.deepEqual(b.switches.at(-1), { switches: [] }, "lock tells the bridge to hide every Tool");
  held.resolve(reply(204));
  await settle();
  const count = b.nextCount;

  unlock(b, "wrong password");
  await settle();
  assert.equal(b.nextCount, count, "a wrong password arms nothing");
  assert.match(b.logs.warn.at(-1), /unlock refused \(wrong-password\)/);

  unlock(b, "pw");
  await settle();
  assert.equal(new URL(nextHeld(b).url).searchParams.get("switches"), "send");
  b.unload();
});

test("a switch or secret change while locked is refused and leaves the sealed policy alone", async () => {
  const b = await ready();
  b.schema.lock.onPress();
  await settle();
  const sealed = JSON.stringify(b.storage.data.policy);

  setSetting(b, "read_users", true);
  setSetting(b, "secret", "should-not-land");
  await settle();

  assert.equal(JSON.stringify(b.storage.data.policy), sealed);
  assert.match(b.logs.warn.join("\n"), /policy is locked/);
  b.unload();
});

test("a damaged blob is refused and never overwritten", async () => {
  const b = await ready();
  b.schema.lock.onPress();
  await settle();

  const envelope = b.storage.data.policy;
  envelope.blob = (envelope.blob[0] === "0" ? "1" : "0") + envelope.blob.slice(1);
  const damaged = JSON.stringify(envelope);

  unlock(b, "pw");
  await settle();
  assert.match(b.logs.warn.at(-1), /unlock refused \(wrong-password\)/);
  assert.equal(JSON.stringify(b.storage.data.policy), damaged, "left for a human, not replaced");

  b.storage.data.policy = { v: 99 };
  unlock(b, "pw");
  await settle();
  assert.match(b.logs.warn.at(-1), /unlock refused \(damaged-policy\)/);
  assert.deepEqual(b.storage.data.policy, { v: 99 });
  b.unload();
});

test("every save moves the nonce counter, so a key never repeats a nonce", async () => {
  const b = await ready();
  const first = { ...b.storage.data.policy };
  setSetting(b, "react", true);
  await settle();
  const second = { ...b.storage.data.policy };

  assert.equal(second.counter, first.counter + 1);
  assert.equal(second.salt, first.salt);
  assert.notEqual(second.blob, first.blob);
  b.unload();
});

test("unlocking a rolled-back envelope re-keys, so no key ever repeats a nonce", async () => {
  const b = await ready();
  setSetting(b, "send", true);
  await settle();
  // What an attacker with the old file can restore later: an envelope whose counter was used.
  const rolledBack = JSON.parse(JSON.stringify(b.storage.data.policy));
  setSetting(b, "react", true);
  await settle();
  assert.notEqual(b.storage.data.policy.counter, rolledBack.counter);

  b.schema.lock.onPress();
  await settle();
  b.storage.data.policy = rolledBack;
  unlock(b, "pw");
  await settle();

  const after = b.storage.data.policy;
  assert.notEqual(after.salt, rolledBack.salt, "a fresh salt on unlock means a fresh key");
  assert.equal(after.counter, 1, "the counter restarts under the new key");
  b.unload();
});

test("Reset Policy wipes the blob, locks, and the next Unlock seals the rows anew", async () => {
  const b = await ready();
  setSetting(b, "send", true);
  await settle();
  const before = { ...b.storage.data.policy };
  const held = nextHeld(b);

  b.schema.reset.onPress();
  await settle();
  assert.equal(b.storage.data.policy, undefined, "the sealed policy is gone");
  assert.deepEqual(b.switches.at(-1), { switches: [] }, "the bridge is told to hide everything");
  held.resolve(reply(204));
  await settle();
  const count = b.nextCount;

  // locked: nothing arms, and the rows are only a seed again
  setSetting(b, "read_users", true);
  await settle();
  assert.equal(b.nextCount, count);
  b.schema.reset.onPress(); // idempotent: an absent entry stays absent
  assert.equal(b.storage.data.policy, undefined);

  unlock(b, "pw");
  await settle();
  const after = b.storage.data.policy;
  assert.notEqual(after.salt, before.salt, "sealed from scratch, under a fresh salt");
  assert.equal(after.counter, 1);
  assert.equal(new URL(nextHeld(b).url).searchParams.get("switches"), "read_users,send");
  b.unload();
});

test("a policy sealed outside the plugin unlocks it", async () => {
  const b = makeBridge({ bridgeSecret: "from-node" });
  const salt = randomBytes(16).toString("hex");
  b.storage.data.policy = sealOutside("interop pw", 1000, salt, 5, {
    switches: { send: true },
    secret: "from-node",
  });

  load(b);
  await settle();
  assert.equal(b.held.length, 0);

  unlock(b, "interop pw");
  await settle();
  const held = nextHeld(b);
  assert.equal(held.secret, "from-node");
  assert.equal(new URL(held.url).searchParams.get("switches"), "send");
  b.unload();
});

test("while locked an Op is refused, and no log line ever names the password or the secret", async () => {
  const b = await ready({ pluginSecret: "s3cret-bridge", bridgeSecret: "s3cret-bridge" });
  unlock(b, "another-password"); // already unlocked: a failed attempt leaves it unlocked
  setSetting(b, "send", true);
  await settle();
  const held = nextHeld(b);

  b.schema.lock.onPress();
  await settle();
  held.resolve(op("c9", "discord_send_message", "send", "http", { method: "POST", path: "/channels/1/messages" }));
  await settle();

  assert.equal(lastResult(b).ok, false);
  assert.match(lastResult(b).error, /switched off/);
  assert.deepEqual(b.http, []);

  const logged = [...b.logs.info, ...b.logs.warn, ...b.logs.error].join("\n");
  assert.doesNotMatch(logged, /s3cret-bridge|pw|another-password|hunter2/);
  b.unload();
});

test("a rolled-back envelope warns at unlock with each difference, and never the secret", async () => {
  const b = await ready();
  assert.doesNotMatch(b.logs.warn.join("\n"), /policy differs/);

  const before = JSON.parse(JSON.stringify(b.storage.data.policy));
  setSetting(b, "eval", true);
  setSetting(b, "secret", "newer-secret");
  await settle();

  b.schema.lock.onPress();
  await settle();
  b.storage.data.policy = before;
  unlock(b);
  await settle();

  const warned = b.logs.warn.join("\n");
  assert.match(warned, /policy differs from the settings rows \(policy->row\): eval off->on, secret differs/);
  assert.doesNotMatch(warned, /s3cret|newer-secret/);
  b.unload();
});

test("Change Password re-keys: the old password no longer unlocks, the new one does", async () => {
  const b = await ready();
  setSetting(b, "send", true);
  await settle();
  const held = nextHeld(b);
  const oldSalt = b.storage.data.policy.salt;

  b.schema.change_password.onPress(); // New Password is still empty
  await settle();
  assert.match(b.logs.warn.at(-1), /password change refused \(the new password is empty\)/);
  assert.equal(b.storage.data.policy.salt, oldSalt);

  setSetting(b, "new_password", "brand new");
  b.schema.change_password.onPress();
  await settle();
  assert.match(b.logs.info.at(-1), /password changed/);
  assert.notEqual(b.storage.data.policy.salt, oldSalt, "re-keyed under a fresh salt");
  assert.equal(openOutside("brand new", b.storage.data.policy).switches.send, true);

  b.schema.lock.onPress();
  await settle();
  held.resolve(reply(204));
  await settle();

  unlock(b, "pw");
  await settle();
  assert.match(b.logs.warn.at(-1), /unlock refused \(wrong-password\)/);
  assert.equal(b.held.length, 0, "the old password arms nothing");

  unlock(b, "brand new");
  await settle();
  assert.equal(new URL(nextHeld(b).url).searchParams.get("switches"), "send");
  b.unload();
});

test("Change Password while locked is refused and leaves the sealed policy alone", async () => {
  const b = await ready();
  const held = nextHeld(b);
  b.schema.lock.onPress();
  await settle();
  held.resolve(reply(204));
  await settle();

  const sealed = JSON.stringify(b.storage.data.policy);
  setSetting(b, "new_password", "should-not-land");
  b.schema.change_password.onPress();
  await settle();

  assert.equal(JSON.stringify(b.storage.data.policy), sealed);
  assert.match(b.logs.warn.at(-1), /password change refused \(the policy is locked/);
  b.unload();
});

test("the chunked KDF equals noble's pbkdf2 across slice boundaries", async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const built = await build({
    entryPoints: [join(here, "..", "src", "crypto.ts")],
    bundle: true,
    format: "iife",
    globalName: "cryptoMod",
    write: false,
    logLevel: "silent",
  });
  const mod = new Function("phoenix", `${built.outputFiles[0].text}\nreturn cryptoMod;`)({
    fetch: () => Promise.resolve({ status: 0 }),
  });

  const encoder = new TextEncoder();
  // Every case crosses at least one 1500-iteration slice except the shortest; the last exercises
  // a second output block as well.
  const cases = [
    ["pw", "salt", 1, 32],
    ["pw", "salt", 1499, 32],
    ["correct horse battery", "0123456789abcdef", 1500, 32],
    ["correct horse battery", "0123456789abcdef", 1501, 32],
    ["ünïcode password", "f00d", 3333, 32],
    ["a password longer than the HMAC block size", "a salt of odd length", 60_000, 48],
  ];
  for (const [password, salt, iterations, length] of cases) {
    const pw = encoder.encode(password);
    const s = encoder.encode(salt);
    const got = await mod.pbkdf2Sha256Chunked(pw, s, iterations, length);
    const want = pbkdf2(sha256, pw, s, { c: iterations, dkLen: length });
    assert.deepEqual(got, want, `${iterations} iterations, ${length} bytes`);
  }
});
