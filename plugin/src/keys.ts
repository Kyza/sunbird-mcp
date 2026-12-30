// Named API keys, generated and kept by the plugin.
//
// The raw keys stay here (and in the plugin's own private store); the native bridge only ever
// receives their SHA-256 verifiers. When the system keychain is available the values live there
// through phoenix.secrets; otherwise they fall back to phoenix.storage.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** Index entry kept in phoenix.storage; it holds names and slugs, never key material. */
export interface StoredKey {
  name: string;
  slug: string;
  createdAt: string;
}

export interface KeyRecord extends StoredKey {
  key: string;
}

export interface KeyVerifier {
  name: string;
  verifier: string;
}

/** Reserved prefix: the mirrored `storage` and `secrets` Tools refuse names starting with it. */
export const RESERVED_PREFIX = "sunbird-mcp-";
const INDEX_KEY = `${RESERVED_PREFIX}keys-index`;
const KEY_PREFIX = `${RESERVED_PREFIX}key-`;
const KEY_MARK = "sbmcp_";

let records: KeyRecord[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
let keyring = false;
let changed: (() => void) | null = null;

export function errorText(err: unknown): string {
  return String((err as Error)?.message || err);
}

export function setOnKeysChanged(handler: () => void): void {
  changed = handler;
}

function notifyChanged(): void {
  if (changed) changed();
}

export function keyringInUse(): boolean {
  return keyring;
}

/** SHA-256 verifier (lowercase hex) the native bridge compares incoming tokens against. */
export function verifierFor(key: string): string {
  return bytesToHex(sha256(utf8ToBytes(key)));
}

export function verifiers(): KeyVerifier[] {
  return records.map((record) => ({ name: record.name, verifier: verifierFor(record.key) }));
}

export function listKeys(): KeyRecord[] {
  return records.map((record) => ({ ...record }));
}

export function maskKey(key: string): string {
  return key.length <= 14 ? `${key.slice(0, 4)}…` : `${key.slice(0, 10)}…${key.slice(-4)}`;
}

function randomHex(length: number): string {
  if (typeof phoenix.randomBytes === "function") return bytesToHex(phoenix.randomBytes(length));
  const bytes = new Uint8Array(length);
  // Fallback for runtimes before phoenix.randomBytes (v0.8.8); the key is high-entropy either way.
  for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return bytesToHex(bytes);
}

function readIndex(): StoredKey[] {
  const raw = phoenix.storage.get<unknown>(INDEX_KEY);
  if (!Array.isArray(raw)) return [];
  const out: StoredKey[] = [];
  for (const entry of raw) {
    if (
      entry !== null &&
      typeof entry === "object" &&
      typeof (entry as StoredKey).name === "string" &&
      typeof (entry as StoredKey).slug === "string" &&
      typeof (entry as StoredKey).createdAt === "string"
    ) {
      const item = entry as StoredKey;
      out.push({ name: item.name, slug: item.slug, createdAt: item.createdAt });
    }
  }
  return out;
}

function writeIndex(): void {
  phoenix.storage.set(
    INDEX_KEY,
    records.map(({ name, slug, createdAt }) => ({ name, slug, createdAt })),
  );
}

async function probeKeyring(): Promise<boolean> {
  const secrets = (phoenix as { secrets?: Phoenix.Secrets }).secrets;
  if (!secrets || typeof secrets.get !== "function") return false;
  try {
    await secrets.get(`${KEY_PREFIX}probe`);
    return true;
  } catch {
    return false;
  }
}

async function readRawKey(slug: string): Promise<string | null> {
  if (keyring) {
    try {
      const value = await phoenix.secrets.get(`${KEY_PREFIX}${slug}`);
      if (typeof value === "string" && value.length > 0) return value;
      return null;
    } catch (err) {
      phoenix.log.warn(
        `sunbird-mcp: system keychain read failed; using plugin storage: ${errorText(err)}`,
      );
      keyring = false;
    }
  }
  const value = phoenix.storage.get<unknown>(`${KEY_PREFIX}${slug}`);
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function writeRawKey(slug: string, key: string): Promise<void> {
  if (keyring) {
    try {
      await phoenix.secrets.set(`${KEY_PREFIX}${slug}`, key);
      return;
    } catch (err) {
      phoenix.log.warn(
        `sunbird-mcp: system keychain write failed; using plugin storage: ${errorText(err)}`,
      );
      keyring = false;
    }
  }
  phoenix.storage.set(`${KEY_PREFIX}${slug}`, key);
}

async function removeRawKey(slug: string): Promise<void> {
  if (keyring) {
    try {
      await phoenix.secrets.delete(`${KEY_PREFIX}${slug}`);
      return;
    } catch (err) {
      phoenix.log.warn(
        `sunbird-mcp: system keychain delete failed; cleaning plugin storage: ${errorText(err)}`,
      );
      keyring = false;
    }
  }
  phoenix.storage.delete(`${KEY_PREFIX}${slug}`);
}

/** Reads the stored index and raw keys once. Safe to call repeatedly. */
export function loadKeys(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    keyring = await probeKeyring();
    if (!keyring) {
      phoenix.log.warn(
        "sunbird-mcp: system keychain unavailable; API keys are stored in plugin storage",
      );
    }
    const index = readIndex();
    const next: KeyRecord[] = [];
    for (const entry of index) {
      const key = await readRawKey(entry.slug);
      if (key === null) {
        phoenix.log.warn(
          `sunbird-mcp: stored API key "${entry.name}" is missing; open Show API keys to clean it up`,
        );
        continue;
      }
      next.push({ ...entry, key });
    }
    records = next;
    loaded = true;
  })();
  return loading;
}

function uniqueName(requested: string): string {
  const taken = new Set(records.map((record) => record.name.toLowerCase()));
  let base = requested.trim().replace(/\s+/g, " ").slice(0, 48);
  if (!base) {
    let n = 1;
    while (taken.has(`key-${n}`)) n++;
    base = `key-${n}`;
  }
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}`;
  return name.slice(0, 64);
}

function uniqueSlug(name: string): string {
  const taken = new Set(records.map((record) => record.slug));
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "key";
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base.slice(0, 28)}-${n}`;
  return slug;
}

/** Generates, stores and returns a new named key. The raw key is not logged. */
export async function generateKey(requestedName = ""): Promise<KeyRecord> {
  await loadKeys();
  const name = uniqueName(requestedName);
  const slug = uniqueSlug(name);
  const key = `${KEY_MARK}${randomHex(32)}`;
  const createdAt = new Date().toISOString();
  await writeRawKey(slug, key);
  const record: KeyRecord = { name, slug, createdAt, key };
  records.push(record);
  writeIndex();
  notifyChanged();
  return { ...record };
}

/** Revokes one key by its slug. */
export async function revokeKey(slug: string): Promise<string | null> {
  await loadKeys();
  const index = records.findIndex((record) => record.slug === slug);
  if (index < 0) return null;
  const [removed] = records.splice(index, 1);
  await removeRawKey(slug);
  writeIndex();
  notifyChanged();
  return removed.name;
}
