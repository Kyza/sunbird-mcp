import { report, start, stop } from "./chain";
import { bridgeSecret, hasPolicy, lock, resetPolicy, setSecret, setSwitch, switchEnabled, unlock } from "./policy";

// Switch key -> plain-English title. The Op names the switch it needs; the Tool list lives in the bridge.
const SWITCHES = {
  read_messages: "Read messages",
  read_channels: "List your channels",
  read_guilds: "List your servers",
  read_users: "Read users and members",
  send: "Send and reply to messages",
  edit: "Edit messages",
  delete: "Delete messages",
  react: "React to messages and mark channels read",
  presence: "Change your status and voice state (drives the UI)",
  eval: "DANGER: run arbitrary JavaScript as you, bypassing every other switch",
} as const;

const KEYS = Object.keys(SWITCHES) as (keyof typeof SWITCHES)[];

export const enabledSwitches = (): string[] => KEYS.filter((key) => switchEnabled(key));

const passwordValue = (): string => String(settings.password ?? "");

// The rows as they stand: what the first Unlock seals into a brand-new policy.
const rowPolicy = () => ({
  switches: Object.fromEntries(KEYS.map((key) => [key, settings[key] === true])),
  secret: String(settings.secret ?? "").trim(),
});

function pressUnlock(): void {
  const failure = unlock(passwordValue(), rowPolicy());
  if (failure !== null) {
    phoenix.log.warn(`sunbird-mcp: unlock refused (${failure})`);
    return;
  }
  phoenix.log.info(`sunbird-mcp: unlocked (switches: ${enabledSwitches().join(",") || "none"})`);
  report();
  start();
}

function pressLock(): void {
  const secret = bridgeSecret();
  lock();
  stop();
  phoenix.log.info("sunbird-mcp: locked");
  // Still authenticated for this one call: tell the bridge to hide every Tool until the
  // policy is unlocked again, or its last switch set would outlive the lock.
  if (secret) void report([], secret);
}

// The forgotten-password recovery: no confirm exists in the settings API, so the label itself
// says what is lost, and deleting an absent entry is harmless (pressing it twice changes nothing).
function pressReset(): void {
  const secret = bridgeSecret();
  resetPolicy();
  stop();
  phoenix.log.info(
    "sunbird-mcp: policy reset; the settings rows will be sealed anew on the next Unlock",
  );
  if (secret) void report([], secret);
}

const refuseLocked = (): void => {
  // Nothing sealed yet: the rows are the seed the first Unlock seals, so a change is not lost.
  if (!hasPolicy()) return;
  phoenix.log.warn("sunbird-mcp: the policy is locked; enter the password and press Unlock");
};

const spec: Record<string, Phoenix.SettingSpec> = {
  password: {
    type: "secret",
    title: "Password",
    description: "Unlocks the encrypted policy; every tool switch and the bridge secret live inside it",
  },
  unlock: {
    type: "button",
    title: "Unlock",
    description: "Decrypt the policy with the password; the first Unlock seals these rows as it",
    onPress: pressUnlock,
  },
  lock: {
    type: "button",
    title: "Lock",
    description: "Forget the policy and stop the chain",
    onPress: pressLock,
  },
  reset: {
    type: "button",
    title: "Reset Policy (Forgets Password)",
    description:
      "Deletes the sealed policy and stops the chain; the next Unlock seals these rows from scratch. Pressing it again is harmless",
    onPress: pressReset,
  },
  secret: {
    type: "secret",
    title: "Bridge secret",
    description:
      "Printed by the bridge on first run, ~/.config/sunbird-mcp/secret; only the sealed policy is read",
    onChange: (value) => {
      if (setSecret(value.trim())) report();
      else refuseLocked();
    },
  },
  reconnect: {
    type: "button",
    title: "Reconnect",
    description: "Restart the chain after it stopped; resets the failure count",
    onPress: () => start(),
  },
};
for (const key of KEYS) {
  spec[key] = {
    type: "switch",
    title: SWITCHES[key],
    default: false,
    onChange: (on) => {
      if (setSwitch(key, on)) report();
      else refuseLocked();
    },
  };
}

export const settings = phoenix.settings.define(spec);
