// The Ops the plugin implements: one call into the `phoenix` JS API, or an eval.
// The bridge owns the Tool registry and validates every path before it builds an Op.
import { base64Encode, decodeByteMarkers, encodeValue } from "./bytes";

// `phoenix` must stay in scope for the eval'd code, and the bundle itself has it only as the
// Function("phoenix", code) parameter, so pass it in rather than relying on a global.
const evaluate = new Function("phoenix", "code", "return eval(code)") as (
  phoenix: Phoenix.Api,
  code: string,
) => unknown;

function bodyOf(res: Phoenix.FetchResponse): unknown {
  const text = res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function isFetchResponse(value: unknown): value is Phoenix.FetchResponse {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.status === "number" &&
    typeof record.ok === "boolean" &&
    typeof record.text === "function" &&
    typeof record.json === "function" &&
    typeof record.bytes === "function"
  );
}

function tree(from?: number | null, depth?: number): unknown[] {
  const root = from === undefined || from === null ? phoenix.ui.root() : from;
  // shortcut: depth defaults to 4 and caps at 10; use eval for the whole tree
  const max = Math.min(depth === undefined || depth === null ? 4 : depth, 10);
  const nodes: unknown[] = [];
  const walk = (id: number, level: number) => {
    const node = phoenix.ui.node(id);
    if (!node) return;
    const { id: nodeId, kind, accessibilityId, parent, children } = node;
    nodes.push({ id: nodeId, kind, accessibilityId, parent, children });
    if (level < max) for (const child of children) walk(child, level + 1);
  };
  if (root !== null && root !== undefined) walk(root, 0);
  return nodes;
}

function target(path: string): { owner: unknown; fn: (...args: any[]) => unknown } {
  if (path === "ui.tree") {
    return {
      owner: null,
      fn: (from?: number | null, depth?: number) => tree(from, depth),
    };
  }
  if (path === "gateway.list") {
    return {
      owner: null,
      fn: () => Object.keys(phoenix.gateway).sort(),
    };
  }
  if (path === "storage.keys") {
    return {
      owner: null,
      fn: () =>
        (phoenix.storage.keys() as string[]).filter((key) => !key.startsWith("sunbird-mcp-")),
    };
  }
  if (path === "dispatch" || path === "enqueue") {
    return {
      owner: null,
      fn: (sig: unknown, payload: unknown) => {
        if (typeof sig !== "string" || sig.length === 0) {
          throw new Error("gateway signal name must be a non-empty string");
        }
        const gateway = phoenix.gateway as Record<string, unknown>;
        const handle = gateway[sig];
        if (handle === undefined) {
          throw new Error(`unknown gateway signal: ${sig}`);
        }
        return (phoenix as unknown as Record<string, (handle: unknown, payload: unknown) => unknown>)[
          path
        ](handle, payload);
      },
    };
  }
  const parts = path.split(".");
  let owner: any = phoenix;
  for (let i = 0; i < parts.length - 1; i++) {
    owner = owner?.[parts[i]];
    if (owner === undefined || owner === null) {
      throw new Error(`phoenix.${path} is not available`);
    }
  }
  const fn = owner[parts[parts.length - 1]];
  if (typeof fn !== "function") {
    if (fn === undefined) {
      throw new Error(`phoenix.${path} is not available`);
    }
    // Some Api members are values, not functions (for example phoenix.platform).
    return { owner: null, fn: () => fn };
  }
  return { owner, fn };
}

async function call(path: string, rawArgs: unknown, responseMode?: unknown): Promise<unknown> {
  const raw = rawArgs ?? [];
  if (!Array.isArray(raw)) {
    throw new Error("Op args must be an array");
  }
  const args = decodeByteMarkers(raw);
  const { owner, fn } = target(path);
  const value = await fn.apply(owner, args as unknown[]);
  if (isFetchResponse(value)) {
    if (responseMode === "base64") {
      return { status: value.status, ok: value.ok, bytes_base64: base64Encode(value.bytes()) };
    }
    if (responseMode === "text") {
      return { status: value.status, ok: value.ok, text: value.text() };
    }
    return { status: value.status, ok: value.ok, body: bodyOf(value) };
  }
  return encodeValue(value);
}

export async function run(op: string, args: any): Promise<unknown> {
  switch (op) {
    case "call":
      return call(String(args.path), args.args, args.response);
    case "eval":
    case "discord_eval": // earlier name, kept for eval Ops queued across a plugin reload
      if (typeof args.code !== "string") {
        throw new Error("Op eval code must be a string");
      }
      return encodeValue(await evaluate(phoenix, args.code));
  }
  throw new Error(`unknown op ${op}`);
}
