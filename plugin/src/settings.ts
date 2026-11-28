import { report, start } from "./chain";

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

const spec: Record<string, Phoenix.SettingSpec> = {
  secret: {
    type: "secret",
    title: "Bridge secret",
    description: "Printed by the bridge on first run, ~/.config/sunbird-mcp/secret",
    onChange: () => report(),
  },
  reconnect: {
    type: "button",
    title: "Reconnect",
    description: "Restart the chain after it stopped; resets the failure count",
    onPress: () => start(),
  },
};
for (const key of KEYS) {
  spec[key] = { type: "switch", title: SWITCHES[key], default: false, onChange: () => report() };
}

export const settings = phoenix.settings.define(spec);

export const secretValue = (): string => String(settings.secret ?? "").trim();

export const enabledSwitches = (): string[] => KEYS.filter((key) => settings[key] === true);
