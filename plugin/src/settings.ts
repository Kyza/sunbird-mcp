// Sunbird settings rows: generate/show API keys and allow workflows: key generation, renaming and
// revocation happen inside plugin pages so they stay visible above Sunbird's settings view. A raw
// key is shown exactly once, when it is generated; only its SHA-512 verifier is stored afterwards.
import { bridgeStatus, restartBridge, setBridgePort } from "./bridge";
import {
  errorText,
  keyringInUse,
  listKeys,
  loadKeys,
  prepareKey,
  redactSecrets,
  renameKey,
  revokeKey,
  saveKey,
  type GeneratedKey,
} from "./keys";

type ModalOptions = { title: string; sections: Phoenix.PageSection[] };
type ModalHandle = Phoenix.PageHandle;

let keysPanel: ModalHandle | null = null;
let namingPanel: ModalHandle | null = null;
let returnToKeys = false;
let renameTarget: string | null = null;
let renameTo = "";

function closeHandle(handle: ModalHandle | null): void {
  if (handle === null) return;
  try {
    handle.close();
  } catch {
    // the page may already be closed by the user
  }
}

function closeModals(): void {
  closeHandle(keysPanel);
  closeHandle(namingPanel);
  keysPanel = null;
  namingPanel = null;
}

function openModal(options: ModalOptions): ModalHandle {
  return phoenix.ui.openPage({ title: options.title, sections: options.sections });
}

function copyText(text: string, what: string): boolean {
  try {
    if (typeof phoenix.ui?.copy === "function") {
      phoenix.ui.copy(text);
      if (typeof phoenix.ui?.toast === "function") phoenix.ui.toast(`Copied ${what}.`);
      return true;
    }
    phoenix.log.warn(`sunbird-mcp: clipboard is unavailable; could not copy ${what}`);
  } catch (err) {
    phoenix.log.warn(`sunbird-mcp: could not copy ${what}: ${redactSecrets(errorText(err))}`);
  }
  return false;
}

function namingOptions(record: GeneratedKey, saved: boolean): ModalOptions {
  let pendingName = record.name;
  const notice = saved
    ? `This is the only time API key "${record.name}" will be shown. The plugin stores only its SHA-512 verifier, so the key cannot be recovered later.`
    : `This key has not been saved yet. Press Save Key to store its SHA-512 verifier, or Cancel to discard it.`;
  return {
    title: `API Key "${record.name}" (Shown Once)`,
    sections: [
      {
        type: "notice",
        variant: "danger",
        title: saved ? "Copy This API Key Now" : "Save Or Discard This API Key",
        text: notice,
      },
      { type: "code", title: record.name, text: record.key },
      ...(saved
        ? []
        : [
            {
              type: "field",
              title: "API Key Name",
              description: "Type a name for this key, then press Save Key.",
              value: record.name,
              onInput: (text: string) => {
                pendingName = text;
              },
            } as Phoenix.PageSection,
          ]),
      {
        type: "buttons",
        buttons: [
          ...(saved
            ? []
            : [
                {
                  label: "Save Key",
                  primary: true,
                  onPress: () => {
                    void saveGeneratedName(record, pendingName);
                  },
                },
              ]),
          {
            label: "Copy API Key Again",
            onPress: () => {
              if (copyText(record.key, `API key "${record.name}"`)) {
                phoenix.log.info(`sunbird-mcp: copied API key "${record.name}" to the clipboard`);
              }
            },
          },
          {
            label: saved ? "Done" : "Cancel",
            onPress: () => {
              closeHandle(namingPanel);
              namingPanel = null;
              if (returnToKeys) {
                returnToKeys = false;
                keysPanel = openModal(keysOptions());
              }
            },
          },
        ],
      },
    ],
  };
}

function openOneTimeKeyPage(
  record: GeneratedKey,
  reopenKeys = keysPanel !== null,
  saved = false,
): void {
  returnToKeys = reopenKeys;
  closeModals();
  namingPanel = openModal(namingOptions(record, saved));
}

async function saveGeneratedName(record: GeneratedKey, requested: string): Promise<void> {
  try {
    const reopenKeys = returnToKeys;
    const saved = await saveKey(record, requested);
    phoenix.log.info(
      `sunbird-mcp: saved API key "${saved.name}"; shown once, only its verifier is stored (${keyringInUse() ? "system keychain" : "plugin storage"})`,
    );
    openOneTimeKeyPage({ ...record, ...saved }, reopenKeys, true);
  } catch (err) {
    phoenix.log.warn(
      `sunbird-mcp: could not save the API key: ${redactSecrets(errorText(err))}`,
    );
  }
}

async function generateAndShow(): Promise<void> {
  try {
    const record = await prepareKey();
    if (copyText(record.key, `API key "${record.name}"`)) {
      phoenix.log.info(`sunbird-mcp: copied API key "${record.name}" to the clipboard`);
    }
    openOneTimeKeyPage(record, keysPanel !== null, false);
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
    refreshKeysPage();
  } catch (err) {
    phoenix.log.error(
      `sunbird-mcp: could not revoke the API key: ${redactSecrets(errorText(err))}`,
    );
  }
}

async function renameFromPage(): Promise<void> {
  try {
    if (renameTarget === null) throw new Error("no API key is selected");
    if (renameTo.trim() === "") throw new Error("type the new name first");
    const renamed = await renameKey(renameTarget, renameTo);
    phoenix.log.info(`sunbird-mcp: renamed API key to "${renamed.name}"`);
    refreshKeysPage();
  } catch (err) {
    phoenix.log.warn(
      `sunbird-mcp: could not rename the API key: ${redactSecrets(errorText(err))}`,
    );
  }
}

function keysOptions(): ModalOptions {
  const keys = listKeys();
  const status = bridgeStatus();
  renameTarget = keys[0]?.slug ?? null;
  renameTo = "";
  const limit = status.messageLimit ?? 0;
  const userLine = status.user
    ? `Signed in as ${status.user}; message limit: ${String(limit).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} characters (${limit > 2000 ? "Nitro" : "no Nitro"})`
    : "Signed-in user not reported yet; message limit is 2,000 characters without Nitro or 4,000 with Nitro";
  const sections: Phoenix.PageSection[] = [
    {
      type: "code",
      title: "Bridge Status",
      text: `${
        status.running
          ? `Running on ${status.url}`
          : `Not running (port ${status.requestedPort}; check Sunbird's log for the native bridge error)`
      }\n${userLine}\nAPI keys: ${keys.length} (${keyringInUse() ? "system keychain" : "plugin storage"})\nAPI keys are shown only once, when generated. They cannot be copied or recovered here.`,
    },
  ];
  if (keys.length === 0) {
    sections.push({
      type: "text",
      title: "API Keys",
      text: "No API keys yet. Generate one below.",
    });
  }
  for (const record of keys) {
    sections.push({
      type: "code",
      title: record.name,
      text: `Created ${record.createdAt}\nVerifier ${record.verifier.slice(0, 16)}…`,
    });
    sections.push({
      type: "buttons",
      buttons: [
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
  if (keys.length > 0) {
    sections.push({
      type: "select",
      title: "Rename API Key: Which One?",
      description: "Pick a key, type its new name below, then press Rename.",
      options: keys.map((record) => ({ label: record.name, value: record.slug })),
      value: keys[0].slug,
      onChange: (value: string) => {
        renameTarget = value;
      },
    });
    sections.push({
      type: "field",
      title: "Rename API Key: New Name",
      description: "Renaming changes only the label. The key itself and its verifier stay the same.",
      value: "",
      onInput: (text: string) => {
        renameTo = text;
      },
    });
    sections.push({
      type: "buttons",
      buttons: [
        {
          label: "Rename Selected Key",
          primary: true,
          onPress: () => {
            void renameFromPage();
          },
        },
      ],
    });
  }
  sections.push({
    type: "buttons",
    buttons: [
      {
        label: "Generate API Key",
        onPress: () => {
          void generateAndShow();
        },
      },
    ],
  });
  return { title: "sunbird-mcp API Keys", sections };
}

function refreshKeysPage(): void {
  if (keysPanel === null) return;
  closeHandle(keysPanel);
  keysPanel = openModal(keysOptions());
}

export async function openKeysPage(): Promise<void> {
  try {
    await loadKeys();
    closeModals();
    keysPanel = openModal(keysOptions());
  } catch (err) {
    phoenix.log.error(
      `sunbird-mcp: could not open the API key page: ${redactSecrets(errorText(err))}`,
    );
  }
}

export const settings = phoenix.settings.define({
  generate_key: {
    type: "button",
    title: "Generate API Key",
    description:
      "Generate an API key, copy it to the clipboard, and open the naming dialog. Nothing is stored until Save Key; Cancel discards it. The key is shown only once; only its SHA-512 verifier is stored.",
    onPress: () => {
      void generateAndShow();
    },
  },
  show_keys: {
    type: "button",
    title: "Show API Keys",
    description:
      "Open the API keys modal to generate, rename or revoke keys and show the bridge status. Keys cannot be shown or copied again.",
    onPress: () => {
      void openKeysPage();
    },
  },
  port: {
    type: "number",
    default: 8787,
    title: "Bridge Port",
    description:
      "The loopback port for /mcp and /health, from 0 to 65535. Use 0 for an ephemeral port; clients must then be pointed at the reported URL after every restart.",
    onChange: (value: number) => {
      const port = setBridgePort(Number(value));
      if (port === null) return;
      phoenix.log.info(
        port === 0
          ? "sunbird-mcp: bridge port set to 0 (ephemeral); restarting the native bridge"
          : `sunbird-mcp: bridge port set to ${port}; restarting the native bridge`,
      );
      void restartBridge().then(() => refreshKeysPage());
    },
  },
  restart_bridge: {
    type: "button",
    title: "Restart Bridge",
    description: "Restart the loopback MCP server on the configured port.",
    onPress: () => {
      void restartBridge().then(() => refreshKeysPage());
    },
  },
});
