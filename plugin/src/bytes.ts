// Base64, hex and JSON-safe encoding shared by the Ops.
// QuickJS is not a browser: TextEncoder/TextDecoder are absent at runtime, so this is hand-written.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const LOOKUP: Record<string, number> = {};
for (let i = 0; i < ALPHABET.length; i++) LOOKUP[ALPHABET[i]] = i;

export function base64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;
    out += ALPHABET[a >> 2];
    out += ALPHABET[((a & 3) << 4) | (b >> 4)];
    out += hasB ? ALPHABET[((b & 15) << 2) | (c >> 6)] : "=";
    out += hasC ? ALPHABET[c & 63] : "=";
  }
  return out;
}

export function base64Decode(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, "");
  if (clean.length % 4 !== 0) throw new Error("invalid base64: length is not a multiple of 4");
  if (clean.length === 0) return new Uint8Array(0);
  let padding = 0;
  if (clean.endsWith("==")) padding = 2;
  else if (clean.endsWith("=")) padding = 1;
  const dataLength = clean.length - padding;
  for (let i = 0; i < dataLength; i++) {
    if (LOOKUP[clean[i]] === undefined) throw new Error("invalid base64 character");
  }
  for (let i = dataLength; i < clean.length; i++) {
    if (clean[i] !== "=") throw new Error("invalid base64 padding");
  }
  const out = new Uint8Array((clean.length / 4) * 3 - padding);
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const chars = [clean[i], clean[i + 1], clean[i + 2], clean[i + 3]];
    for (let j = 0; j < 4; j++) {
      if (chars[j] === "=") chars[j] = "A";
    }
    const n =
      (LOOKUP[chars[0]] << 18) |
      (LOOKUP[chars[1]] << 12) |
      (LOOKUP[chars[2]] << 6) |
      LOOKUP[chars[3]];
    if (pos < out.length) out[pos++] = (n >> 16) & 0xff;
    if (pos < out.length) out[pos++] = (n >> 8) & 0xff;
    if (pos < out.length) out[pos++] = n & 0xff;
  }
  return out;
}

export function hexEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

/** UTF-8 encoding without TextEncoder, which the Sunbird QuickJS runtime does not provide. */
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

/** Turns `{"$bytes_base64": "..."}` markers (recursively) into `Uint8Array` values. */
export function decodeByteMarkers(value: unknown): unknown {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map(decodeByteMarkers);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === "$bytes_base64") {
      if (typeof record.$bytes_base64 !== "string") {
        throw new Error("$bytes_base64 must be a base64 string");
      }
      return base64Decode(record.$bytes_base64);
    }
    const out: Record<string, unknown> = {};
    for (const key of keys) out[key] = decodeByteMarkers(record[key]);
    return out;
  }
  return value;
}

/** JSON.stringify without throwing on odd values; `undefined` becomes its string. */
export function jsonSafe(value: unknown): unknown {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : JSON.parse(json);
  } catch {
    return String(value);
  }
}

/**
 * Encodes a return value for the bridge: `undefined` -> null, a function (Remover/handle) ->
 * true, a `Uint8Array` -> `{"$bytes_base64": "..."}`, arrays and objects recursively.
 */
export function encodeValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "function") return true;
  if (value instanceof Uint8Array) return { $bytes_base64: base64Encode(value) };
  if (Array.isArray(value)) return value.map(encodeValue);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record)) out[key] = encodeValue(record[key]);
    return out;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  return value;
}
