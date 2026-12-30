// Sunbird settings rows: generate, show, rename and revoke API keys, and restart the native bridge.
// A raw key is shown exactly once, when it is generated; only its verifier is stored afterwards.
import { bridgeStatus, restartBridge } from "./bridge";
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

let openPage: Phoenix.PageHandle | null = null;
let renameTarget: string | null = null;
let renameTo = "";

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
      if (typeof phoenix.ui?.toast === "function") phoenix.ui.toast(`Copied ${what}.`);
      return true;
    }
    phoenix.log.warn(`sunbird-mcp: clipboard is unavailable; could not copy ${what}`);
  } catch (err) {
    phoenix.log.warn(`sunbird-mcp: could not copy ${what}: ${redactSecrets(errorText(err))}`);
  }
  return false;
}

async function saveGeneratedName(record: GeneratedKey, requested: string): Promise<void> {
  try {
    const renamed = await renameKey(record.slug, requested);
    phoenix.log.info(`sunbird-mcp: named API key "${renamed.name}"`);
    openOneTimeKeyPage({ ...record, name: renamed.name });
  } catch (err) {
    phoenix.log.warn(
      `sunbird-mcp: could not save the API key name: ${redactSecrets(errorText(err))}`,
    );
  }
}

function openOneTimeKeyPage(record: GeneratedKey): void {
  closePage();
  let pendingName = record.name;
  const sections: Phoenix.PageSection[] = [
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
            closePage();
          },
        },
      ],
    },
  ];
  try {
    openPage = phoenix.ui.openPage({
      title: `API Key "${record.name}" (Shown Once)`,
      sections,
    });
  } catch (err) {
    phoenix.log.warn(
      `sunbird-mcp: could not open the one-time API key page: ${redactSecrets(errorText(err))}`,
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
    await openKeysPage();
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
    await openKeysPage();
  } catch (err) {
    phoenix.log.warn(
      `sunbird-mcp: could not rename the API key: ${redactSecrets(errorText(err))}`,
    );
  }
}

async function renameFromSettings(): Promise<void> {
  try {
    const target = String(settings.rename_from ?? "").trim();
    const next = String(settings.rename_to ?? "").trim();
    if (!target) throw new Error("fill in the current key name first");
    if (!next) throw new Error("fill in the new key name first");
    const renamed = await renameKey(target, next);
    phoenix.log.info(`sunbird-mcp: renamed API key "${target}" to "${renamed.name}"`);
  } catch (err) {
    phoenix.log.warn(
      `sunbird-mcp: could not rename the API key: ${redactSecrets(errorText(err))}`,
    );
  }
}

export async function openKeysPage(): Promise<void> {
  try {
    await loadKeys();
    closePage();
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
            ? `Running On http://127.0.0.1:${status.port}/mcp`
            : "Not Running (Check Sunbird's Log For The Native Bridge Error)"
        }\nAPI Keys: ${keys.length} (${keyringInUse() ? "System Keychain" : "Plugin Storage"})\nAPI Keys Are Shown Only Once, When Generated. They Cannot Be Copied Or Recovered Here.`,
      },
    ];
    if (keys.length === 0) {
      sections.push({
        type: "text",
        title: "API Keys",
        text: "No API Keys Yet. Generate One From The Settings Button Or The Button Below.",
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
    openPage = phoenix.ui.openPage({ title: "sunbird-mcp API Keys", sections });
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
      "List Key Names With Rename And Revoke Controls And Show The Bridge Status. Keys Cannot Be Shown Or Copied Again.",
    onPress: () => {
      void openKeysPage();
    },
  },
  rename_from: {
    type: "text",
    title: "Rename API Key: Current Name",
    description: "The Existing Key Name, Or Its Slug.",
    default: "",
  },
  rename_to: {
    type: "text",
    title: "Rename API Key: New Name",
    description: "The New Name. It Must Not Already Be Used By Another Key.",
    default: "",
  },
  rename_key: {
    type: "button",
    title: "Rename API Key",
    description: "Rename The Key Named In The Two Rows Above. The Key Itself Is Unchanged.",
    onPress: () => {
      void renameFromSettings();
    },
  },
  restart_bridge: {
    type: "button",
    title: "Restart Bridge",
    description: "Restart The Loopback MCP Server On Port 8787.",
    onPress: () => {
      void restartBridge();
    },
  },
});
