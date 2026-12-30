// Named API keys, generated and kept by the plugin.
//
// The raw keys stay here (and in the plugin's own private store); the native bridge only ever
// receives their SHA-256 verifiers. When the system keychain is available the values live there
// through phoenix.secrets; otherwise they fall back to phoenix.storage.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { utf8Encode } from "./bytes";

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
const KEY_RANDOM_BYTES = 32;
const MAX_NAME_CHARS = 64;
const MAX_SLUG_CHARS = 64 - KEY_PREFIX.length;
const MAX_SECRET_BYTES = 1024;
const SECRET_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

let records: KeyRecord[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
let keyring = false;
let changed: (() => void) | null = null;
let mutationQueue: Promise<void> = Promise.resolve();

export function errorText(err: unknown): string {
  return String((err as Error)?.message || err);
}

/** Removes any API-key-shaped text before it can reach a log line. */
export function redactSecrets(text: string): string {
  return text.replace(/sbmcp_[0-9a-fA-F]+/g, "[redacted API key]");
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
  return bytesToHex(sha256(utf8Encode(key)));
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
  if (typeof phoenix.randomBytes !== "function") {
    throw new Error("phoenix.randomBytes is unavailable; cannot generate an API key");
  }
  const bytes = phoenix.randomBytes(length);
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new Error("phoenix.randomBytes returned unexpected bytes");
  }
  return bytesToHex(bytes);
}

function isRawKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.includes("\0") &&
    utf8Encode(value).length <= MAX_SECRET_BYTES
  );
}

function secretName(slug: string): string {
  const name = `${KEY_PREFIX}${slug}`;
  if (!SECRET_NAME.test(name)) throw new Error(`invalid API key storage name "${name}"`);
  return name;
}

function isStoredKey(entry: unknown): entry is StoredKey {
  if (entry === null || typeof entry !== "object") return false;
  const item = entry as Partial<StoredKey>;
  if (
    typeof item.name !== "string" ||
    typeof item.slug !== "string" ||
    typeof item.createdAt !== "string"
  ) {
    return false;
  }
  if (
    item.name.length === 0 ||
    Array.from(item.name).length > MAX_NAME_CHARS ||
    /[\u0000-\u001f\u007f]/.test(item.name)
  ) {
    return false;
  }
  if (
    item.slug.length === 0 ||
    item.slug.length > MAX_SLUG_CHARS ||
    !SLUG.test(item.slug)
  ) {
    return false;
  }
  return item.createdAt.length > 0;
}

function readIndex(): StoredKey[] {
  const raw = phoenix.storage.get<unknown>(INDEX_KEY);
  if (!Array.isArray(raw)) return [];
  const out: StoredKey[] = [];
  const seenSlugs = new Set<string>();
  for (const entry of raw) {
    if (!isStoredKey(entry) || seenSlugs.has(entry.slug)) continue;
    seenSlugs.add(entry.slug);
    out.push({ name: entry.name, slug: entry.slug, createdAt: entry.createdAt });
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

interface RawKeyRead {
  key: string;
  fromKeyring: boolean;
}

async function readRawKey(slug: string): Promise<RawKeyRead | null> {
  const name = secretName(slug);
  if (keyring) {
    try {
      const value = await phoenix.secrets.get(name);
      if (isRawKey(value)) return { key: value, fromKeyring: true };
    } catch (err) {
      phoenix.log.warn(
        `sunbird-mcp: system keychain read failed; using plugin storage: ${redactSecrets(errorText(err))}`,
      );
      keyring = false;
    }
  }
  const value = phoenix.storage.get<unknown>(name);
  return isRawKey(value) ? { key: value, fromKeyring: false } : null;
}

async function writeRawKey(slug: string, key: string): Promise<void> {
  const name = secretName(slug);
  if (!isRawKey(key)) throw new Error("refusing to store an invalid API key");
  if (keyring) {
    try {
      await phoenix.secrets.set(name, key);
      return;
    } catch (err) {
      phoenix.log.warn(
        `sunbird-mcp: system keychain write failed; using plugin storage: ${redactSecrets(errorText(err))}`,
      );
      keyring = false;
    }
  }
  phoenix.storage.set(name, key);
}

async function removeRawKey(slug: string): Promise<void> {
  const name = secretName(slug);
  if (keyring) {
    try {
      await phoenix.secrets.delete(name);
    } catch (err) {
      // Do not downgrade the keyring on a delete failure: future keys stay protected while the
      // store is reachable, and the forward path will report the outage if it is not.
      phoenix.log.warn(
        `sunbird-mcp: system keychain delete failed; removing plugin storage copy too: ${redactSecrets(errorText(err))}`,
      );
    }
  }
  phoenix.storage.delete(name);
}

/** Reads the stored index and raw keys once. Safe to call repeatedly. */
export function loadKeys(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (loading) return loading;
  const attempt = (async () => {
    keyring = await probeKeyring();
    if (!keyring) {
      phoenix.log.warn(
        "sunbird-mcp: system keychain unavailable; API keys are stored in plugin storage",
      );
    }
    const index = readIndex();
    const next: KeyRecord[] = [];
    for (const entry of index) {
      const stored = await readRawKey(entry.slug);
      if (stored === null) {
        phoenix.log.warn(
          `sunbird-mcp: stored API key "${redactSecrets(entry.name)}" is missing; it will be dropped when the key list is next saved`,
        );
        continue;
      }
      if (!stored.fromKeyring && keyring) {
        try {
          await phoenix.secrets.set(secretName(entry.slug), stored.key);
          phoenix.storage.delete(secretName(entry.slug));
        } catch (err) {
          phoenix.log.warn(
            `sunbird-mcp: system keychain write failed; keeping the key in plugin storage: ${redactSecrets(errorText(err))}`,
          );
        }
      }
      next.push({ ...entry, key: stored.key });
    }
    records = next;
    loaded = true;
  })();
  loading = attempt;
  attempt.catch(() => {
    if (loading === attempt) loading = null;
  });
  return attempt;
}

function nameChars(text: string): string[] {
  return Array.from(text).filter((char) => {
    const code = char.codePointAt(0) ?? 0;
    return !(char.length === 1 && code >= 0xd800 && code <= 0xdfff);
  });
}

function cleanName(requested: string): string {
  const collapsed = requested
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return nameChars(collapsed).slice(0, MAX_NAME_CHARS).join("").trim();
}

function withSuffix(base: string, suffix: string): string {
  const suffixLength = Array.from(suffix).length;
  const room = Math.max(1, MAX_NAME_CHARS - suffixLength);
  return `${nameChars(base).slice(0, room).join("").trimEnd()}${suffix}`;
}

function uniqueName(requested: string): string {
  const taken = new Set(records.map((record) => record.name.toLowerCase()));
  const base = cleanName(requested);
  if (!base) {
    let n = 1;
    while (taken.has(`key-${n}`)) n += 1;
    return `key-${n}`;
  }
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) {
    const candidate = withSuffix(base, `-${n}`);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function uniqueSlug(name: string): string {
  const taken = new Set(records.map((record) => record.slug));
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_SLUG_CHARS) || "key";
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) {
    const suffix = `-${n}`;
    slug = `${base.slice(0, Math.max(1, MAX_SLUG_CHARS - suffix.length))}${suffix}`;
  }
  return slug;
}

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const run = mutationQueue.then(work, work);
  mutationQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Generates, stores and returns a new named key. The raw key is not logged. */
export function generateKey(requestedName = ""): Promise<KeyRecord> {
  return serialize(async () => {
    await loadKeys();
    const name = uniqueName(requestedName);
    const slug = uniqueSlug(name);
    const key = `${KEY_MARK}${randomHex(KEY_RANDOM_BYTES)}`;
    const createdAt = new Date().toISOString();
    await writeRawKey(slug, key);
    const record: KeyRecord = { name, slug, createdAt, key };
    records.push(record);
    try {
      writeIndex();
    } catch (err) {
      const index = records.indexOf(record);
      if (index >= 0) records.splice(index, 1);
      try {
        await removeRawKey(slug);
      } catch {
        // the index write failure is the error worth reporting
      }
      throw err;
    }
    notifyChanged();
    return { ...record };
  });
}

/** Revokes one key by its slug. */
export function revokeKey(slug: string): Promise<string | null> {
  return serialize(async () => {
    await loadKeys();
    const index = records.findIndex((record) => record.slug === slug);
    if (index < 0) return null;
    const removed = records[index];
    await removeRawKey(slug);
    records.splice(index, 1);
    try {
      writeIndex();
    } catch (err) {
      records.splice(index, 0, removed);
      throw err;
    }
    notifyChanged();
    return removed.name;
  });
}
