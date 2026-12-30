// Sunbird settings rows: generate/show API keys and allow workflows: key generation, renaming and
// revocation happen inside stacked floating panels (or openPage where floating panels are absent),
// so closing a workflow returns to the previous modal. A raw key is shown exactly once, when it is
// generated; only its SHA-256 verifier is stored afterwards.
import { bridgeStatus, restartBridge, setBridgePort } from "./bridge";
import {
  errorText,
  generateKey,
  keyringInUse,
  listKeys,
  loadKeys,
  redactSecrets,
  renameKey,
  revokeKey,
  type GeneratedKey,
} from "./keys";

type ModalOptions = { title: string; sections: Phoenix.PageSection[] };
type ModalHandle = Phoenix.FloatingPanelHandle | Phoenix.PageHandle;

let keysPanel: ModalHandle | null = null;
let namingPanel: ModalHandle | null = null;
let renameTarget: string | null = null;
let renameTo = "";
let panelOffset = 0;

function isMobile(): boolean {
  return phoenix.platform === "android" || phoenix.platform === "ios";
}

function openModal(options: ModalOptions): ModalHandle {
  if (typeof phoenix.ui.showFloatingPanel === "function" && !isMobile()) {
    const offset = (panelOffset++ % 6) * 22;
    return phoenix.ui.showFloatingPanel({
      title: options.title,
      sections: options.sections,
      x: 24 + offset,
      y: 80 + offset,
      width: 520,
      dismissOnOutsidePress: false,
    });
  }
  return phoenix.ui.openPage({ title: options.title, sections: options.sections });
}

function updateModal(handle: ModalHandle | null, options: ModalOptions): ModalHandle {
  if (handle) {
    const updatable = handle as { update?: (next: ModalOptions) => boolean };
    if (typeof updatable.update === "function" && updatable.update(options)) {
      return handle;
    }
    handle.close();
  }
  return openModal(options);
}

function updateExistingModal(handle: ModalHandle | null, options: ModalOptions): ModalHandle | null {
  if (handle === null) return null;
  const updatable = handle as { update?: (next: ModalOptions) => boolean };
  if (typeof updatable.update !== "function") return handle;
  return updatable.update(options) ? handle : null;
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

function namingOptions(record: GeneratedKey): ModalOptions {
  let pendingName = record.name;
  return {
    title: `API Key "${record.name}" (Shown Once)`,
    sections: [
      {
        type: "notice",
        variant: "danger",
        title: "Copy This API Key Now",
        text: `This Is The Only Time API Key "${record.name}" Will Be Shown. The Plugin Stores Only Its SHA-256 Verifier, So The Key Cannot Be Recovered Later.`,
      },
      { type: "code", title: record.name, text: record.key },
      {
        type: "field",
        title: "API Key Name",
        description: "Type A Name For This Key, Then Press Save Name.",
        value: record.name,
        onInput: (text: string) => {
          pendingName = text;
        },
      },
      {
        type: "buttons",
        buttons: [
          {
            label: "Save Name",
            primary: true,
            onPress: () => {
              void saveGeneratedName(record, pendingName);
            },
          },
          {
            label: "Copy API Key Again",
            onPress: () => {
              if (copyText(record.key, `API Key "${record.name}"`)) {
                phoenix.log.info(`sunbird-mcp: copied API key "${record.name}" to the clipboard`);
              }
            },
          },
          {
            label: "Done",
            onPress: () => {
              try {
                namingPanel?.close();
              } catch {
                // the panel may already be closed by the user
              }
              namingPanel = null;
            },
          },
        ],
      },
    ],
  };
}

function openOneTimeKeyPage(record: GeneratedKey): void {
  namingPanel = updateModal(namingPanel, namingOptions(record));
}

async function saveGeneratedName(record: GeneratedKey, requested: string): Promise<void> {
  try {
    const renamed = await renameKey(record.slug, requested);
    phoenix.log.info(`sunbird-mcp: named API key "${renamed.name}"`);
    refreshKeysPage();
    openOneTimeKeyPage({ ...record, name: renamed.name });
  } catch (err) {
    phoenix.log.warn(
      `sunbird-mcp: could not save the API key name: ${redactSecrets(errorText(err))}`,
    );
  }
}

async function generateAndShow(): Promise<void> {
  try {
    await loadKeys();
    const record = await generateKey();
    phoenix.log.info(
      `sunbird-mcp: generated API key "${record.name}"; shown once, only its verifier is stored (${keyringInUse() ? "system keychain" : "plugin storage"})`,
    );
    if (copyText(record.key, `API Key "${record.name}"`)) {
      phoenix.log.info(`sunbird-mcp: copied API key "${record.name}" to the clipboard`);
    }
    refreshKeysPage();
    openOneTimeKeyPage(record);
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
  const sections: Phoenix.PageSection[] = [
    {
      type: "code",
      title: "Bridge Status",
      text: `${
        status.running
          ? `Running On ${status.url}`
          : `Not Running (Port ${status.requestedPort}; Check Sunbird's Log For The Native Bridge Error)`
      }\nAPI Keys: ${keys.length} (${keyringInUse() ? "System Keychain" : "Plugin Storage"})\nAPI Keys Are Shown Only Once, When Generated. They Cannot Be Copied Or Recovered Here.`,
    },
  ];
  if (keys.length === 0) {
    sections.push({
      type: "text",
      title: "API Keys",
      text: "No API Keys Yet. Generate One Below.",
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
      description: "Pick A Key, Type Its New Name Below, Then Press Rename.",
      options: keys.map((record) => ({ label: record.name, value: record.slug })),
      value: keys[0].slug,
      onChange: (value: string) => {
        renameTarget = value;
      },
    });
    sections.push({
      type: "field",
      title: "Rename API Key: New Name",
      description: "Renaming Changes Only The Label. The Key Itself And Its Verifier Stay The Same.",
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
  keysPanel = updateExistingModal(keysPanel, keysOptions());
}

export async function openKeysPage(): Promise<void> {
  try {
    await loadKeys();
    keysPanel = updateModal(keysPanel, keysOptions());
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
      "Generate An API Key, Copy It To The Clipboard, And Open The Naming Dialog. The Key Is Shown Only Once; Only Its SHA-256 Verifier Is Stored.",
    onPress: () => {
      void generateAndShow();
    },
  },
  show_keys: {
    type: "button",
    title: "Show API Keys",
    description:
      "Open The API Keys Modal To Generate, Rename Or Revoke Keys And Show The Bridge Status. Keys Cannot Be Shown Or Copied Again.",
    onPress: () => {
      void openKeysPage();
    },
  },
  port: {
    type: "number",
    default: 8787,
    title: "Bridge Port",
    description:
      "The Loopback Port For /mcp and /health, From 0 To 65535. Use 0 For An Ephemeral Port; Clients Must Then Be Pointed At The Reported URL After Every Restart.",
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
    description: "Restart The Loopback MCP Server On The Configured Port.",
    onPress: () => {
      void restartBridge().then(() => refreshKeysPage());
    },
  },
});
