// Loads the native MCP bridge inside Sunbird and runs the Op loop through phoenix.native.call.
// There is no separate bridge process and no plugin-to-bridge network secret.
import { errorText, verifiers } from "./keys";
import { run } from "./ops";

declare const __SUNBIRD_MCP_NATIVE_URL__: string;
declare const __SUNBIRD_MCP_NATIVE_SHA256__: string;

export const DEFAULT_BRIDGE_PORT = 8787;

let bridgePort = DEFAULT_BRIDGE_PORT;
let boundPort: number | null = null;
let boundUrl: string | null = null;
let userLabel: string | null = null;
let messageLimit: number | null = null;
let libraryId: number | null = null;
let running = false;
let starting = false;
let stopped = false;
let generation = 0;
let failures = 0;

/** Sets the port the native bridge binds; 0 asks the OS for an ephemeral port. Returns null if invalid. */
export function setBridgePort(port: number): number | null {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    phoenix.log.warn(
      `sunbird-mcp: ignoring invalid bridge port ${String(port)}; keeping ${bridgePort}`,
    );
    return null;
  }
  bridgePort = port;
  return bridgePort;
}

type NativeReply = { ok?: boolean; error?: string; [key: string]: unknown };

function callNative(name: string, arg?: string): NativeReply | null {
  if (libraryId === null) throw new Error("the native bridge is not loaded");
  const native = phoenix.native;
  if (!native) throw new Error("phoenix.native is unavailable");
  // Sunbird's `Opt<String>` rejects an explicit `undefined`; omit the argument when absent.
  const raw = arg === undefined ? native.call(libraryId, name) : native.call(libraryId, name, arg);
  if (typeof raw !== "string" || raw.length === 0) return null;
  return JSON.parse(raw) as NativeReply;
}

const sleep = (ms: number): Promise<void> =>
  typeof phoenix.sleep === "function" ? phoenix.sleep(ms) : Promise.resolve();

function brief(value: unknown, limit = 200): string {
  const text = typeof value === "string" ? value : String(value);
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function fail(reason: string): boolean {
  failures += 1;
  if (failures >= 3) {
    phoenix.log.error(
      `sunbird-mcp: native bridge loop stopped after 3 failures (${reason}); reload the plugin or press Restart bridge`,
    );
    return true;
  }
  phoenix.log.warn(`sunbird-mcp: native bridge failure ${failures}/3 (${reason})`);
  return false;
}

interface OpReply {
  id: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}

async function execute(op: any): Promise<OpReply> {
  const path = typeof op.args?.path === "string" ? ` ${op.args.path}` : "";
  phoenix.log.info(`sunbird-mcp: op ${op.tool} ${op.op}${path}`);
  const reply: OpReply = await run(op.op, op.args).then(
    (value) => ({ id: op.id, ok: true, value }),
    (err) => ({ id: op.id, ok: false, error: errorText(err) }),
  );
  if (reply.ok) {
    let size = 0;
    try {
      size = JSON.stringify(reply.value)?.length ?? 0;
    } catch {
      size = 0;
    }
    phoenix.log.info(`sunbird-mcp: ok ${op.tool} ${size} B`);
  } else {
    phoenix.log.warn(`sunbird-mcp: err ${op.tool}: ${brief(reply.error)}`);
  }
  return reply;
}

async function loop(myGeneration: number): Promise<void> {
  while (!stopped && running && myGeneration === generation && libraryId !== null) {
    let op: any;
    try {
      op = callNative("sunbird_mcp_next");
    } catch (err) {
      if (fail(errorText(err))) break;
      await sleep(250);
      continue;
    }
    if (!op || typeof op !== "object" || typeof op.id !== "string") {
      await sleep(20);
      continue;
    }
    failures = 0;
    const reply = await execute(op);
    try {
      const posted = callNative("sunbird_mcp_result", JSON.stringify(reply));
      if (!posted || posted.ok !== true) {
        throw new Error(posted?.error ?? "the native bridge refused the result");
      }
    } catch (err) {
      phoenix.log.warn(
        `sunbird-mcp: could not deliver the result for ${op.id}: ${brief(errorText(err))}`,
      );
    }
  }
  if (myGeneration === generation) running = false;
}

export async function startBridge(): Promise<void> {
  if (stopped || running || starting) return;
  if (!phoenix.native) {
    phoenix.log.error(
      "sunbird-mcp: phoenix.native is unavailable; grant the native permission and accept Sunbird's prompt",
    );
    return;
  }
  starting = true;
  try {
    libraryId = await phoenix.native.load(
      __SUNBIRD_MCP_NATIVE_URL__,
      __SUNBIRD_MCP_NATIVE_SHA256__,
    );
    // The plugin can be unloaded while Sunbird waits for the native consent
    // prompt; do not start the server after that.
    if (stopped) {
      try {
        callNative("sunbird_mcp_stop");
      } catch {
        // Sunbird's unload path stops the native bridge as well.
      }
      libraryId = null;
      return;
    }
    const reply = callNative(
      "sunbird_mcp_start",
      JSON.stringify({ port: bridgePort, keys: verifiers() }),
    );
    if (!reply || reply.ok !== true) {
      throw new Error(reply?.error ?? "the native bridge did not start");
    }
    running = true;
    failures = 0;
    boundPort = typeof reply.port === "number" ? reply.port : bridgePort;
    boundUrl =
      typeof reply.url === "string" ? reply.url : `http://127.0.0.1:${boundPort}/mcp`;
    if (bridgePort === 0) {
      phoenix.log.warn(
        `sunbird-mcp: ephemeral bridge port ${boundPort}; MCP clients must be pointed at ${boundUrl} after every restart`,
      );
    }
    const myGeneration = ++generation;
    phoenix.log.info(`sunbird-mcp: native bridge listening on ${boundUrl}`);
    void loop(myGeneration);
    void updateBridgeUser();
  } catch (err) {
    libraryId = null;
    running = false;
    boundPort = null;
    boundUrl = null;
    phoenix.log.error(`sunbird-mcp: could not start the native bridge: ${brief(errorText(err))}`);
  } finally {
    starting = false;
  }
}

/**
 * Reads the signed-in user from Discord's cache and pushes their Nitro status to the bridge, so
 * the MCP initialize instructions can state the 2,000/4,000-character message limit.
 */
export async function updateBridgeUser(): Promise<boolean> {
  if (libraryId === null || !running) return false;
  try {
    const me = await phoenix.discord.me();
    if (!me) {
      phoenix.log.warn(
        "sunbird-mcp: discord.me() returned null; the message length limit will use the 2,000/4,000 default",
      );
      return false;
    }
    const premiumType = Number(me.premium_type ?? 0) || 0;
    const payload = {
      id: String(me.id ?? ""),
      username: String(me.username ?? ""),
      global_name: me.global_name ?? null,
      premium_type: premiumType,
    };
    const reply = callNative("sunbird_mcp_set_user", JSON.stringify(payload));
    if (!reply || reply.ok !== true) {
      throw new Error(reply?.error ?? "the native bridge refused the user info");
    }
    const limit = Number(reply.max_message_length) || (premiumType > 0 ? 4000 : 2000);
    userLabel = String(me.global_name || me.username || "unknown");
    messageLimit = limit;
    phoenix.log.info(
      `sunbird-mcp: signed in as ${userLabel} (${premiumType > 0 ? "Nitro" : "no Nitro"}, message limit ${limit} characters)`,
    );
    return true;
  } catch (err) {
    phoenix.log.warn(`sunbird-mcp: could not report the signed-in user: ${brief(errorText(err))}`);
    return false;
  }
}

/** Pushes the current API-key verifiers to the running native bridge. */
export function updateBridgeKeys(): void {
  if (libraryId === null || !running) return;
  try {
    const reply = callNative("sunbird_mcp_set_keys", JSON.stringify({ keys: verifiers() }));
    if (!reply || reply.ok !== true) {
      throw new Error(reply?.error ?? "the native bridge refused the key list");
    }
  } catch (err) {
    phoenix.log.warn(`sunbird-mcp: could not update API key verifiers: ${brief(errorText(err))}`);
  }
}

export function stopBridge(): void {
  stopped = true;
  running = false;
  generation++;
  boundPort = null;
  boundUrl = null;
  userLabel = null;
  messageLimit = null;
  if (libraryId !== null) {
    try {
      callNative("sunbird_mcp_stop");
    } catch {
      // Sunbird calls sunbird_native_unload after the plugin unloads; it stops the server too.
    }
  }
}

export function bridgeStatus(): {
  running: boolean;
  port: number;
  requestedPort: number;
  url: string;
  user: string | null;
  messageLimit: number | null;
  library: number | null;
  keys: number;
} {
  return {
    running,
    port: boundPort ?? bridgePort,
    requestedPort: bridgePort,
    url: boundUrl ?? `http://127.0.0.1:${bridgePort}/mcp`,
    user: userLabel,
    messageLimit,
    library: libraryId,
    keys: verifiers().length,
  };
}

/** Stops the loopback server (if any) and starts it again on the same port. */
export async function restartBridge(): Promise<void> {
  phoenix.log.info("sunbird-mcp: restarting the native bridge");
  stopped = true;
  generation++;
  running = false;
  if (libraryId !== null) {
    try {
      callNative("sunbird_mcp_stop");
    } catch {
      // ignore: start will bind or report the error
    }
  }
  stopped = false;
  await startBridge();
}
