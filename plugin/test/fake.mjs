// A fake `phoenix` in the shape reference/phoenix.d.ts gives it. The artifact is only ever
// loaded as Function("phoenix", source), and its native bridge is faked in-process.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const source = readFileSync(join(here, "..", "sunbird-mcp.js"), "utf8");

export function reply(status, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    text: () => text,
    json: () => JSON.parse(text),
    bytes: () => new Uint8Array(Buffer.from(text, "utf8")),
  };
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
    closedPages: 0,
    http: [],
    fetchCalls: [],
    voiceActions: [],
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
    call(id, name, arg) {
      b.calls.push({ id, name, arg });
      switch (name) {
        case "sunbird_mcp_start": {
          const config = parse(arg);
          b.startConfig = config;
          b.running = true;
          return JSON.stringify({
            ok: true,
            port: config.port ?? 8787,
            url: `http://127.0.0.1:${config.port ?? 8787}/mcp`,
            keys: (config.keys ?? []).length,
          });
        }
        case "sunbird_mcp_set_keys": {
          const config = parse(arg);
          b.keysUpdates.push(config.keys ?? []);
          return JSON.stringify({ ok: true, count: (config.keys ?? []).length });
        }
        case "sunbird_mcp_stop":
          b.running = false;
          return JSON.stringify({ ok: true });
        case "sunbird_mcp_status":
          return JSON.stringify({
            ok: true,
            running: b.running,
            port: 8787,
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
      requestRestart() {},
      cancelRestart() {},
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
    sleep(_ms) {
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, 1);
        timer.unref?.();
      });
    },
    platform: "linux",
    here: () => ({ channelId: "c1", guildId: "g1", userId: "u1" }),
    ui: {
      find: () => [2],
      findDown: () => null,
      node: (id) => nodes[id] ?? null,
      root: () => 1,
      dispatch: () => true,
      patchProps: () => () => {},
      update: () => {},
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
    },
    discord: {
      request(path, init) {
        b.http.push({ method: "request", path, init });
        return Promise.resolve(reply(200, { id: "msg1" }));
      },
      get(path, init) {
        b.http.push({ method: "get", path, init });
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
        return Promise.resolve({ id: "u1", username: "tester" });
      },
      voice(action) {
        b.voiceActions.push(action);
        return Promise.resolve();
      },
      authorize() {
        return Promise.resolve("https://discord.com/oauth2/authorize");
      },
    },
    fetch(url, init) {
      b.fetchCalls.push({ url, init });
      return Promise.resolve(reply(200, { ok: true }));
    },
    messages: {
      addLocal(channelId, content, options) {
        b.localMessages.push({ channelId, content, options });
        return "local1";
      },
      updateLocal() {
        return true;
      },
      deleteLocal() {
        return true;
      },
    },
    gateway: {
      dispatch() {
        return true;
      },
      enqueue() {},
    },
    commands: {
      list() {
        return [];
      },
    },
    themes: {
      supported: () => true,
      list: () => [],
      apply() {},
      setCss: () => true,
      reload: () => true,
      quickCss: () => "",
      clear() {},
      openThemesDir() {},
      params: () => [],
      setParam() {},
    },
    spotify: {
      keepPlayingInVoice: () => () => {},
      keepActivityWhenIdle: () => () => {},
      freeListenAlong: () => () => {},
    },
    fonts: {
      supported: () => true,
      list: () => ["Inter"],
      set() {},
      clear() {},
    },
    files: {
      async saveAs(suggested, data) {
        b.savedFiles.push({ suggested, data });
        return suggested;
      },
    },
    bridge: {
      invoke() {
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
