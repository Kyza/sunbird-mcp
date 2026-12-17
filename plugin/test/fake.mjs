// A fake `phoenix` in the shape reference/phoenix.d.ts gives it, and a fake bridge in the shape
// PROTOCOL.md gives it. The artifact is only ever loaded as Function("phoenix", source).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const source = readFileSync(join(here, "..", "sunbird-mcp.js"), "utf8");

export function reply(status, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, text: () => text, json: () => JSON.parse(text) };
}

const nodes = {
  1: { id: 1, kind: "view", accessibilityId: "root", parent: null, children: [2, 3] },
  2: { id: 2, kind: "text", accessibilityId: "a", parent: 1, children: [] },
  3: { id: 3, kind: "view", accessibilityId: "b", parent: 1, children: [4] },
  4: { id: 4, kind: "text", accessibilityId: "c", parent: 3, children: [] },
};

export function makeBridge({ pluginSecret = "s3cret", bridgeSecret = "s3cret", down = false } = {}) {
  const b = {
    bridgeSecret,
    values: {},
    schema: null,
    held: [], // one entry per /next still waiting on the test
    switches: [], // one body per POST /switches
    results: [], // one body per POST /result
    http: [], // one entry per phoenix.discord.request
    logs: { info: [], warn: [], error: [] },
    nextCount: 0,
    fail: 0, // answer the next N /next calls with 500
    unload: null,
  };

  const storage = {
    data: {},
    get(key) {
      return storage.data[key];
    },
    set(key, value) {
      storage.data[key] = value;
    },
    delete(key) {
      delete storage.data[key];
    },
    keys() {
      return Object.keys(storage.data);
    },
  };
  b.storage = storage;

  b.phoenix = {
    storage,
    log: { debug() {}, info: (...a) => b.logs.info.push(a.join(" ")), warn: (...a) => b.logs.warn.push(a.join(" ")), error: (...a) => b.logs.error.push(a.join(" ")) },
    settings: {
      define(spec) {
        b.schema = spec;
        const live = {};
        for (const [key, setting] of Object.entries(spec)) {
          if (setting.type === "button") continue;
          b.values[key] = key === "secret" ? pluginSecret : (setting.default ?? "");
          Object.defineProperty(live, key, { get: () => b.values[key], enumerable: true });
        }
        return live;
      },
    },
    onUnload(fn) {
      b.unload = fn;
    },
    discord: {
      request(path, init) {
        b.http.push({ path, init });
        return Promise.resolve(reply(200, { id: "msg1" }));
      },
    },
    ui: {
      find: () => [2],
      node: (id) => nodes[id] ?? null,
      root: () => 1,
      dispatch: () => true,
      patchProps: () => () => {},
    },
    fetch(url, init = {}) {
      // The KDF's yield: the host refuses the connection instantly, and only the await matters.
      if (url === "http://127.0.0.1:9/") return Promise.reject(new Error("connection refused"));
      if (down) return Promise.reject(new Error("bridge down"));
      const path = new URL(url).pathname;
      const sent = (init.headers || {})["X-Bridge-Secret"];
      if (path === "/switches") {
        b.switches.push(init.body);
        return Promise.resolve(reply(200, {}));
      }
      if (path === "/result") {
        b.results.push(init.body);
        return Promise.resolve(reply(200, {}));
      }
      b.nextCount += 1;
      if (sent !== b.bridgeSecret) return Promise.resolve(reply(401, {}));
      if (b.fail > 0) {
        b.fail -= 1;
        return Promise.resolve(reply(500, {}));
      }
      return new Promise((resolve) => b.held.push({ url, secret: sent, resolve }));
    },
  };
  return b;
}

// Exactly the host's load path: `phoenix` is a parameter, so a bundle that needs a global fails here.
export function load(b) {
  new Function("phoenix", source)(b.phoenix);
}

export async function settle() {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
}

export function nextHeld(b) {
  if (b.held.length !== 1) throw new Error(`expected exactly one held /next, got ${b.held.length}`);
  return b.held.shift();
}

export function lastResult(b) {
  if (b.results.length === 0) throw new Error("expected a /result POST");
  return b.results.at(-1);
}

export const op = (id, tool, sw, opName, args) => reply(200, { id, tool, switch: sw, op: opName, args });

// The host applies a setting's new value before it calls onChange; do the same.
export function setSetting(b, key, value) {
  b.values[key] = value;
  b.schema[key].onChange?.(value);
}

export function unlock(b, password = "pw") {
  b.values.password = password;
  b.schema.unlock.onPress();
}
