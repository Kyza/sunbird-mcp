// node --test plugin/test/ — runs the built artifact the way Sunbird loads it, against a fake
// phoenix and a fake native bridge.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { load, makeBridge, settle, source, waitFor } from "./fake.mjs";

const sha512Hex = (text) => createHash("sha512").update(text, "utf8").digest("hex");

async function loaded(options = {}) {
  const b = makeBridge(options);
  load(b);
  await waitFor(() => b.startConfig !== null || b.logs.error.length > 0);
  await settle();
  return b;
}

async function saveNamingPage(b, name) {
  const page = b.pages.at(-1);
  const field = page.sections.find(
    (section) => section.type === "field" && section.title === "API Key Name",
  );
  if (name !== undefined) field.onInput(name);
  const pagesBefore = b.pages.length;
  pageButtons(page).find((button) => button.label === "Save Key").onPress();
  await waitFor(() => b.pages.length === pagesBefore + 1);
}

async function generateKey(b, name) {
  const pagesBefore = b.pages.length;
  b.schema.generate_key.onPress();
  await waitFor(() => b.pages.length === pagesBefore + 1);
  await saveNamingPage(b, name);
}

const pageButtons = (page) => page.sections.flatMap((section) => section.buttons ?? []);
const allLogs = (b) => Object.values(b.logs).flat().join("\n");

test("the artifact is one file with the manifest banner and the baked native identity", async () => {
  assert.match(
    source,
    /^\/\/ @description .+\n\/\/ @version 0\.4\.0\n\/\/ @author .+\n\/\/ @min-sunbird 2026\.12\.27\n\/\/ @permissions hooks files native\n/,
  );
  assert.doesNotMatch(source, /setTimeout|setInterval|requestAnimationFrame/);
  assert.doesNotMatch(source, /\brequire\(|globalThis\.phoenix|from "phoenix"/);
  assert.match(source, /https:\/\/[^"\\]+\/libsunbird_mcp\.so/);
  assert.match(source, /[0-9a-f]{64}/);

  const b = makeBridge({ native: false });
  load(b); // must not throw
  await settle();
  b.unload?.();
});

test("the settings are key generation, listing, renaming and bridge restart, with no switches or password policy", async () => {
  const b = await loaded();
  assert.deepEqual(Object.keys(b.schema), [
    "generate_key",
    "show_keys",
    "port",
    "restart_bridge",
  ]);
  for (const key of ["generate_key", "show_keys", "restart_bridge"]) {
    assert.equal(b.schema[key].type, "button");
    assert.equal(typeof b.schema[key].onPress, "function");
  }
  assert.equal(b.schema.generate_key.title, "Generate API Key");
  assert.equal(b.schema.show_keys.title, "Show API Keys");
  assert.equal(b.schema.port.type, "number");
  assert.equal(b.schema.port.default, 8787);
  assert.equal(b.schema.port.min, undefined);
  assert.equal(b.schema.port.max, undefined);
  assert.equal(b.schema.port.title, "Bridge Port");
  assert.equal(b.schema.restart_bridge.title, "Restart Bridge");
  assert.equal(Object.values(b.schema).filter((setting) => setting.type === "switch").length, 0);
  assert.equal(b.schema.key_name, undefined);
  assert.equal(b.schema.rename_from, undefined);
  assert.equal(b.schema.rename_to, undefined);
  assert.equal(b.schema.rename_key, undefined);
  assert.equal(b.schema.password, undefined);
  assert.equal(b.schema.secret, undefined);
  assert.equal(b.schema.unlock, undefined);
  b.unload();
});

test("the plugin reports the signed-in user's Nitro status and message limit", async () => {
  const nitro = await loaded();
  await waitFor(() => nitro.userUpdates.length === 1);
  assert.deepEqual(nitro.userUpdates[0], {
    id: "u1",
    username: "tester",
    global_name: "Tester",
    premium_type: 2,
  });
  assert.match(
    nitro.logs.info.join("\n"),
    /signed in as Tester \(Nitro, message limit 4000 characters\)/,
  );
  nitro.schema.show_keys.onPress();
  await waitFor(() => nitro.pages.length === 1);
  assert.match(
    JSON.stringify(nitro.pages.at(-1)),
    /Signed in as Tester; message limit: 4,000 characters \(Nitro\)/,
  );
  nitro.unload();

  const plain = await loaded({ premiumType: 0 });
  await waitFor(() => plain.userUpdates.length === 1);
  assert.equal(plain.userUpdates[0].premium_type, 0);
  assert.match(
    plain.logs.info.join("\n"),
    /signed in as Tester \(no Nitro, message limit 2000 characters\)/,
  );
  plain.schema.show_keys.onPress();
  await waitFor(() => plain.pages.length === 1);
  assert.match(
    JSON.stringify(plain.pages.at(-1)),
    /Signed in as Tester; message limit: 2,000 characters \(no Nitro\)/,
  );
  plain.unload();
});

test("the port setting restarts the bridge on a fixed port or an ephemeral one", async () => {
  const b = await loaded();
  assert.equal(b.startConfig.port, 8787);

  const stopsBefore = b.calls.filter((call) => call.name === "sunbird_mcp_stop").length;
  b.schema.port.onChange(-1);
  await settle();
  assert.equal(
    b.calls.filter((call) => call.name === "sunbird_mcp_stop").length,
    stopsBefore,
    "an invalid port does not restart the bridge",
  );
  assert.equal(b.startConfig.port, 8787);
  assert.match(b.logs.warn.join("\n"), /ignoring invalid bridge port -1; keeping 8787/);

  b.schema.port.onChange(9123);
  await waitFor(() => b.startConfig.port === 9123);
  assert.match(b.logs.info.join("\n"), /bridge port set to 9123; restarting the native bridge/);

  b.schema.show_keys.onPress();
  await waitFor(() =>
    b.pages.some((page) => JSON.stringify(page).includes("Running on http://127.0.0.1:9123/mcp")),
  );

  b.schema.port.onChange(0);
  await waitFor(() => b.startConfig.port === 0);
  const first = b.boundPort;
  assert.ok(first > 0);
  assert.match(
    b.logs.warn.join("\n"),
    new RegExp(`ephemeral bridge port ${first}; MCP clients must be pointed at http://127\\.0\\.0\\.1:${first}/mcp after every restart`),
  );
  await waitFor(() =>
    JSON.stringify(b.pages.at(-1)).includes(`Running on http://127.0.0.1:${first}/mcp`),
  );

  // Restarting on port 0 gives a new ephemeral port, so clients must be reconfigured.
  b.schema.restart_bridge.onPress();
  await waitFor(() => b.boundPort !== first && b.startConfig.port === 0);
  assert.notEqual(b.boundPort, first);
  await waitFor(() =>
    JSON.stringify(b.pages.at(-1)).includes(`Running on http://127.0.0.1:${b.boundPort}/mcp`),
  );
  b.unload();
});

test("generating a key waits for Save Key, stores only its verifier, and never logs it", async () => {
  const b = await loaded();
  b.schema.generate_key.onPress();
  await waitFor(() => b.pages.length === 1);
  await settle();

  const raw = b.copied[0];
  assert.match(raw, /^sbmcp_[0-9a-f]{64}$/);
  const verifier = sha512Hex(raw);
  const modal = b.pages[0];
  assert.equal(b.keysUpdates.length, 0);
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], undefined);
  assert.equal(b.storageData["sunbird-mcp-keys-index"], undefined);
  assert.match(modal.title, /API Key "key-1" \(Shown Once\)/);
  assert.match(JSON.stringify(modal), new RegExp(raw));
  assert.equal(modal.sections.some((section) => section.type === "notice"), true);
  const nameField = modal.sections.find(
    (section) => section.type === "field" && section.title === "API Key Name",
  );
  assert.equal(nameField.value, "key-1");
  assert.deepEqual(
    pageButtons(modal).map((button) => button.label),
    ["Save Key", "Copy API Key Again", "Cancel"],
  );
  assert.doesNotMatch(JSON.stringify(b.storageData), new RegExp(raw));
  assert.doesNotMatch(JSON.stringify(b.secretsData), new RegExp(raw));
  const logged = allLogs(b);
  assert.doesNotMatch(logged, new RegExp(raw));
  assert.match(logged, /copied API key "key-1" to the clipboard/);

  // Naming happens in the modal after generation; the verifier and raw key do not change.
  nameField.onInput("hermes");
  pageButtons(modal).find((button) => button.label === "Save Key").onPress();
  await waitFor(() => b.pages.length === 2 && b.keysUpdates.length === 1);
  const named = b.pages.at(-1);
  assert.match(named.title, /API Key "hermes" \(Shown Once\)/);
  assert.match(JSON.stringify(named), new RegExp(raw));
  assert.deepEqual(
    pageButtons(named).map((button) => button.label),
    ["Copy API Key Again", "Done"],
  );
  assert.equal(b.storageData["sunbird-mcp-keys-index"][0].name, "hermes");
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], verifier);
  assert.equal(b.keysUpdates.at(-1).length, 1);
  assert.equal(b.keysUpdates.at(-1)[0].verifier, verifier);
  assert.match(allLogs(b), /saved API key "hermes"; shown once, only its verifier is stored/);

  // Cancel discards a prepared key without saving or notifying the bridge.
  b.schema.generate_key.onPress();
  await waitFor(() => b.pages.length === 3);
  const raw2 = b.copied[1];
  pageButtons(b.pages.at(-1)).find((button) => button.label === "Cancel").onPress();
  assert.equal(b.pages.length, 3);
  assert.equal(b.storageData["sunbird-mcp-keys-index"].length, 1);
  assert.equal(b.keysUpdates.length, 1);
  assert.equal(b.secretsData["sunbird-mcp-key-key-2"], undefined);
  assert.doesNotMatch(JSON.stringify(b.storageData), new RegExp(raw2));
  b.unload();
});

test("the keys page never shows a key again, but can rename and revoke keys", async () => {
  const b = await loaded();
  await generateKey(b);
  await generateKey(b);
  const raw1 = b.copied[0];
  const raw2 = b.copied[1];
  const pagesBefore = b.pages.length;

  b.schema.show_keys.onPress();
  await waitFor(() => b.pages.length === pagesBefore + 1);
  const keysPage = b.pages.at(-1);
  assert.equal(keysPage.title, "sunbird-mcp API Keys");
  const pageText = JSON.stringify(keysPage);
  assert.match(pageText, /key-1/);
  assert.match(pageText, /key-2/);
  assert.doesNotMatch(pageText, new RegExp(raw1));
  assert.doesNotMatch(pageText, new RegExp(raw2));
  assert.equal(pageButtons(keysPage).some((button) => button.label.startsWith("Copy ")), false);
  assert.match(pageText, /cannot be copied or recovered here/i);

  const select = keysPage.sections.find((section) => section.type === "select");
  const nameField = keysPage.sections.find(
    (section) => section.type === "field" && /new name/i.test(section.title),
  );
  select.onChange("key-1");
  nameField.onInput("renamed");
  const pagesAfterOpen = b.pages.length;
  pageButtons(keysPage).find((button) => button.label === "Rename Selected Key").onPress();
  await waitFor(() => b.pages.length === pagesAfterOpen + 1);
  assert.deepEqual(
    b.storageData["sunbird-mcp-keys-index"].map((entry) => entry.name),
    ["renamed", "key-2"],
  );
  assert.deepEqual(b.keysUpdates.at(-1), [
    { name: "renamed", verifier: sha512Hex(raw1) },
    { name: "key-2", verifier: sha512Hex(raw2) },
  ]);
  assert.match(JSON.stringify(b.pages.at(-1)), /renamed/);

  const refreshed = b.pages.at(-1);
  const pagesBeforeRevoke = b.pages.length;
  pageButtons(refreshed).find((button) => button.label === "Revoke renamed").onPress();
  await waitFor(() => b.pages.length === pagesBeforeRevoke + 1);
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], undefined);
  assert.deepEqual(b.keysUpdates.at(-1), [{ name: "key-2", verifier: sha512Hex(raw2) }]);
  b.unload();
});

test("workflow pages: closing the naming page goes back to the API keys page", async () => {
  const b = await loaded();
  b.schema.generate_key.onPress();
  await waitFor(() => b.pages.length === 1);
  assert.match(b.pages.at(-1).title, /Shown Once/);

  // Cancel closes the naming page (returning to settings, which is under it).
  const pagesAfterCancel = b.pages.length;
  pageButtons(b.pages.at(-1)).find((button) => button.label === "Cancel").onPress();
  assert.equal(b.pages.length, pagesAfterCancel);
  assert.equal(b.closedPages, 1);

  // Show API Keys opens the keys page.
  b.schema.show_keys.onPress();
  await waitFor(() => b.pages.at(-1)?.title === "sunbird-mcp API Keys");
  const keysPage = b.pages.at(-1);

  // Generate from the keys page opens the naming page; cancel returns to a fresh keys page.
  pageButtons(keysPage).find((button) => button.label === "Generate API Key").onPress();
  await waitFor(() => /Shown Once/.test(b.pages.at(-1)?.title ?? ""));
  const pagesBeforeCancel = b.pages.length;
  pageButtons(b.pages.at(-1)).find((button) => button.label === "Cancel").onPress();
  assert.equal(b.pages.length, pagesBeforeCancel + 1);
  assert.equal(b.pages.at(-1).title, "sunbird-mcp API Keys");
  b.unload();
});

test("a rename to an existing key name is refused on the API keys panel", async () => {
  const b = await loaded();
  await generateKey(b);
  await generateKey(b);

  b.schema.show_keys.onPress();
  await waitFor(() => b.pages.at(-1)?.title === "sunbird-mcp API Keys");
  const keysPage = b.pages.at(-1);
  const select = keysPage.sections.find((section) => section.type === "select");
  const nameField = keysPage.sections.find(
    (section) => section.type === "field" && /new name/i.test(section.title),
  );
  select.onChange("key-2");
  nameField.onInput("KEY-1");
  pageButtons(keysPage).find((button) => button.label === "Rename Selected Key").onPress();
  await waitFor(() => b.logs.warn.some((line) => line.includes("already exists")));
  assert.deepEqual(
    b.storageData["sunbird-mcp-keys-index"].map((entry) => entry.name),
    ["key-1", "key-2"],
  );
  b.unload();
});

test("without a system keychain the verifier falls back to plugin storage and still verifies", async () => {
  const b = await loaded({ secretsWorks: false });
  assert.match(b.logs.warn.join("\n"), /system keychain unavailable/);
  await generateKey(b);
  const raw = b.copied[0];
  const verifier = sha512Hex(raw);
  assert.equal(b.storageData["sunbird-mcp-key-key-1"], verifier);
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], undefined);
  assert.deepEqual(b.keysUpdates.at(-1), [{ name: "key-1", verifier }]);
  assert.doesNotMatch(JSON.stringify(b.storageData), new RegExp(raw));
  b.unload();
});

test("key generation uses 32 random bytes, a valid secret name, and stores no key material in the index", async () => {
  const b = await loaded({
    randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index),
  });
  await generateKey(b);

  const raw = b.copied[0];
  const expected = `sbmcp_${Buffer.from([...Array(32).keys()]).toString("hex")}`;
  assert.equal(raw, expected);
  assert.deepEqual(b.randomCalls, [32]);

  const index = b.storageData["sunbird-mcp-keys-index"];
  assert.equal(Array.isArray(index), true);
  assert.deepEqual(Object.keys(index[0]).sort(), ["createdAt", "name", "slug"]);
  assert.equal(index[0].name, "key-1");
  assert.equal(index[0].slug, "key-1");
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], sha512Hex(expected));
  assert.doesNotMatch(JSON.stringify(index), new RegExp(raw));

  for (const call of b.secretCalls) {
    assert.match(call.name, /^[A-Za-z0-9_-]{1,64}$/);
  }
  b.unload();
});

test("Unicode names are kept, long names are capped at 64 characters and duplicates are refused", async () => {
  const b = await loaded();
  const openModalAndName = async (name) => {
    const page = b.pages.at(-1);
    const field = page.sections.find(
      (section) => section.type === "field" && section.title === "API Key Name",
    );
    field.onInput(name);
    const pagesBefore = b.pages.length;
    pageButtons(page).find((button) => button.label === "Save Key").onPress();
    await waitFor(() => b.pages.length === pagesBefore + 1);
  };

  b.schema.generate_key.onPress();
  await waitFor(() => b.pages.length === 1);
  await openModalAndName("ключ 🔑");
  assert.equal(b.storageData["sunbird-mcp-keys-index"][0].name, "ключ 🔑");
  assert.match(b.pages.at(-1).title, /ключ 🔑/);

  b.schema.generate_key.onPress();
  await waitFor(() => b.pages.length === 3);
  const longName = "é".repeat(100);
  await openModalAndName(longName);
  const index = b.storageData["sunbird-mcp-keys-index"];
  assert.equal(index.length, 2);
  assert.equal(Array.from(index[1].name).length, 64);
  assert.notEqual(index[0].slug, index[1].slug);
  assert.match(index[1].slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(index[1].slug.length <= 48);

  // Saving a new key under the existing Unicode name is refused rather than silently duplicated.
  const pagesBeforeDuplicate = b.pages.length;
  b.schema.generate_key.onPress();
  await waitFor(() => b.pages.length === pagesBeforeDuplicate + 1);
  const page = b.pages.at(-1);
  const field = page.sections.find(
    (section) => section.type === "field" && section.title === "API Key Name",
  );
  field.onInput("ключ 🔑");
  const warningsBefore = b.logs.warn.length;
  pageButtons(page).find((button) => button.label === "Save Key").onPress();
  await waitFor(() => b.logs.warn.length > warningsBefore);
  assert.match(b.logs.warn.join("\n"), /already exists/);
  assert.equal(b.storageData["sunbird-mcp-keys-index"].length, 2);

  for (const raw of b.copied) {
    assert.doesNotMatch(JSON.stringify(b.storageData), new RegExp(raw));
    assert.doesNotMatch(JSON.stringify(b.secretsData), new RegExp(raw));
  }
  b.unload();
});

test("keys persist across a reload, in the keychain or migrated from plugin storage", async () => {
  const b1 = await loaded();
  await generateKey(b1);
  const raw1 = b1.copied[0];
  const verifier1 = sha512Hex(raw1);
  assert.equal(b1.secretsData["sunbird-mcp-key-key-1"], verifier1);
  b1.unload();

  const b2 = makeBridge({
    storage: structuredClone(b1.storageData),
    secrets: structuredClone(b1.secretsData),
  });
  load(b2);
  await waitFor(() => b2.startConfig !== null);
  await settle();
  assert.deepEqual(b2.startConfig.keys, [{ name: "key-1", verifier: verifier1 }]);
  assert.doesNotMatch(JSON.stringify(b2.storageData), new RegExp(raw1));
  assert.doesNotMatch(JSON.stringify(b2.secretsData), new RegExp(raw1));
  b2.unload();

  const b3 = await loaded({ secretsWorks: false });
  await generateKey(b3);
  const raw3 = b3.copied[0];
  const verifier3 = sha512Hex(raw3);
  assert.equal(b3.storageData["sunbird-mcp-key-key-1"], verifier3);
  b3.unload();

  const b4 = makeBridge({
    storage: structuredClone(b3.storageData),
    secrets: structuredClone(b3.secretsData),
  });
  load(b4);
  await waitFor(() => b4.startConfig !== null);
  await settle();
  assert.deepEqual(b4.startConfig.keys, [{ name: "key-1", verifier: verifier3 }]);
  assert.equal(b4.secretsData["sunbird-mcp-key-key-1"], verifier3);
  assert.equal(b4.storageData["sunbird-mcp-key-key-1"], undefined);
  assert.doesNotMatch(JSON.stringify(b4.secretsData), new RegExp(raw3));
  b4.unload();
});

test("a raw key stored by an older build becomes a one-time verifier on load", async () => {
  const raw = `sbmcp_${"ab".repeat(32)}`;
  const b = makeBridge({
    storage: {
      "sunbird-mcp-keys-index": [
        { name: "old", slug: "old", createdAt: "2026-01-01T00:00:00.000Z" },
      ],
    },
    secrets: { "sunbird-mcp-key-old": raw },
  });
  load(b);
  await waitFor(() => b.startConfig !== null);
  await settle();
  const verifier = sha512Hex(raw);
  assert.deepEqual(b.startConfig.keys, [{ name: "old", verifier }]);
  assert.equal(b.secretsData["sunbird-mcp-key-old"], verifier);
  assert.equal(b.storageData["sunbird-mcp-key-old"], undefined);
  assert.doesNotMatch(JSON.stringify(b.secretsData), new RegExp(raw));
  assert.match(
    allLogs(b),
    /migrated API key "old" to a one-time verifier; the raw key was discarded/,
  );
  assert.doesNotMatch(allLogs(b), new RegExp(raw));
  b.unload();
});

test("a keychain write failure mid-generation falls back to plugin storage and stores only a verifier", async () => {
  const b = await loaded();
  b.secretsWorks = false;
  await generateKey(b);
  await settle();

  const raw = b.copied[0];
  const verifier = sha512Hex(raw);
  assert.equal(b.storageData["sunbird-mcp-key-key-1"], verifier);
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], undefined);
  assert.match(
    b.logs.warn.join("\n"),
    /system keychain write failed; using plugin storage: no system keychain/,
  );
  assert.match(
    b.logs.info.join("\n"),
    /shown once, only its verifier is stored \(plugin storage\)/,
  );
  assert.deepEqual(b.keysUpdates.at(-1), [{ name: "key-1", verifier }]);
  b.unload();
});

test("a keychain error during generation is logged without the raw key and generation still succeeds", async () => {
  const b = await loaded();
  b.phoenix.secrets.set = async (_name, value) => {
    throw new Error(`refused ${value}`);
  };
  await generateKey(b);
  const raw = b.copied[0];
  const verifier = sha512Hex(raw);
  assert.equal(b.storageData["sunbird-mcp-key-key-1"], verifier);
  const logs = allLogs(b);
  assert.doesNotMatch(logs, new RegExp(raw));
  assert.match(logs, /system keychain write failed; using plugin storage: refused/);
  b.unload();
});

test("with phoenix.native unavailable a key can still be generated and shown once", async () => {
  const b = makeBridge({ native: false });
  load(b);
  await settle();
  await generateKey(b);
  await settle();
  const raw = b.copied[0];
  assert.match(raw, /^sbmcp_[0-9a-f]{64}$/);
  assert.match(b.logs.error.join("\n"), /phoenix\.native is unavailable/);
  assert.equal(b.keysUpdates.length, 0);
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], sha512Hex(raw));
  assert.match(JSON.stringify(b.pages.at(-1)), new RegExp(raw));
  b.unload?.();
});

test("a keychain read failure during load falls back to plugin storage and migrates the raw key", async () => {
  const raw = `sbmcp_${"ab".repeat(32)}`;
  const b = makeBridge({
    storage: {
      "sunbird-mcp-keys-index": [
        { name: "hermes", slug: "hermes", createdAt: "2026-01-01T00:00:00.000Z" },
      ],
      "sunbird-mcp-key-hermes": raw,
    },
  });
  const originalGet = b.phoenix.secrets.get;
  b.phoenix.secrets.get = async (name) => {
    if (name === "sunbird-mcp-key-hermes") throw new Error("keychain locked");
    return originalGet(name);
  };
  load(b);
  await waitFor(() => b.startConfig !== null);
  await settle();

  const verifier = sha512Hex(raw);
  assert.deepEqual(b.startConfig.keys, [{ name: "hermes", verifier }]);
  assert.match(
    b.logs.warn.join("\n"),
    /system keychain read failed; using plugin storage: keychain locked/,
  );
  assert.equal(b.storageData["sunbird-mcp-key-hermes"], verifier);
  assert.doesNotMatch(JSON.stringify(b.storageData), new RegExp(raw));
  b.unload();
});

test("a missing phoenix.secrets object falls back to plugin storage with a warning", async () => {
  const b = makeBridge();
  delete b.phoenix.secrets;
  load(b);
  await waitFor(() => b.startConfig !== null);
  await settle();
  assert.match(b.logs.warn.join("\n"), /system keychain unavailable/);
  await generateKey(b);
  const raw = b.copied[0];
  assert.equal(b.storageData["sunbird-mcp-key-key-1"], sha512Hex(raw));
  assert.deepEqual(b.keysUpdates.at(-1), [{ name: "key-1", verifier: sha512Hex(raw) }]);
  b.unload();
});

test("key generation works without TextEncoder/TextDecoder, as in Sunbird's QuickJS", async () => {
  const saved = { TextEncoder: globalThis.TextEncoder, TextDecoder: globalThis.TextDecoder };
  globalThis.TextEncoder = undefined;
  globalThis.TextDecoder = undefined;
  try {
    const b = await loaded();
    await generateKey(b);
    const raw = b.copied[0];
    assert.match(raw, /^sbmcp_[0-9a-f]{64}$/);
    assert.deepEqual(b.keysUpdates.at(-1), [{ name: "key-1", verifier: sha512Hex(raw) }]);
    assert.equal(b.secretsData["sunbird-mcp-key-key-1"], sha512Hex(raw));
    b.unload();
  } finally {
    globalThis.TextEncoder = saved.TextEncoder;
    globalThis.TextDecoder = saved.TextDecoder;
  }
});

test("missing phoenix.randomBytes refuses to generate a weak key", async () => {
  const b = makeBridge();
  delete b.phoenix.randomBytes;
  load(b);
  await waitFor(() => b.startConfig !== null);
  await settle();
  b.schema.generate_key.onPress();
  await waitFor(() => b.logs.error.some((line) => line.includes("randomBytes is unavailable")));
  assert.equal(b.keysUpdates.length, 0);
  assert.equal(b.copied.length, 0);
  assert.equal(b.pages.length, 0);
  assert.equal(b.storageData["sunbird-mcp-keys-index"], undefined);
  assert.doesNotMatch([...b.logs.warn, ...b.logs.error].join("\n"), /sbmcp_/);
  b.unload();
});

test("successive key generation produces distinct names, slugs and keys", async () => {
  let nextByte = 0;
  const b = await loaded({
    randomBytes: (length) => new Uint8Array(length).fill(nextByte++),
  });
  await generateKey(b);
  await generateKey(b);
  await settle();

  const index = b.storageData["sunbird-mcp-keys-index"];
  assert.equal(index.length, 2);
  assert.deepEqual(
    index.map((entry) => entry.name),
    ["key-1", "key-2"],
  );
  assert.deepEqual(
    index.map((entry) => entry.slug),
    ["key-1", "key-2"],
  );
  assert.equal(new Set(b.copied).size, 2);
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], sha512Hex(b.copied[0]));
  assert.equal(b.secretsData["sunbird-mcp-key-key-2"], sha512Hex(b.copied[1]));
  assert.deepEqual(
    b.keysUpdates.at(-1).map((key) => key.name),
    ["key-1", "key-2"],
  );
  b.unload();
});

test("revoking the last key pushes an empty verifier list and refreshes the page", async () => {
  const b = await loaded();
  await generateKey(b);
  b.schema.show_keys.onPress();
  await waitFor(() => b.pages.at(-1)?.title === "sunbird-mcp API Keys");
  const page = b.pages.at(-1);

  const revoke = pageButtons(page).find((button) => button.label === "Revoke key-1");
  const pagesBeforeRevoke = b.pages.length;
  revoke.onPress();
  await waitFor(() => b.pages.length === pagesBeforeRevoke + 1);
  await settle();

  assert.deepEqual(b.keysUpdates.at(-1), []);
  assert.deepEqual(b.storageData["sunbird-mcp-keys-index"], []);
  assert.equal(b.secretsData["sunbird-mcp-key-key-1"], undefined);
  assert.match(JSON.stringify(b.pages.at(-1)), /No API keys yet/);
  assert.match(b.logs.info.join("\n"), /revoked API key "key-1"/);
  b.unload();
});

test("only SHA-512 verifiers cross into native calls and no raw key appears in any log", async () => {
  const b = await loaded();
  await generateKey(b);
  await settle();
  const raw = b.copied[0];
  const verifier = sha512Hex(raw);

  const nativePayloads = [
    ...b.calls.map((call) => call.arg ?? ""),
    ...b.nativeLoads.map((load) => JSON.stringify(load)),
  ].join("\n");
  assert.doesNotMatch(nativePayloads, new RegExp(raw));
  assert.match(nativePayloads, new RegExp(verifier));

  for (const call of b.calls) {
    if (call.name !== "sunbird_mcp_start" && call.name !== "sunbird_mcp_set_keys") continue;
    const keys = JSON.parse(call.arg).keys;
    for (const key of keys) {
      assert.deepEqual(Object.keys(key).sort(), ["name", "verifier"]);
      assert.match(key.verifier, /^[0-9a-f]{128}$/);
    }
  }
  const allLogsText = allLogs(b);
  assert.doesNotMatch(allLogsText, new RegExp(raw));
  b.unload();
});

test("clipboard unavailable warns, still shows the key once, and never logs it", async () => {
  const b = await loaded({
    clipboard: false,
    randomBytes: (length) => new Uint8Array(length).fill(0xab),
  });
  const raw = `sbmcp_${"ab".repeat(32)}`;
  b.schema.generate_key.onPress();
  await waitFor(() => b.pages.length === 1);
  await settle();

  assert.equal(b.copied.length, 0);
  assert.match(
    b.logs.warn.join("\n"),
    /clipboard is unavailable; could not copy API key "key-1"/,
  );
  assert.equal(b.logs.error.length, 0);
  assert.match(JSON.stringify(b.pages[0]), new RegExp(raw));
  assert.doesNotMatch(allLogs(b), new RegExp(raw));

  b.schema.show_keys.onPress();
  await waitFor(() => b.pages.length === 2);
  assert.doesNotMatch(JSON.stringify(b.pages.at(-1)), new RegExp(raw));
  b.unload();
});

test("malformed index entries are ignored instead of being read as keys", async () => {
  const raw = `sbmcp_${"cd".repeat(32)}`;
  const b = makeBridge({
    storage: {
      "sunbird-mcp-keys-index": [
        { name: "ok", slug: "ok", createdAt: "2026-01-01T00:00:00.000Z" },
        { name: "bad", slug: "../escape", createdAt: "2026-01-01T00:00:00.000Z" },
        { name: "x".repeat(65), slug: "long-name", createdAt: "2026-01-01T00:00:00.000Z" },
        { name: "line\nbreak", slug: "control", createdAt: "2026-01-01T00:00:00.000Z" },
      ],
      "sunbird-mcp-key-ok": raw,
    },
  });
  load(b);
  await waitFor(() => b.startConfig !== null);
  await settle();
  assert.deepEqual(b.startConfig.keys, [{ name: "ok", verifier: sha512Hex(raw) }]);
  assert.equal(b.secretCalls.some((call) => call.name.includes("escape")), false);
  await generateKey(b);
  assert.deepEqual(
    b.storageData["sunbird-mcp-keys-index"].map((entry) => entry.name),
    ["ok", "key-1"],
  );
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

test("eval returns expression values and statement completion values, and needs an IIFE for return", async () => {
  const b = await loaded();
  const results = await runOps(b, [
    { op: "eval", args: { code: "phoenix.platform" } },
    {
      op: "eval",
      args: {
        code: "(() => { const keys = Object.keys(phoenix.discord); return keys; })()",
      },
    },
    { op: "eval", args: { code: "const x = 6; const y = 7; x * y" } },
    { op: "eval", args: { code: "return 1" } },
  ]);
  assert.deepEqual(results.map((r) => r.ok), [true, true, true, false]);
  assert.equal(results[0].value, "linux");
  assert.deepEqual(results[1].value, [
    "request",
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "me",
    "voice",
    "authorize",
  ]);
  assert.equal(results[2].value, 42);
  assert.match(results[3].error, /return/i);
  b.unload();
});

test("scalar results keep their JSON types without double encoding", async () => {
  const b = await loaded();
  const results = await runOps(b, [
    { tool: "phoenix", args: { path: "platform", args: [] } },
    { tool: "themes", args: { path: "themes.supported", args: [] } },
  ]);
  assert.deepEqual(results.map((r) => r.ok), [true, true]);
  assert.equal(typeof results[0].value, "string");
  assert.equal(results[0].value, "linux");
  assert.equal(typeof results[1].value, "boolean");
  assert.equal(results[1].value, true);

  const posted = b.calls
    .filter((call) => call.name === "sunbird_mcp_result")
    .map((call) => {
      const reply = JSON.parse(call.arg);
      return reply.value;
    });
  assert.deepEqual(posted.slice(0, 2), ["linux", true]);

  const raw = b.calls
    .filter((call) => call.name === "sunbird_mcp_result")
    .slice(0, 2)
    .map((call) => call.arg);
  assert.match(raw[0], /"value":"linux"/);
  assert.match(raw[1], /"value":true/);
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
  assert.throws(() => mod.base64Decode("AA=A"), /invalid base64/);
  assert.throws(() => mod.base64Decode("A==="), /invalid base64/);
  assert.deepEqual(
    [...mod.decodeByteMarkers({ a: { $bytes_base64: "aGk=" } }).a],
    [104, 105],
  );
  assert.deepEqual(
    mod.encodeValue({ f: () => {}, u: undefined, bytes: new Uint8Array([1, 2]) }),
    { f: true, u: null, bytes: { $bytes_base64: "AQI=" } },
  );
});

async function runOps(b, ops) {
  const start = b.results.length;
  ops.forEach((op, index) => {
    b.ops.push({
      id: op.id ?? `op-${start}-${index}`,
      tool: op.tool ?? "test",
      op: op.op ?? "call",
      args: op.args,
    });
  });
  await waitFor(() => b.results.length === start + ops.length);
  return b.results.slice(start);
}

test("storage.keys hides the plugin's reserved key index", async () => {
  const b = await loaded();
  await generateKey(b, "hermes");
  b.storageData["user-key"] = { a: 1 };
  const results = await runOps(b, [
    { tool: "storage", args: { path: "storage.keys", args: [] } },
    { tool: "storage", args: { path: "storage.get", args: ["user-key"] } },
  ]);
  assert.deepEqual(
    results.map((result) => result.ok),
    [true, true],
  );
  assert.deepEqual(results[0].value, ["user-key"]);
  assert.deepEqual(results[1].value, { a: 1 });
  b.unload();
});

test("gateway list returns the sorted dispatch names and dispatch/enqueue reach phoenix", async () => {
  const b = await loaded();
  const results = await runOps(b, [
    { tool: "gateway", args: { path: "gateway.list", args: [] } },
    { tool: "gateway", args: { path: "dispatch", args: ["ready", { v: 1 }] } },
    { tool: "gateway", args: { path: "enqueue", args: ["messageCreate", { id: "m1" }] } },
  ]);
  assert.deepEqual(
    results.map((result) => result.ok),
    [true, true, true],
  );
  assert.deepEqual(results[0].value, ["messageCreate", "ready", "userUpdate"]);
  assert.equal(b.dispatchCalls[0].sig, b.phoenix.gateway.ready);
  assert.deepEqual(b.dispatchCalls[0].payload, { v: 1 });
  assert.equal(b.enqueueCalls[0].sig, b.phoenix.gateway.messageCreate);
  assert.deepEqual(b.enqueueCalls[0].payload, { id: "m1" });

  const unknown = await runOps(b, [
    { tool: "gateway", args: { path: "dispatch", args: ["nope", {}] } },
  ]);
  assert.equal(unknown[0].ok, false);
  assert.match(unknown[0].error, /unknown gateway signal: nope/);
  b.unload();
});

test("every mirrored method path calls the matching phoenix member", async () => {
  const b = await loaded();
  const meCallsBefore = b.meCalls;
  const ops = [
    {
      tool: "discord",
      args: { path: "discord.authorize", args: [{ clientId: "1", redirectUri: "https://x" }] },
    },
    { tool: "discord", args: { path: "discord.me", args: [] } },
    { tool: "discord", args: { path: "discord.voice", args: ["toggleMute"] } },
    { tool: "discord", args: { path: "discord.request", args: ["/users/@me"] } },
    {
      tool: "discord",
      args: { path: "discord.get", args: ["/channels/1", { headers: { A: "b" } }] },
    },
    { tool: "discord", args: { path: "discord.delete", args: ["/x"] } },
    { tool: "discord", args: { path: "discord.post", args: ["/c", { content: "hi" }] } },
    {
      tool: "discord",
      args: { path: "discord.put", args: ["/c", "text", { headers: { H: "1" } }] },
    },
    {
      tool: "discord",
      args: { path: "discord.patch", args: ["/c", null, { method: "PATCH" }] },
    },
    { tool: "ui", args: { path: "ui.root", args: [] } },
    { tool: "ui", args: { path: "ui.node", args: [2] } },
    { tool: "ui", args: { path: "ui.find", args: [{ kind: "text" }] } },
    { tool: "ui", args: { path: "ui.findDown", args: [1, "a", 2] } },
    {
      tool: "ui",
      args: { path: "ui.dispatch", args: [2, "press", { x: 1 }] },
    },
    {
      tool: "ui",
      args: { path: "ui.patchProps", args: ["m", { text: "x" }, { once: true }] },
    },
    { tool: "ui", args: { path: "ui.update", args: [2, { text: "x" }] } },
    { tool: "ui", args: { path: "ui.tree", args: [null, 1] } },
    {
      tool: "messages",
      args: {
        path: "messages.addLocal",
        args: ["c", "hi", { author: "A" }],
      },
    },
    {
      tool: "messages",
      args: {
        path: "messages.updateLocal",
        args: [{ id: "m", channel_id: "c" }],
      },
    },
    {
      tool: "messages",
      args: { path: "messages.deleteLocal", args: ["c", "m"] },
    },
    {
      tool: "gateway",
      args: { path: "dispatch", args: ["ready", { v: 1 }] },
    },
    {
      tool: "gateway",
      args: { path: "enqueue", args: ["ready", { v: 2 }] },
    },
    { tool: "commands", args: { path: "commands.list", args: [] } },
    { tool: "settings", args: { path: "settings.requestRestart", args: [] } },
    { tool: "settings", args: { path: "settings.cancelRestart", args: [] } },
    { tool: "storage", args: { path: "storage.set", args: ["k", { a: 1 }] } },
    { tool: "storage", args: { path: "storage.get", args: ["k"] } },
    { tool: "storage", args: { path: "storage.keys", args: [] } },
    { tool: "storage", args: { path: "storage.delete", args: ["k"] } },
    { tool: "secrets", args: { path: "secrets.set", args: ["n", "v"] } },
    { tool: "secrets", args: { path: "secrets.get", args: ["n"] } },
    { tool: "secrets", args: { path: "secrets.delete", args: ["n"] } },
    {
      tool: "stores",
      args: { path: "stores.sql", args: ["select ?", "a", 1] },
    },
    { tool: "themes", args: { path: "themes.supported", args: [] } },
    { tool: "themes", args: { path: "themes.list", args: [] } },
    { tool: "themes", args: { path: "themes.apply", args: ["dark"] } },
    { tool: "themes", args: { path: "themes.setCss", args: ["a{}"] } },
    { tool: "themes", args: { path: "themes.reload", args: [] } },
    { tool: "themes", args: { path: "themes.quickCss", args: [] } },
    { tool: "themes", args: { path: "themes.clear", args: [] } },
    { tool: "themes", args: { path: "themes.openThemesDir", args: [] } },
    { tool: "themes", args: { path: "themes.params", args: ["dark"] } },
    {
      tool: "themes",
      args: { path: "themes.setParam", args: ["dark", "accent", "#fff"] },
    },
    { tool: "spotify", args: { path: "spotify.keepPlayingInVoice", args: [] } },
    {
      tool: "spotify",
      args: { path: "spotify.keepActivityWhenIdle", args: [] },
    },
    { tool: "spotify", args: { path: "spotify.freeListenAlong", args: [] } },
    { tool: "fonts", args: { path: "fonts.supported", args: [] } },
    { tool: "fonts", args: { path: "fonts.list", args: [] } },
    {
      tool: "fonts",
      args: { path: "fonts.set", args: [{ main: "A" }] },
    },
    { tool: "fonts", args: { path: "fonts.clear", args: [] } },
    {
      tool: "files",
      args: { path: "files.saveAs", args: ["a.txt", "hi"] },
    },
    {
      tool: "files",
      args: {
        path: "files.saveAs",
        args: ["a.bin", { $bytes_base64: Buffer.from([0, 1]).toString("base64") }],
      },
    },
    {
      tool: "native",
      args: { path: "native.load", args: ["https://x/y.so", "ab".repeat(32)] },
    },
    { tool: "native", args: { path: "native.call", args: [7, "f", "{}"] } },
    { tool: "native", args: { path: "native.call", args: [7, "g"] } },
    {
      tool: "bridge",
      args: { path: "bridge.invoke", args: [1, 2, { a: 1 }, "raw"] },
    },
    { tool: "log", args: { path: "log.debug", args: ["LOG-DEBUG-MARKER"] } },
    { tool: "log", args: { path: "log.info", args: ["LOG-INFO-MARKER"] } },
    { tool: "log", args: { path: "log.warn", args: ["LOG-WARN-MARKER"] } },
    { tool: "log", args: { path: "log.error", args: ["LOG-ERROR-MARKER"] } },
    { tool: "phoenix", args: { path: "platform", args: [] } },
    { tool: "phoenix", args: { path: "here", args: [] } },
    { tool: "phoenix", args: { path: "randomBytes", args: [4] } },
    { tool: "phoenix", args: { path: "sleep", args: [5] } },
    {
      tool: "fetch",
      args: {
        path: "fetch",
        args: ["https://example.com", { method: "POST", body: "x" }],
      },
    },
    { tool: "eval", op: "eval", args: { code: "1 + 1" } },
  ];

  const results = await runOps(b, ops);
  const failures = results.filter((result) => !result.ok);
  assert.deepEqual(failures, []);

  assert.deepEqual(b.authorizeCalls, [{ clientId: "1", redirectUri: "https://x" }]);
  assert.equal(b.meCalls, meCallsBefore + 1);
  assert.deepEqual(b.voiceActions, ["toggleMute"]);
  assert.deepEqual(
    b.http.map((entry) => entry.method),
    ["request", "get", "delete", "post", "put", "patch"],
  );
  assert.deepEqual(b.http[2], { method: "delete", path: "/x", init: undefined });
  assert.deepEqual(b.http[5].init, { method: "PATCH" });
  const namedUiCalls = b.uiCalls.filter(
    (entry) => entry.method !== "node" && entry.method !== "root",
  );
  assert.deepEqual(namedUiCalls, [
    { method: "find", args: [{ kind: "text" }] },
    { method: "findDown", args: [1, "a", 2] },
    { method: "dispatch", args: [2, "press", { x: 1 }] },
    { method: "patchProps", args: ["m", { text: "x" }, { once: true }] },
    { method: "update", args: [2, { text: "x" }] },
  ]);
  assert.equal(b.dispatchCalls[0].sig, b.phoenix.gateway.ready);
  assert.deepEqual(b.dispatchCalls[0].payload, { v: 1 });
  assert.equal(b.enqueueCalls[0].sig, b.phoenix.gateway.ready);
  assert.deepEqual(b.enqueueCalls[0].payload, { v: 2 });
  assert.deepEqual(b.localMessages, [
    { channelId: "c", content: "hi", options: { author: "A" } },
  ]);
  assert.deepEqual(b.updateLocalCalls, [{ id: "m", channel_id: "c" }]);
  assert.deepEqual(b.deleteLocalCalls, [{ channelId: "c", id: "m" }]);
  assert.equal(b.commandListCalls, 1);
  assert.deepEqual(
    b.settingsCalls.map((entry) => entry.method),
    ["requestRestart", "cancelRestart"],
  );
  assert.equal(b.storageData.k, undefined);
  assert.equal(b.secretsData.n, undefined);
  assert.deepEqual(b.storesCalls, [{ query: "select ?", args: ["a", 1] }]);
  assert.deepEqual(
    b.themeCalls.map((entry) => entry.method),
    [
      "supported",
      "list",
      "apply",
      "setCss",
      "reload",
      "quickCss",
      "clear",
      "openThemesDir",
      "params",
      "setParam",
    ],
  );
  assert.deepEqual(b.themeCalls.at(-1), {
    method: "setParam",
    args: ["dark", "accent", "#fff"],
  });
  assert.deepEqual(
    b.spotifyCalls.map((entry) => entry.method),
    ["keepPlayingInVoice", "keepActivityWhenIdle", "freeListenAlong"],
  );
  assert.deepEqual(
    b.fontCalls.map((entry) => entry.method),
    ["supported", "list", "set", "clear"],
  );
  assert.deepEqual(b.fontCalls[2], { method: "set", args: [{ main: "A" }] });
  assert.equal(b.savedFiles.length, 2);
  assert.ok(b.savedFiles[1].data instanceof Uint8Array);
  assert.equal(b.nativeLoads.length, 2);
  assert.deepEqual(b.nativeToolCalls, [
    { id: 7, name: "f", arg: "{}" },
    { id: 7, name: "g", arg: undefined },
  ]);
  assert.deepEqual(b.bridgeCalls, [[1, 2, { a: 1 }, "raw"]]);
  assert.ok(b.logs.debug.some((line) => line.includes("LOG-DEBUG-MARKER")));
  assert.ok(b.logs.info.some((line) => line.includes("LOG-INFO-MARKER")));
  assert.ok(b.logs.warn.some((line) => line.includes("LOG-WARN-MARKER")));
  assert.ok(b.logs.error.some((line) => line.includes("LOG-ERROR-MARKER")));
  assert.equal(b.hereCalls, 1);
  assert.ok(b.sleepCalls.includes(5));
  assert.equal(b.fetchCalls.length, 1);
  assert.deepEqual(results[results.length - 1], {
    id: results[results.length - 1].id,
    ok: true,
    value: 2,
  });
  const platform = results[ops.findIndex((op) => op.args.path === "platform")];
  assert.equal(platform.value, "linux");
  const random = results[ops.findIndex((op) => op.args.path === "randomBytes")];
  assert.deepEqual(random.value, {
    $bytes_base64: Buffer.from([0xab, 0xab, 0xab, 0xab]).toString("base64"),
  });
  const storageGet = results[ops.findIndex((op) => op.args.path === "storage.get")];
  assert.deepEqual(storageGet.value, { a: 1 });
  const sealed = results[ops.findIndex((op) => op.args.path === "secrets.get")];
  assert.equal(sealed.value, "v");
  const spotify = results[ops.findIndex((op) => op.args.path === "spotify.keepPlayingInVoice")];
  assert.equal(spotify.value, true);
  b.unload();
});

test("FetchResponse modes handle JSON, text, empty and base64 bodies", async () => {
  const b = await loaded();
  const results = await runOps(b, [
    { args: { path: "discord.get", args: ["/channels/1"] } },
    {
      args: { path: "discord.get", args: ["/channels/1"], response: "json" },
    },
    {
      args: { path: "discord.get", args: ["/raw-text"] },
    },
    {
      args: { path: "discord.get", args: ["/raw-text"], response: "text" },
    },
    {
      args: { path: "discord.get", args: ["/empty"] },
    },
    {
      args: { path: "discord.get", args: ["/channels/1"], response: "base64" },
    },
    { args: { path: "fetch", args: ["https://example.com"] } },
    {
      args: { path: "fetch", args: ["https://example.com/raw-text"], response: "text" },
    },
    {
      args: { path: "fetch", args: ["https://example.com/empty"] },
    },
    {
      args: { path: "fetch", args: ["https://example.com"], response: "base64" },
    },
  ]);
  assert.ok(results.every((result) => result.ok));
  assert.deepEqual(results[0].value, {
    status: 200,
    ok: true,
    body: { id: "u1", username: "tester" },
  });
  assert.deepEqual(results[1].value, results[0].value);
  assert.deepEqual(results[2].value, { status: 200, ok: true, body: "plain text" });
  assert.deepEqual(results[3].value, { status: 200, ok: true, text: "plain text" });
  assert.deepEqual(results[4].value, { status: 204, ok: true, body: null });
  assert.equal(
    results[5].value.bytes_base64,
    Buffer.from('{"id":"u1","username":"tester"}').toString("base64"),
  );
  assert.deepEqual(results[6].value, { status: 200, ok: true, body: { ok: true } });
  assert.deepEqual(results[7].value, { status: 200, ok: true, text: "plain text" });
  assert.deepEqual(results[8].value, { status: 204, ok: true, body: null });
  assert.equal(
    results[9].value.bytes_base64,
    Buffer.from('{"ok":true}').toString("base64"),
  );
  b.unload();
});

test("byte markers decode recursively and value encoding handles functions and undefined", async () => {
  const b = await loaded();
  const hi = Buffer.from("hi").toString("base64");
  const bin = Buffer.from([0, 1]).toString("base64");
  const results = await runOps(b, [
    {
      args: {
        path: "discord.post",
        args: [
          "/c",
          {
            nested: { $bytes_base64: hi },
            list: [{ $bytes_base64: bin }, "text"],
          },
          { headers: { A: "b" } },
        ],
      },
    },
    {
      op: "eval",
      args: {
        code: "({ bytes: phoenix.randomBytes(2), fn: () => {}, nothing: undefined, bad: Infinity, list: [undefined, () => {}] })",
      },
    },
    {
      op: "eval",
      args: {
        code: "phoenix.ui.update(2, { text: 'x' })",
      },
    },
  ]);
  assert.ok(results.every((result) => result.ok), JSON.stringify(results));
  const body = b.http[0].body;
  assert.ok(body.nested instanceof Uint8Array);
  assert.deepEqual([...body.nested], [104, 105]);
  assert.ok(body.list[0] instanceof Uint8Array);
  assert.deepEqual([...body.list[0]], [0, 1]);
  assert.equal(body.list[1], "text");
  assert.deepEqual(results[1].value, {
    bytes: { $bytes_base64: Buffer.from([0xab, 0xab]).toString("base64") },
    fn: true,
    nothing: null,
    bad: null,
    list: [null, true],
  });
  assert.equal(results[2].value, null);
  b.unload();
});

test("ui.tree handles from, depth, cap and missing nodes", async () => {
  const b = await loaded();
  const results = await runOps(b, [
    { args: { path: "ui.tree", args: [3, 1] } },
    { args: { path: "ui.tree", args: [null, 100] } },
    { args: { path: "ui.tree", args: [999, 2] } },
  ]);
  assert.ok(results.every((result) => result.ok));
  assert.deepEqual(results[0].value.map((node) => node.id), [3, 4]);
  assert.deepEqual(results[1].value.map((node) => node.id), [1, 2, 3, 4]);
  assert.deepEqual(results[2].value, []);
  b.unload();
});

test("bad ops become plugin errors without crashing the loop", async () => {
  const b = await loaded();
  const results = await runOps(b, [
    { args: { path: "nope.missing", args: [] } },
    { args: { path: "phoenix.notAThing", args: [] } },
    { args: { path: "phoenix.ui.setParam", args: [] }, tool: "phoenix" },
    { args: { path: "phoenix.storage.get", args: "not-an-array" } },
    {
      args: {
        path: "phoenix.storage.set",
        args: ["k", { $bytes_base64: "!!!!" }],
      },
    },
    { op: "eval", args: { code: 1 } },
    { op: "nope", args: {} },
  ]);
  assert.deepEqual(
    results.map((result) => result.ok),
    [false, false, false, false, false, false, false],
  );
  assert.match(results[0].error, /phoenix\.nope\.missing is not available/);
  assert.match(results[1].error, /phoenix\.phoenix\.notAThing is not available/);
  assert.match(results[2].error, /phoenix\.phoenix\.ui\.setParam is not available/);
  assert.match(results[3].error, /Op args must be an array/);
  assert.match(results[4].error, /invalid base64/);
  assert.match(results[5].error, /code must be a string/);
  assert.match(results[6].error, /unknown op nope/);
  b.unload();
});
