// node --test plugin/test/ — runs the built artifact the way Sunbird loads it, against a fake
// phoenix and a fake native bridge.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { load, makeBridge, settle, source, waitFor } from "./fake.mjs";

const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");

async function loaded(options = {}) {
  const b = makeBridge(options);
  load(b);
  await waitFor(() => b.startConfig !== null || b.logs.error.length > 0);
  await settle();
  return b;
}

test("the artifact is one file with the manifest banner and the baked native identity", async () => {
  assert.match(
    source,
    /^\/\/ @description .+\n\/\/ @version 0\.4\.0\n\/\/ @author .+\n\/\/ @min-sunbird 2026\.12\.27\n\/\/ @permissions hooks files native\n/,
  );
  assert.doesNotMatch(source, /setTimeout|setInterval|requestAnimationFrame/);
  assert.doesNotMatch(source, /\brequire\(|globalThis\.phoenix|from "phoenix"/);
  assert.match(source, /https:\/\/github\.com\/Sunbird MCP\/sunbird-mcp\/releases\/latest\/download\/libsunbird_mcp\.so/);
  assert.match(source, /[0-9a-f]{64}/);

  const b = makeBridge({ native: false });
  load(b); // must not throw
  await settle();
  b.unload?.();
});

test("the settings are key generation/listing and bridge restart, with no switches or password policy", async () => {
  const b = await loaded();
  assert.deepEqual(Object.keys(b.schema), [
    "key_name",
    "generate_key",
    "show_keys",
    "restart_bridge",
  ]);
  assert.equal(b.schema.key_name.type, "text");
  for (const key of ["generate_key", "show_keys", "restart_bridge"]) {
    assert.equal(b.schema[key].type, "button");
    assert.equal(typeof b.schema[key].onPress, "function");
  }
  assert.equal(Object.values(b.schema).filter((setting) => setting.type === "switch").length, 0);
  assert.equal(b.schema.password, undefined);
  assert.equal(b.schema.secret, undefined);
  assert.equal(b.schema.unlock, undefined);
  b.unload();
});

test("loading loads the native library, starts it on 8787 with no verifiers, and logs the URL", async () => {
  const b = await loaded();
  assert.equal(b.nativeLoads.length, 1);
  assert.match(b.nativeLoads[0].url, /^https:\/\//);
  assert.match(b.nativeLoads[0].sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(b.startConfig, { port: 8787, keys: [] });
  assert.match(b.logs.info.join("\n"), /native bridge listening on http:\/\/127\.0\.0\.1:8787\/mcp/);
  b.unload();
});

test("generating a key stores it in the keychain, sends only its verifier to the bridge, copies it, and never logs it", async () => {
  const b = await loaded();
  b.values.key_name = "hermes";
  b.schema.generate_key.onPress();
  await waitFor(() => b.keysUpdates.length === 1);
  await settle();

  const raw = b.secretsData["sunbird-mcp-key-hermes"];
  assert.match(raw, /^sbmcp_[0-9a-f]{64}$/);
  assert.deepEqual(b.keysUpdates.at(-1), [{ name: "hermes", verifier: sha256Hex(raw) }]);
  assert.deepEqual(b.copied, [raw]);
  assert.match(b.toasts.at(-1), /hermes/);

  // The index has names and slugs only, and the raw key is nowhere in storage or logs.
  const stored = JSON.stringify(b.storageData);
  assert.doesNotMatch(stored, new RegExp(raw));
  assert.match(stored, /"name":"hermes"/);
  const logged = [...b.logs.info, ...b.logs.warn, ...b.logs.error].join("\n");
  assert.doesNotMatch(logged, new RegExp(raw));
  assert.match(logged, /generated API key "hermes"/);

  // A second key with the same requested name gets a distinct name and slug.
  b.schema.generate_key.onPress();
  await waitFor(() => b.keysUpdates.length === 2);
  assert.ok(b.secretsData["sunbird-mcp-key-hermes-2"]);
  assert.equal(b.keysUpdates.at(-1).length, 2);
  assert.deepEqual(
    b.keysUpdates.at(-1).map((k) => k.name),
    ["hermes", "hermes-2"],
  );
  b.unload();
});

test("the keys page lists masked keys, copies and revokes individual keys and refreshes", async () => {
  const b = await loaded();
  b.schema.generate_key.onPress();
  await waitFor(() => b.keysUpdates.length === 1);
  b.schema.generate_key.onPress();
  await waitFor(() => b.keysUpdates.length === 2);

  b.schema.show_keys.onPress();
  await waitFor(() => b.pages.length === 1);
  const page = b.pages[0];
  assert.equal(page.title, "sunbird-mcp API keys");
  const pageText = JSON.stringify(page);
  assert.match(pageText, /key-1/);
  assert.match(pageText, /key-2/);
  const raw1 = b.secretsData["sunbird-mcp-key-key-1"];
  assert.doesNotMatch(pageText, new RegExp(raw1), "the page shows masked keys only");

  const copyButton = page.sections
    .flatMap((section) => section.buttons ?? [])
    .find((button) => button.label === "Copy key-1");
  copyButton.onPress();
  assert.equal(b.copied.at(-1), raw1);

  const revokeButton = page.sections
    .flatMap((section) => section.buttons ?? [])
    .find((button) => button.label === "Revoke key-1");
  revokeButton.onPress();
  await waitFor(() => b.pages.length === 2);
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], undefined);
  assert.deepEqual(
    b.keysUpdates.at(-1).map((k) => k.name),
    ["key-2"],
  );
  assert.equal(b.closedPages, 1);
  b.unload();
});

test("without a system keychain the raw key falls back to plugin storage and still verifies", async () => {
  const b = await loaded({ secretsWorks: false });
  assert.match(b.logs.warn.join("\n"), /system keychain unavailable/);
  b.schema.generate_key.onPress();
  await waitFor(() => b.keysUpdates.length === 1);
  const raw = b.storageData["sunbird-mcp-key-key-1"];
  assert.match(raw, /^sbmcp_[0-9a-f]{64}$/);
  assert.deepEqual(b.keysUpdates.at(-1), [{ name: "key-1", verifier: sha256Hex(raw) }]);
  b.unload();
});

test("the Op loop calls the phoenix path, returns JSON-safe results and re-polls", async () => {
  const b = await loaded();
  b.ops.push({
    id: "c1",
    tool: "discord",
    op: "call",
    args: { path: "discord.get", args: ["/channels/1/messages?limit=5"] },
  });
  await waitFor(() => b.results.length === 1);
  assert.deepEqual(b.results[0], {
    id: "c1",
    ok: true,
    value: { status: 200, ok: true, body: { id: "u1", username: "tester" } },
  });
  assert.equal(b.http[0].path, "/channels/1/messages?limit=5");
  assert.equal(b.http[0].method, "get");

  const info = b.logs.info.join("\n");
  assert.match(info, /op discord call discord\.get/);
  assert.match(info, /ok discord \d+ B/);
  assert.doesNotMatch(info, /tester/, "no response body in the log");
  b.unload();
});

test("eval runs JS with phoenix in scope and reports a throw as an error", async () => {
  const b = await loaded();
  b.ops.push({ id: "e1", tool: "eval", op: "eval", args: { code: "1 + 1" } });
  b.ops.push({ id: "e2", tool: "eval", op: "eval", args: { code: "typeof phoenix" } });
  b.ops.push({ id: "e3", tool: "eval", op: "eval", args: { code: 'throw new Error("boom")' } });
  await waitFor(() => b.results.length === 3);
  assert.deepEqual(b.results.map((r) => r.ok), [true, true, false]);
  assert.equal(b.results[0].value, 2);
  assert.equal(b.results[1].value, "object");
  assert.match(b.results[2].error, /boom/);
  b.unload();
});

test("byte markers reach the JS API as Uint8Array and response modes pick text/bytes", async () => {
  const b = await loaded();
  const bytesMarker = { $bytes_base64: Buffer.from("hi").toString("base64") };
  b.ops.push({
    id: "b1",
    tool: "discord",
    op: "call",
    args: {
      path: "discord.post",
      args: ["/channels/1/messages", bytesMarker, { headers: { "Content-Type": "multipart/form-data; boundary=x" } }],
    },
  });
  b.ops.push({
    id: "b2",
    tool: "discord",
    op: "call",
    args: { path: "discord.get", args: ["/users/@me"], response: "text" },
  });
  b.ops.push({
    id: "b3",
    tool: "discord",
    op: "call",
    args: { path: "discord.get", args: ["/users/@me"], response: "base64" },
  });
  b.ops.push({
    id: "b4",
    tool: "phoenix",
    op: "call",
    args: { path: "randomBytes", args: [4] },
  });
  await waitFor(() => b.results.length === 4);

  assert.ok(b.http[0].body instanceof Uint8Array);
  assert.deepEqual([...b.http[0].body], [104, 105]);
  assert.deepEqual(b.http[0].init, {
    headers: { "Content-Type": "multipart/form-data; boundary=x" },
  });
  assert.deepEqual(b.results[1].value, {
    status: 200,
    ok: true,
    text: '{"id":"u1","username":"tester"}',
  });
  assert.equal(
    b.results[2].value.bytes_base64,
    Buffer.from('{"id":"u1","username":"tester"}').toString("base64"),
  );
  assert.deepEqual(b.results[3].value, {
    $bytes_base64: Buffer.from([0xab, 0xab, 0xab, 0xab]).toString("base64"),
  });
  b.unload();
});

test("the ui namespace keeps the raw tree helpers and encodes Removers as true", async () => {
  const b = await loaded();
  b.ops.push({ id: "u1", tool: "ui", op: "call", args: { path: "ui.tree", args: [null, 1] } });
  b.ops.push({ id: "u2", tool: "ui", op: "call", args: { path: "ui.node", args: [2] } });
  b.ops.push({ id: "u3", tool: "ui", op: "call", args: { path: "ui.patchProps", args: [{ id: 2 }, { text: "x" }] } });
  await waitFor(() => b.results.length === 3);

  assert.deepEqual(b.results[0].value.map((node) => node.id), [1, 2, 3]);
  assert.deepEqual(Object.keys(b.results[0].value[0]), [
    "id",
    "kind",
    "accessibilityId",
    "parent",
    "children",
  ]);
  assert.deepEqual(b.results[1].value, {
    id: 2,
    kind: "text",
    accessibilityId: "a",
    parent: 1,
    children: [],
  });
  assert.equal(b.results[2].value, true);
  b.unload();
});

test("files.saveAs receives decoded bytes and returns the chosen name", async () => {
  const b = await loaded();
  b.ops.push({
    id: "f1",
    tool: "files",
    op: "call",
    args: {
      path: "files.saveAs",
      args: ["note.bin", { $bytes_base64: Buffer.from([0, 1, 255]).toString("base64") }],
    },
  });
  await waitFor(() => b.results.length === 1);
  assert.equal(b.results[0].value, "note.bin");
  assert.ok(b.savedFiles[0].data instanceof Uint8Array);
  assert.deepEqual([...b.savedFiles[0].data], [0, 1, 255]);
  b.unload();
});

test("unloading stops the loop and tells the native bridge to stop", async () => {
  const b = await loaded();
  b.unload();
  await settle();
  assert.match(b.calls.map((call) => call.name).join("\n"), /sunbird_mcp_stop/);
  const calls = b.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(b.calls.length, calls, "nothing polls after unload");
});

test("a missing phoenix.native is logged clearly and does not throw", async () => {
  const b = makeBridge({ native: false });
  load(b);
  await settle();
  assert.match(b.logs.error.join("\n"), /phoenix\.native is unavailable/);
  assert.equal(b.nativeLoads.length, 0);
  b.unload?.();
});

test("unloading while Sunbird is still loading native code does not start the bridge", async () => {
  let release;
  const loadGate = new Promise((resolve) => {
    release = resolve;
  });
  const b = makeBridge({ loadGate });
  load(b);
  await waitFor(() => b.nativeLoads.length === 1);
  b.unload();
  release();
  await settle();
  assert.equal(b.startConfig, null);
  assert.match(b.calls.map((call) => call.name).join("\n"), /sunbird_mcp_stop/);
});

test("base64 helpers round-trip and reject malformed input", async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const built = await build({
    entryPoints: [join(here, "..", "src", "bytes.ts")],
    bundle: true,
    format: "iife",
    globalName: "bytesMod",
    write: false,
    logLevel: "silent",
  });
  const mod = new Function(`${built.outputFiles[0].text}\nreturn bytesMod;`)();
  for (const text of ["", "a", "ab", "abc", "hello world", "✓ unicode"]) {
    const bytes = new TextEncoder().encode(text);
    const encoded = mod.base64Encode(bytes);
    assert.equal(encoded, Buffer.from(bytes).toString("base64"));
    assert.deepEqual(mod.base64Decode(encoded), bytes);
  }
  assert.throws(() => mod.base64Decode("abc"), /invalid base64/);
  assert.throws(() => mod.base64Decode("!!!!"), /invalid base64/);
  assert.deepEqual(
    [...mod.decodeByteMarkers({ a: { $bytes_base64: "aGk=" } }).a],
    [104, 105],
  );
});
