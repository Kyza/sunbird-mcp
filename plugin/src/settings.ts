// Sunbird settings rows: generate/copy/list/revoke API keys and restart the native bridge.
// The raw keys never leave the plugin except into the clipboard/user's view.
import { bridgeStatus, restartBridge } from "./bridge";
import {
  errorText,
  generateKey,
  keyringInUse,
  listKeys,
  loadKeys,
  maskKey,
  redactSecrets,
  revokeKey,
} from "./keys";

let openPage: Phoenix.PageHandle | null = null;

function closePage(): void {
  if (openPage) {
    try {
      openPage.close();
    } catch {
      // the page may already be closed by the user
    }
    openPage = null;
  }
}

function copyText(text: string, what: string): boolean {
  try {
    if (typeof phoenix.ui?.copy === "function") {
      phoenix.ui.copy(text);
      if (typeof phoenix.ui?.toast === "function") phoenix.ui.toast(`Copied ${what}`);
      return true;
    }
    phoenix.log.warn(`sunbird-mcp: clipboard is unavailable; could not copy ${what}`);
  } catch (err) {
    phoenix.log.warn(`sunbird-mcp: could not copy ${what}: ${redactSecrets(errorText(err))}`);
  }
  return false;
}

async function generateFromSettings(): Promise<void> {
  try {
    await loadKeys();
    const record = await generateKey(String(settings.key_name ?? ""));
    copyText(record.key, `API key "${record.name}"`);
    phoenix.log.info(
      `sunbird-mcp: generated API key "${record.name}" (${keyringInUse() ? "system keychain" : "plugin storage"})`,
    );
  } catch (err) {
    phoenix.log.error(
      `sunbird-mcp: could not generate an API key: ${redactSecrets(errorText(err))}`,
    );
  }
}

async function revokeFromPage(slug: string): Promise<void> {
  try {
    const name = await revokeKey(slug);
    if (name !== null) {
      phoenix.log.info(`sunbird-mcp: revoked API key "${name}"`);
    }
    await openKeysPage();
  } catch (err) {
    phoenix.log.error(
      `sunbird-mcp: could not revoke the API key: ${redactSecrets(errorText(err))}`,
    );
  }
}

async function generateFromPage(): Promise<void> {
  await generateFromSettings();
  await openKeysPage();
}

export async function openKeysPage(): Promise<void> {
  try {
    await loadKeys();
    closePage();
    const keys = listKeys();
    const status = bridgeStatus();
    const sections: Phoenix.PageSection[] = [
      {
        type: "code",
        title: "Bridge",
        text: `${
          status.running
            ? `running on http://127.0.0.1:${status.port}/mcp`
            : "not running (check Sunbird's log for the native bridge error)"
        }\nAPI keys: ${keys.length} (${keyringInUse() ? "system keychain" : "plugin storage"})`,
      },
    ];
    if (keys.length === 0) {
      sections.push({
        type: "text",
        title: "API keys",
        text: "No API keys yet. Generate one from the settings button or the button below.",
      });
    }
    for (const record of keys) {
      sections.push({
        type: "code",
        title: record.name,
        text: `${maskKey(record.key)}\ncreated ${record.createdAt}`,
      });
      sections.push({
        type: "buttons",
        buttons: [
          {
            label: `Copy ${record.name}`,
            primary: true,
            onPress: () => {
              if (copyText(record.key, `API key "${record.name}"`)) {
                phoenix.log.info(`sunbird-mcp: copied API key "${record.name}"`);
              }
            },
          },
          {
            label: `Revoke ${record.name}`,
            danger: true,
            onPress: () => {
              void revokeFromPage(record.slug);
            },
          },
        ],
      });
    }
    sections.push({
      type: "buttons",
      buttons: [
        {
          label: "Generate another key",
          onPress: () => {
            void generateFromPage();
          },
        },
      ],
    });
    openPage = phoenix.ui.openPage({ title: "sunbird-mcp API keys", sections });
  } catch (err) {
    phoenix.log.error(
      `sunbird-mcp: could not open the API key page: ${redactSecrets(errorText(err))}`,
    );
  }
}

export const settings = phoenix.settings.define({
  key_name: {
    type: "text",
    title: "New API key name",
    description: "Optional name for the next generated key; blank names it key-1, key-2, ...",
    default: "",
  },
  generate_key: {
    type: "button",
    title: "Generate API key",
    description:
      "Generate a named API key, store it in the system keychain when available, accept it on the bridge and copy it",
    onPress: () => {
      void generateFromSettings();
    },
  },
  show_keys: {
    type: "button",
    title: "Show API keys",
    description: "List stored keys with Copy and Revoke buttons, and show the bridge status",
    onPress: () => {
      void openKeysPage();
    },
  },
  restart_bridge: {
    type: "button",
    title: "Restart bridge",
    description: "Restart the loopback MCP server on port 8787",
    onPress: () => {
      void restartBridge();
    },
  },
});
