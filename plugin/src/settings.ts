import { report, start, stop } from "./chain";
import {
  bridgeSecret,
  changePassword,
  hasPolicy,
  lock,
  resetPolicy,
  setSecret,
  setSwitch,
  switchEnabled,
  unlock,
} from "./policy";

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

// The differences between the unlocked policy and the rows, in `policy->row` form, so a
// rolled-back envelope shows up as `eval off->on`; the secret is only ever named, never shown.
function rowDiffs(): string[] {
  const rows = rowPolicy();
  const diffs: string[] = [];
  for (const key of KEYS) {
    const row = rows.switches[key] ? "on" : "off";
    const sealed = switchEnabled(key) ? "on" : "off";
    if (row !== sealed) diffs.push(`${key} ${sealed}->${row}`);
  }
  if (rows.secret !== bridgeSecret()) diffs.push("secret differs");
  return diffs;
}

// The KDF yields to the host now, so the press returns a promise; the host ignores it, which is
// why a failure has to be logged here rather than thrown.
function pressUnlock(): Promise<void> {
  return unlock(passwordValue(), rowPolicy())
    .then((failure) => {
      if (failure !== null) {
        phoenix.log.warn(`sunbird-mcp: unlock refused (${failure})`);
        return;
      }
      const diffs = rowDiffs();
      if (diffs.length > 0) {
        phoenix.log.warn(
          `sunbird-mcp: policy differs from the settings rows (policy->row): ${diffs.join(", ")}`,
        );
      }
      phoenix.log.info(`sunbird-mcp: unlocked (switches: ${enabledSwitches().join(",") || "none"})`);
      report();
      start();
    })
    .catch((err: unknown) => {
      phoenix.log.error(`sunbird-mcp: unlock failed: ${String(err)}`);
    });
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

function pressChangePassword(): Promise<void> {
  return changePassword(String(settings.new_password ?? ""))
    .then((failure) => {
      if (failure !== null) {
        const why =
          failure === "locked"
            ? "the policy is locked; enter the password and press Unlock"
            : "the new password is empty";
        phoenix.log.warn(`sunbird-mcp: password change refused (${why})`);
        return;
      }
      phoenix.log.info("sunbird-mcp: password changed; the policy was re-sealed under a fresh salt");
    })
    .catch((err: unknown) => {
      phoenix.log.error(`sunbird-mcp: password change failed: ${String(err)}`);
    });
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
  new_password: {
    type: "secret",
    title: "New Password",
    description: "The password Change Password re-seals the policy under; it replaces the old one",
  },
  change_password: {
    type: "button",
    title: "Change Password",
    description: "Re-key the unlocked policy under New Password and a fresh salt",
    onPress: pressChangePassword,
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
