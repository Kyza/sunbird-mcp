// The chain: next -> exec -> result -> next, held open by the /next request. No timers exist in the
// host, so a dead chain stays dead until someone presses Reconnect.
import { run } from "./ops";
import { bridgeSecret, isUnlocked, switchEnabled } from "./policy";
import { enabledSwitches } from "./settings";

const BRIDGE = "http://127.0.0.1:8787";

type Op = { id?: string; tool?: string; switch?: string; op?: string; args?: any };
type Reply = { id?: string; ok: boolean; value?: unknown; error?: string };

let unloaded = false; // set by onUnload: nothing may arm again after it
let stopped = false; // set by onUnload and Lock: an in-flight /next must not re-arm after it
let busy = false; // one chain at a time
let failures = 0; // consecutive failures, cleared by any answer

const errText = (err: unknown) => String((err as Error)?.message || err);

// One bounded line per direction, so the plugin's own log shows every Op and answer without dumping a
// message body or a whole Discord object into the ring.
const brief = (value: unknown, limit = 240): string => {
  let text: string;
  if (typeof value === "string") {
    text = value; // an error message or a body, not a JSON fragment to be quoted
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

const size = (value: unknown): number => {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
};

// Advisory only: the same set rides on every /next, so a failed report is not a chain failure.
// Lock passes the outgoing secret explicitly, since the policy is already gone by then.
export async function report(
  switches: string[] = enabledSwitches(),
  secret: string = bridgeSecret(),
): Promise<void> {
  if (!secret) return;
  try {
    await phoenix.fetch(`${BRIDGE}/switches`, {
      method: "POST",
      headers: { "X-Bridge-Secret": secret },
      body: { switches },
    });
  } catch (err) {
    phoenix.log.warn(`sunbird-mcp: could not report switches: ${errText(err)}`);
  }
}

// Returns whether the chain should stop.
function fail(reason: string): boolean {
  failures += 1;
  if (failures >= 3) {
    phoenix.log.error(`sunbird-mcp: chain stopped after 3 failures (${reason}); press Reconnect`);
    return true;
  }
  phoenix.log.warn(`sunbird-mcp: chain failure ${failures}/3 (${reason})`);
  return false;
}

function send(body: Reply): Promise<Phoenix.FetchResponse> {
  return phoenix.fetch(`${BRIDGE}/result`, {
    method: "POST",
    headers: { "X-Bridge-Secret": bridgeSecret() },
    body,
  });
}

async function handle(cmd: Op): Promise<void> {
  const { id, tool, switch: sw, op } = cmd;
  const args = cmd.args ?? {};
  phoenix.log.info(`sunbird-mcp: op ${tool} (${sw}) ${op} ${brief(args)}`);
  // deny by default: a locked policy, an unknown switch or a missing one reads as no
  const reply: Reply = switchEnabled(sw)
    ? await run(op as string, args).then(
          (value) => ({ id, ok: true, value }),
          (err) => ({ id, ok: false, error: errText(err) }),
        )
      : { id, ok: false, error: `tool ${tool} is switched off in the Sunbird plugin settings (switch: ${sw})` };
  if (reply.ok) phoenix.log.info(`sunbird-mcp: ok ${tool} ${size(reply.value)} B`);
  else phoenix.log.warn(`sunbird-mcp: err ${tool}: ${brief(reply.error, 200)}`);
  await send(reply); // throws only when the bridge is gone; the loop counts that
}

async function loop(): Promise<void> {
  if (busy || stopped) return;
  busy = true;
  try {
    await report();
    while (!stopped) {
      const secret = bridgeSecret();
      if (!secret) {
        if (fail("no bridge secret set; paste it in the plugin settings")) return;
        continue;
      }
      let res: Phoenix.FetchResponse;
      try {
        res = await phoenix.fetch(`${BRIDGE}/next?wait=10&switches=${enabledSwitches().join(",")}`, {
          headers: { "X-Bridge-Secret": secret },
        });
      } catch (err) {
        if (fail(errText(err))) return;
        continue;
      }
      if (res.status === 401) {
        phoenix.log.error(
          "sunbird-mcp: the bridge rejected the secret (401); stopped. Fix the secret, then press Reconnect",
        );
        return;
      }
      if (res.status !== 204 && !res.ok) {
        if (fail(`/next returned ${res.status}`)) return;
        continue;
      }
      failures = 0;
      if (res.status === 204) continue;
      let cmd: Op;
      try {
        cmd = res.json<Op>();
      } catch (err) {
        if (fail(`bad command: ${errText(err)}`)) return;
        continue;
      }
      try {
        await handle(cmd);
      } catch (err) {
        if (fail(`/result: ${errText(err)}`)) return;
      }
    }
  } finally {
    busy = false;
  }
}

// Arms (or re-arms) the chain: Unlock, the Reconnect button and plugin load.
export function start(): void {
  if (unloaded) return;
  if (!bridgeSecret()) {
    phoenix.log.info(
      isUnlocked()
        ? "sunbird-mcp: no bridge secret set; paste it in the plugin settings"
        : "sunbird-mcp: locked; enter the password and press Unlock",
    );
    return;
  }
  stopped = false;
  failures = 0;
  phoenix.log.info(`sunbird-mcp: chain armed (switches: ${enabledSwitches().join(",") || "none"})`);
  loop().catch((err) => phoenix.log.error(`sunbird-mcp: chain failed: ${errText(err)}`));
}

// Lock: the in-flight /next finishes its wait, then the loop sees `stopped` and exits.
export function stop(): void {
  stopped = true;
}

phoenix.onUnload(() => {
  unloaded = true;
  stopped = true;
});
