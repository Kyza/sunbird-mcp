// The Sunbird host offers no crypto API, so the plugin bundles pure-JS primitives rather than
// writing its own: SHA-256 and PBKDF2 from @noble/hashes, ChaCha20-Poly1305 from @noble/ciphers.
// The plugin tests cross-check the sealed policy against Node's crypto.
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hmac } from "@noble/hashes/hmac.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

export const toHex = bytesToHex;
export const fromHex = hexToBytes;

// PBKDF2-HMAC-SHA256 (RFC 8018). The iteration count is the cost an attacker pays per guess.
export function pbkdf2Sha256(
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  length = 32,
): Uint8Array {
  return pbkdf2(sha256, password, salt, { c: iterations, dkLen: length });
}

// The host kills any synchronous task after 1-2 s, so a long KDF has to let it breathe. A real
// IO await resets that per-task budget; port 9 refuses instantly, so the yield costs nothing and
// the refusal is expected and swallowed.
async function yieldToHost(): Promise<void> {
  await phoenix.fetch("http://127.0.0.1:9/", {}).catch(() => {});
}

const KDF_SLICE = 1500;

// PBKDF2-HMAC-SHA256 (RFC 8018), the same bytes as `pbkdf2` above, but in slices the host can
// survive: the PRF state lives in locals across each await, so no single task runs the whole count.
export async function pbkdf2Sha256Chunked(
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  length = 32,
): Promise<Uint8Array> {
  const prf = hmac.create(sha256, password);
  const out = new Uint8Array(length);
  for (let block = 1, pos = 0; pos < length; block++, pos += 32) {
    const counter = Uint8Array.of(block >>> 24, (block >>> 16) & 0xff, (block >>> 8) & 0xff, block & 0xff);
    // U1 = PRF(password, salt || INT_32_BE(block)); T = U1 ^ U2 ^ ... ^ Uc
    const u = prf.clone().update(salt).update(counter).digest();
    const t = u.slice();
    for (let i = 1; i < iterations; i++) {
      if (i % KDF_SLICE === 0) await yieldToHost();
      prf.clone().update(u).digestInto(u);
      for (let j = 0; j < t.length; j++) t[j] ^= u[j];
    }
    out.set(t.subarray(0, Math.min(32, length - pos)), pos);
  }
  return out;
}

// ChaCha20-Poly1305 AEAD (RFC 8439): ciphertext followed by the 16-byte tag.
export function aeadSeal(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  return chacha20poly1305(key, nonce, aad).encrypt(plaintext);
}

// Returns null when the tag does not match: the blob is damaged or the key is wrong.
export function aeadOpen(
  key: Uint8Array,
  nonce: Uint8Array,
  sealed: Uint8Array,
  aad: Uint8Array,
): Uint8Array | null {
  try {
    return chacha20poly1305(key, nonce, aad).decrypt(sealed);
  } catch {
    return null;
  }
}

// Written by hand because the host may not provide TextEncoder/TextDecoder.
export function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd; // a lone surrogate has no byte form
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      );
    }
  }
  return Uint8Array.from(out);
}

export function utf8Decode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const first = bytes[i++];
    let code: number;
    let extra: number;
    if (first < 0x80) {
      code = first;
      extra = 0;
    } else if (first >= 0xc0 && first < 0xe0) {
      code = first & 0x1f;
      extra = 1;
    } else if (first >= 0xe0 && first < 0xf0) {
      code = first & 0x0f;
      extra = 2;
    } else if (first >= 0xf0 && first < 0xf8) {
      code = first & 0x07;
      extra = 3;
    } else {
      throw new Error("invalid UTF-8");
    }
    if (i + extra > bytes.length) throw new Error("invalid UTF-8");
    for (let j = 0; j < extra; j++) {
      const next = bytes[i++];
      if ((next & 0xc0) !== 0x80) throw new Error("invalid UTF-8");
      code = (code << 6) | (next & 0x3f);
    }
    if (code > 0x10ffff) throw new Error("invalid UTF-8");
    if (code >= 0x10000) {
      code -= 0x10000;
      out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
    } else {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

// Math.random is not a CSPRNG, which is why only the salt uses it: a salt needs to be
// unique, not unpredictable, and every nonce is a counter that moves forward under one key.
export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}
