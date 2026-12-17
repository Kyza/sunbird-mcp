// The policy: every tool Switch and the Bridge secret, kept as one AEAD-sealed blob in the
// plugin's own storage. Nothing here is readable until the password unlocks it, and the
// host never sees the plaintext on disk.
import {
  aeadOpen,
  aeadSeal,
  fromHex,
  pbkdf2Sha256Chunked,
  randomBytes,
  toHex,
  utf8Decode,
  utf8Encode,
} from "./crypto";

const STORAGE_KEY = "policy";
const VERSION = 1;
// The envelope carries this, so it can be raised later without stranding old blobs. QuickJS
// is far slower than a JIT at the pure-JS PBKDF2, so the count is a compromise, not a record.
const ITERATIONS = 60_000;
const MAX_ITERATIONS = 1_000_000;
const SALT_LENGTH = 16;

export interface Policy {
  switches: Record<string, boolean>;
  secret: string;
}

// The stored envelope. `counter` is the ChaCha20 nonce: it only moves forward under one
// key, so a nonce is never reused, and a new salt makes a new key.
interface Envelope {
  v: number;
  iterations: number;
  salt: string;
  counter: number;
  blob: string;
}

export type UnlockFailure = "empty-password" | "wrong-password" | "damaged-policy";

let policy: Policy | null = null;
let key: Uint8Array | null = null;
let salt = "";
let iterations = ITERATIONS;
let counter = 0;

export const isUnlocked = (): boolean => policy !== null;

// Whether anything is sealed yet; until the first Unlock the settings rows are the seed.
export const hasPolicy = (): boolean => phoenix.storage.get<unknown>(STORAGE_KEY) !== undefined;

export const switchEnabled = (name: string | undefined): boolean =>
  name !== undefined && policy !== null && policy.switches[name] === true;

export const bridgeSecret = (): string => (policy === null ? "" : policy.secret);

const headerAad = (iterations: number, salt: string): Uint8Array =>
  utf8Encode(`sunbird-mcp policy v1 ${iterations} ${salt}`);

function nonceFor(count: number): Uint8Array {
  const nonce = new Uint8Array(12);
  for (let i = 0; i < 8; i++) nonce[11 - i] = Math.floor(count / 2 ** (8 * i)) & 0xff;
  return nonce;
}

function parseEnvelope(raw: unknown): Envelope | null {
  if (typeof raw !== "object" || raw === null) return null;
  const envelope = raw as Partial<Envelope>;
  if (envelope.v !== VERSION) return null;
  if (typeof envelope.salt !== "string" || typeof envelope.blob !== "string") return null;
  if (
    !Number.isInteger(envelope.iterations) ||
    (envelope.iterations as number) < 1 ||
    (envelope.iterations as number) > MAX_ITERATIONS
  ) {
    return null;
  }
  if (!Number.isInteger(envelope.counter) || (envelope.counter as number) < 0) return null;
  return envelope as Envelope;
}

function parsePolicy(bytes: Uint8Array): Policy {
  const raw: unknown = JSON.parse(utf8Decode(bytes));
  if (typeof raw !== "object" || raw === null) throw new Error("policy is not an object");
  const record = raw as { switches?: unknown; secret?: unknown };
  if (typeof record.secret !== "string") throw new Error("policy has no secret");
  if (typeof record.switches !== "object" || record.switches === null) {
    throw new Error("policy has no switches");
  }
  const switches: Record<string, boolean> = {};
  for (const [name, on] of Object.entries(record.switches)) {
    if (on === true || on === false) switches[name] = on;
  }
  return { switches, secret: record.secret };
}

function save(): void {
  if (policy === null || key === null) return;
  counter += 1;
  const sealed = aeadSeal(
    key,
    nonceFor(counter),
    utf8Encode(JSON.stringify(policy)),
    headerAad(iterations, salt),
  );
  const envelope: Envelope = { v: VERSION, iterations, salt, counter, blob: toHex(sealed) };
  phoenix.storage.set(STORAGE_KEY, envelope);
}

// Derives the key from `password` and opens the stored policy. With nothing stored, the
// first Unlock seals `seed` (the settings rows as they stand). Returns null on success.
export async function unlock(password: string, seed: Policy): Promise<UnlockFailure | null> {
  if (!password) return "empty-password";
  const raw = phoenix.storage.get<unknown>(STORAGE_KEY);
  if (raw === undefined || raw === null) {
    salt = toHex(randomBytes(SALT_LENGTH));
    iterations = ITERATIONS;
    counter = 0;
    const freshKey = await pbkdf2Sha256Chunked(utf8Encode(password), fromHex(salt), iterations);
    if (key !== null) key.fill(0);
    key = freshKey;
    policy = { switches: { ...seed.switches }, secret: seed.secret };
    save();
    return null;
  }
  const saved = parseEnvelope(raw);
  if (saved === null) return "damaged-policy";
  let nextKey: Uint8Array;
  let opened: Uint8Array | null;
  try {
    nextKey = await pbkdf2Sha256Chunked(utf8Encode(password), fromHex(saved.salt), saved.iterations);
    opened = aeadOpen(
      nextKey,
      nonceFor(saved.counter),
      fromHex(saved.blob),
      headerAad(saved.iterations, saved.salt),
    );
  } catch {
    return "damaged-policy";
  }
  if (opened === null) {
    nextKey.fill(0);
    return "wrong-password";
  }
  let next: Policy;
  try {
    next = parsePolicy(opened);
  } catch {
    nextKey.fill(0);
    return "damaged-policy";
  }
  if (key !== null) key.fill(0);
  nextKey.fill(0);
  // Re-key on every successful unlock: a restored old envelope would otherwise bring back an
  // already-used counter under the same key, and the next save would reuse a nonce.
  const nextSalt = toHex(randomBytes(SALT_LENGTH));
  const freshKey = await pbkdf2Sha256Chunked(utf8Encode(password), fromHex(nextSalt), saved.iterations);
  salt = nextSalt;
  iterations = saved.iterations;
  counter = 0;
  key = freshKey;
  policy = next;
  save();
  return null;
}

export function lock(): void {
  if (key !== null) key.fill(0);
  key = null;
  policy = null;
}

export type ChangeFailure = "locked" | "empty-password";

// Re-keys the unlocked policy under the new password and a fresh salt, then re-seals it.
export async function changePassword(password: string): Promise<ChangeFailure | null> {
  if (policy === null || key === null) return "locked";
  if (!password) return "empty-password";
  const nextSalt = toHex(randomBytes(SALT_LENGTH));
  const nextKey = await pbkdf2Sha256Chunked(utf8Encode(password), fromHex(nextSalt), iterations);
  key.fill(0);
  key = nextKey;
  salt = nextSalt;
  counter = 0;
  save();
  return null;
}

// Wipes the sealed policy; the next Unlock seals the settings rows again from scratch.
export function resetPolicy(): void {
  lock();
  phoenix.storage.delete(STORAGE_KEY);
}

// Both return false while locked: the caller refuses the change instead of caching it.
export function setSwitch(name: string, on: boolean): boolean {
  if (policy === null) return false;
  policy.switches[name] = on;
  save();
  return true;
}

export function setSecret(value: string): boolean {
  if (policy === null) return false;
  policy.secret = value;
  save();
  return true;
}
