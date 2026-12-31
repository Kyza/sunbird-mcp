// A fake `phoenix` in the shape reference/phoenix.d.ts gives it. The artifact is only ever
// loaded as Function("phoenix", source), and its native bridge is faked in-process.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const source = readFileSync(join(here, "..", "sunbird-mcp.js"), "utf8");

export function rawReply(status, text) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: () => text,
    json: () => JSON.parse(text),
    bytes: () => new Uint8Array(Buffer.from(text, "utf8")),
  };
}

export function reply(status, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return rawReply(status, text);
}

const nodes = {
  1: { id: 1, kind: "view", accessibilityId: "root", parent: null, children: [2, 3] },
  2: { id: 2, kind: "text", accessibilityId: "a", parent: 1, children: [] },
  3: { id: 3, kind: "view", accessibilityId: "b", parent: 1, children: [4] },
  4: { id: 4, kind: "text", accessibilityId: "c", parent: 3, children: [] },
};

export function makeBridge(options = {}) {
  const b = {
    secretsWorks: options.secretsWorks ?? true,
    libraryId: 7,
    nativeLoads: [],
    calls: [],
    startConfig: null,
    keysUpdates: [],
    ops: [],
    results: [],
    logs: { debug: [], info: [], warn: [], error: [] },
    randomCalls: [],
    secretCalls: [],
    copied: [],
    toasts: [],
    pages: [],
    openPanels: [],
    closedPages: 0,
    http: [],
    fetchCalls: [],
    voiceActions: [],
    authorizeCalls: [],
    meCalls: 0,
    userUpdates: [],
    premiumType: options.premiumType ?? 2,
    dispatchCalls: [],
    enqueueCalls: [],
    hereCalls: 0,
    sleepCalls: [],
    uiCalls: [],
    updateLocalCalls: [],
    deleteLocalCalls: [],
    settingsCalls: [],
    commandListCalls: 0,
    storesCalls: [],
    themeCalls: [],
    spotifyCalls: [],
    fontCalls: [],
    bridgeCalls: [],
    nativeToolCalls: [],
    savedFiles: [],
    localMessages: [],
    storageData: { ...(options.storage ?? {}) },
    secretsData: { ...(options.secrets ?? {}) },
    unload: null,
    running: false,
    schema: null,
    values: {},
  };

  b.storage = {
    get(key) {
      return b.storageData[key];
    },
    set(key, value) {
      b.storageData[key] = value;
    },
    delete(key) {
      delete b.storageData[key];
    },
    keys() {
      return Object.keys(b.storageData);
    },
  };

  const checkSecretName = (name) => {
    if (typeof name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      throw new Error(`invalid secret name: ${name}`);
    }
  };
  const checkSecretValue = (value) => {
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.includes("\0") ||
      Buffer.byteLength(value, "utf8") > 1024
    ) {
      throw new Error("invalid secret value");
    }
  };

  b.secrets = {
    async get(name) {
      b.secretCalls.push({ method: "get", name });
      checkSecretName(name);
      if (!b.secretsWorks) throw new Error("no system keychain");
      return b.secretsData[name] ?? null;
    },
    async set(name, value) {
      b.secretCalls.push({ method: "set", name });
      checkSecretName(name);
      checkSecretValue(value);
      if (!b.secretsWorks) throw new Error("no system keychain");
      b.secretsData[name] = value;
    },
    async delete(name) {
      b.secretCalls.push({ method: "delete", name });
      checkSecretName(name);
      if (!b.secretsWorks) throw new Error("no system keychain");
      delete b.secretsData[name];
    },
  };

  const parse = (arg) => (arg ? JSON.parse(arg) : {});
  const native = {
    async load(url, sha256) {
      b.nativeLoads.push({ url, sha256 });
      if (options.loadGate) await options.loadGate;
      return b.libraryId;
    },
    call(id, name, ...rest) {
      if (rest.length > 0 && rest[0] === undefined) {
        throw new Error("Error converting from js 'undefined' into type 'string'");
      }
      const arg = rest[0];
      b.calls.push({ id, name, arg });
      if (!name.startsWith("sunbird_mcp_")) {
        b.nativeToolCalls.push({ id, name, arg });
        return "native-answer";
      }
      switch (name) {
        case "sunbird_mcp_start": {
          const config = parse(arg);
          b.startConfig = config;
          if (config.port === 0) {
            b.ephemeralPort = (b.ephemeralPort ?? 40000) + 1;
          }
          const bound = config.port === 0 ? b.ephemeralPort : (config.port ?? 8787);
          b.boundPort = bound;
          b.running = true;
          return JSON.stringify({
            ok: true,
            port: bound,
            url: `http://127.0.0.1:${bound}/mcp`,
            keys: (config.keys ?? []).length,
          });
        }
        case "sunbird_mcp_set_keys": {
          const config = parse(arg);
          b.keysUpdates.push(config.keys ?? []);
          return JSON.stringify({ ok: true, count: (config.keys ?? []).length });
        }
        case "sunbird_mcp_set_user": {
          const user = parse(arg);
          b.userUpdates.push(user);
          return JSON.stringify({
            ok: true,
            max_message_length: (user.premium_type ?? 0) > 0 ? 4000 : 2000,
          });
        }
        case "sunbird_mcp_stop":
          b.running = false;
          return JSON.stringify({ ok: true });
        case "sunbird_mcp_status":
          return JSON.stringify({
            ok: true,
            running: b.running,
            port: b.boundPort ?? 8787,
            keys: (b.keysUpdates.at(-1) ?? b.startConfig?.keys ?? []).length,
          });
        case "sunbird_mcp_next":
          return JSON.stringify(b.ops.shift() ?? null);
        case "sunbird_mcp_result": {
          const result = parse(arg);
          b.results.push(result);
          b.onResult?.(result);
          return JSON.stringify({ ok: true });
        }
        default:
          throw new Error(`unknown native call ${name}`);
      }
    },
  };
  const record = (list, method) =>
    (...args) => {
      list.push({ method, args });
    };

  b.phoenix = {
    storage: b.storage,
    secrets: b.secrets,
    log: {
      debug: (...a) => b.logs.debug.push(a.map(String).join(" ")),
      info: (...a) => b.logs.info.push(a.map(String).join(" ")),
      warn: (...a) => b.logs.warn.push(a.map(String).join(" ")),
      error: (...a) => b.logs.error.push(a.map(String).join(" ")),
    },
    settings: {
      define(spec) {
        b.schema = spec;
        const live = {};
        for (const [key, setting] of Object.entries(spec)) {
          if (setting.type === "button") continue;
          b.values[key] = setting.default ?? "";
          Object.defineProperty(live, key, { get: () => b.values[key], enumerable: true });
        }
        return live;
      },
      requestRestart: record(b.settingsCalls, "requestRestart"),
      cancelRestart: record(b.settingsCalls, "cancelRestart"),
    },
    dispatch(sig, payload) {
      if (typeof sig !== "object" || sig === null) {
        throw new Error("expected a hook point from phoenix.gateway");
      }
      b.dispatchCalls.push({ sig, payload });
      return true;
    },
    enqueue(sig, payload) {
      if (typeof sig !== "object" || sig === null) {
        throw new Error("expected a hook point from phoenix.gateway");
      }
      b.enqueueCalls.push({ sig, payload });
    },
    onUnload(fn) {
      b.unload = fn;
    },
    native,
    randomBytes(length) {
      b.randomCalls.push(length);
      if (options.randomBytes) return options.randomBytes(length);
      return new Uint8Array(length).fill(0xab);
    },
    sleep(ms) {
      b.sleepCalls.push(ms);
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, 1);
        timer.unref?.();
      });
    },
    platform: "linux",
    here: () => {
      b.hereCalls += 1;
      return { channelId: "c1", guildId: "g1", userId: "u1" };
    },
    ui: {
      find: (match) => {
        b.uiCalls.push({ method: "find", args: [match] });
        return [2];
      },
      findDown: (root, match, maxDepth) => {
        b.uiCalls.push({ method: "findDown", args: [root, match, maxDepth] });
        return null;
      },
      node: (id) => {
        b.uiCalls.push({ method: "node", args: [id] });
        return nodes[id] ?? null;
      },
      root: () => {
        b.uiCalls.push({ method: "root", args: [] });
        return 1;
      },
      dispatch: (node, event, payload) => {
        b.uiCalls.push({ method: "dispatch", args: [node, event, payload] });
        return true;
      },
      patchProps: (match, patch, options) => {
        b.uiCalls.push({ method: "patchProps", args: [match, patch, options] });
        return () => {};
      },
      update: (node, props) => {
        b.uiCalls.push({ method: "update", args: [node, props] });
      },
      copy: (text) => b.copied.push(text),
      toast: (text) => b.toasts.push(text),
      openPage: (options) => {
        b.pages.push(options);
        return {
          close() {
            b.closedPages += 1;
          },
        };
      },
      showFloatingPanel: (options) => {
        b.pages.push(options);
        const panel = {
          title: options.title,
          update(next) {
            b.pages.push(next);
            panel.title = next.title;
            return true;
          },
          close() {
            b.closedPages += 1;
            const index = b.openPanels.indexOf(panel);
            if (index >= 0) b.openPanels.splice(index, 1);
            return true;
          },
        };
        b.openPanels.push(panel);
        return panel;
      },
    },
    discord: {
      request(path, init) {
        b.http.push({ method: "request", path, init });
        return Promise.resolve(reply(200, { id: "msg1" }));
      },
      get(path, init) {
        b.http.push({ method: "get", path, init });
        if (path === "/raw-text") return Promise.resolve(rawReply(200, "plain text"));
        if (path === "/empty") return Promise.resolve(rawReply(204, ""));
        return Promise.resolve(reply(200, { id: "u1", username: "tester" }));
      },
      post(path, body, init) {
        b.http.push({ method: "post", path, body, init });
        return Promise.resolve(reply(200, { id: "m1", channel_id: "c1" }));
      },
      put(path, body, init) {
        b.http.push({ method: "put", path, body, init });
        return Promise.resolve(reply(200, {}));
      },
      patch(path, body, init) {
        b.http.push({ method: "patch", path, body, init });
        return Promise.resolve(reply(200, {}));
      },
      delete(path, init) {
        b.http.push({ method: "delete", path, init });
        return Promise.resolve(reply(200, {}));
      },
      me() {
        b.meCalls += 1;
        return Promise.resolve({
          id: "u1",
          username: "tester",
          global_name: "Tester",
          premium_type: b.premiumType,
        });
      },
      voice(action) {
        b.voiceActions.push(action);
        return Promise.resolve();
      },
      authorize(options) {
        b.authorizeCalls.push(options);
        return Promise.resolve("https://discord.com/oauth2/authorize");
      },
    },
    fetch(url, init) {
      b.fetchCalls.push({ url, init });
      if (url === "https://example.com/raw-text") {
        return Promise.resolve(rawReply(200, "plain text"));
      }
      if (url === "https://example.com/empty") {
        return Promise.resolve(rawReply(204, ""));
      }
      return Promise.resolve(reply(200, { ok: true }));
    },
    messages: {
      addLocal(channelId, content, options) {
        b.localMessages.push({ channelId, content, options });
        return "local1";
      },
      updateLocal(message) {
        b.updateLocalCalls.push(message);
        return true;
      },
      deleteLocal(channelId, id) {
        b.deleteLocalCalls.push({ channelId, id });
        return true;
      },
    },
    gateway: (() => {
      const gateway = { messageCreate: {}, ready: {}, userUpdate: {} };
      // Sunbird keeps gateway.onSend non-enumerable, so Object.keys(phoenix.gateway)
      // lists only the dispatch names.
      Object.defineProperty(gateway, "onSend", {
        value: () => () => {},
        enumerable: false,
      });
      return gateway;
    })(),
    commands: {
      list() {
        b.commandListCalls += 1;
        return [{ name: "test", description: "Test", plugin: "sunbird-mcp" }];
      },
    },
    stores: {
      async sql(query, ...args) {
        b.storesCalls.push({ query, args });
        return [{ n: 1 }];
      },
    },
    themes: {
      supported: () => {
        b.themeCalls.push({ method: "supported", args: [] });
        return true;
      },
      list: () => {
        b.themeCalls.push({ method: "list", args: [] });
        return [];
      },
      apply: (...args) => {
        b.themeCalls.push({ method: "apply", args });
      },
      setCss: (...args) => {
        b.themeCalls.push({ method: "setCss", args });
        return true;
      },
      reload: () => {
        b.themeCalls.push({ method: "reload", args: [] });
        return true;
      },
      quickCss: () => {
        b.themeCalls.push({ method: "quickCss", args: [] });
        return "";
      },
      clear: () => {
        b.themeCalls.push({ method: "clear", args: [] });
      },
      openThemesDir: () => {
        b.themeCalls.push({ method: "openThemesDir", args: [] });
      },
      params: (...args) => {
        b.themeCalls.push({ method: "params", args });
        return [];
      },
      setParam: (...args) => {
        b.themeCalls.push({ method: "setParam", args });
      },
    },
    spotify: {
      keepPlayingInVoice: () => {
        b.spotifyCalls.push({ method: "keepPlayingInVoice", args: [] });
        return () => {};
      },
      keepActivityWhenIdle: () => {
        b.spotifyCalls.push({ method: "keepActivityWhenIdle", args: [] });
        return () => {};
      },
      freeListenAlong: () => {
        b.spotifyCalls.push({ method: "freeListenAlong", args: [] });
        return () => {};
      },
    },
    fonts: {
      supported: () => {
        b.fontCalls.push({ method: "supported", args: [] });
        return true;
      },
      list: () => {
        b.fontCalls.push({ method: "list", args: [] });
        return ["Inter"];
      },
      set: (...args) => {
        b.fontCalls.push({ method: "set", args });
      },
      clear: () => {
        b.fontCalls.push({ method: "clear", args: [] });
      },
    },
    files: {
      async saveAs(suggested, data) {
        b.savedFiles.push({ suggested, data });
        return suggested;
      },
    },
    bridge: {
      invoke(...args) {
        b.bridgeCalls.push(args);
        return false;
      },
    },
  };

  if (options.native === false) delete b.phoenix.native;
  if (options.clipboard === false) delete b.phoenix.ui.copy;

  return b;
}

// Exactly the host's load path: `phoenix` is a parameter, so a bundle that needs a global fails here.
export function load(b) {
  new Function("phoenix", source)(b.phoenix);
}

export async function settle() {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
}

export async function waitFor(check, timeoutMs = 2000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out waiting for condition");
}
