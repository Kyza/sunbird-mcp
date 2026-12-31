// @description Control Discord through Sunbird's plugin API from a local MCP server
// @version 0.4.0
// @author sunbird-mcp
// @min-sunbird 2026.12.27
// @permissions hooks files native
"use strict";
(() => {
  // node_modules/@noble/hashes/_u64.js
  var fromNumH = (n) => n / 2 ** 32 | 0;
  var fromNumL = (n) => n >>> 0;
  function setU64FromNum(view, byteOffset, n, isLE) {
    const h = fromNumH(n);
    const l = fromNumL(n);
    view.setUint32(byteOffset, isLE ? l : h, isLE);
    view.setUint32(byteOffset + 4, isLE ? h : l, isLE);
  }

  // node_modules/@noble/hashes/utils.js
  function isBytes(a) {
    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
  }
  var atitle = (title) => title ? `"${title}" ` : "";
  function anumber(n, title = "") {
    if (typeof n !== "number")
      throw new TypeError(atitle(title) + "expected number, got " + typeof n);
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError(atitle(title) + "expected integer >= 0, got " + n);
    return n;
  }
  function abool(value, title = "") {
    if (typeof value !== "boolean")
      throw new TypeError(atitle(title) + "expected boolean, got type=" + typeof value);
    return value;
  }
  function abytes(value, length, title = "") {
    if (isBytes(value) && (length === void 0 || value.length === length))
      return value;
    if (length !== void 0)
      anumber(length, "length");
    const bytes = isBytes(value);
    const ofLen = length !== void 0 ? ` of length ${length}` : "";
    const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
    const message = atitle(title) + "expected Uint8Array" + ofLen + ", got " + got;
    if (!bytes)
      throw new TypeError(message);
    throw new RangeError(message);
  }
  function aexists(instance, checkFinished = true) {
    if (checkFinished !== true && checkFinished !== false)
      throw new TypeError('"checkFinished" expected boolean, got type=' + typeof checkFinished);
    if (instance.destroyed)
      throw new Error("hash was destroyed");
    if (checkFinished && instance.finished)
      throw new Error("digest() was already called");
  }
  function aoutput(out, instance) {
    abytes(out, void 0, "output");
    const min = instance.outputLen;
    if (!(out.length >= min)) {
      throw new RangeError('"output" expected length >= ' + min);
    }
  }
  function clean(...arrays) {
    for (let i = 0; i < arrays.length; i++) {
      arrays[i].fill(0);
    }
  }
  function createView(arr) {
    return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
  }
  var hasHexBuiltin = /* @__PURE__ */ (() => (
    // @ts-ignore
    typeof Uint8Array.from([]).toHex === "function" && typeof Uint8Array.fromHex === "function"
  ))();
  var hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
  function bytesToHex(bytes) {
    abytes(bytes);
    if (hasHexBuiltin)
      return bytes.toHex();
    const batch = [];
    let hex = "";
    for (const byte of bytes) {
      batch.push(hexes[byte]);
      if (batch.length === 4096) {
        hex += batch.join("");
        batch.length = 0;
      }
    }
    return hex + batch.join("");
  }
  function _wrapShortHash(stateful, maxLen, direct, onlyDefaultOpts = false) {
    const U8_PROTOTYPE = Uint8Array.prototype;
    const GET_PROTOTYPE = Object.getPrototypeOf;
    const IS_VIEW = ArrayBuffer.isView;
    const HAS_OWN = Object.prototype.hasOwnProperty;
    const GET_TAG = Object.getOwnPropertyDescriptor(GET_PROTOTYPE(U8_PROTOTYPE), Symbol.toStringTag).get;
    const oneShot = (msg, opts) => (
      // These intrinsic checks cannot invoke input-controlled code: Proxies fail isView before
      // getPrototypeOf, while subclasses, Buffer, cross-realm views, and forged metadata stay on the
      // stateful path. Passing all checks guarantees a plain Uint8Array, so abytes(msg) is skipped.
      onlyDefaultOpts && opts !== void 0 || !IS_VIEW(msg) || GET_PROTOTYPE(msg) !== U8_PROTOTYPE || GET_TAG.call(msg) !== "Uint8Array" || HAS_OWN.call(msg, "length") || HAS_OWN.call(msg, "buffer") || HAS_OWN.call(msg, "byteOffset") || HAS_OWN.call(msg, "byteLength") || msg.length > maxLen ? stateful(msg, opts) : direct(msg, msg.length)
    );
    return Object.freeze(Object.assign(oneShot, stateful));
  }
  function _initHasher(hashC, hashCons, info) {
    const tmp = hashCons(void 0);
    hashC.outputLen = tmp.outputLen;
    hashC.blockLen = tmp.blockLen;
    hashC.canXOF = tmp.canXOF;
    hashC.create = (opts) => hashCons(opts);
    if (info)
      Object.assign(hashC, info);
    return Object.freeze(hashC);
  }
  function _createHasher(hashCons, info) {
    const hashC = (msg, opts) => {
      const h = hashCons(opts);
      try {
        return h.update(msg).digest();
      } catch (error) {
        h.destroy();
        throw error;
      }
    };
    return _initHasher(hashC, hashCons, info);
  }
  var oidNist = (suffix) => ({
    // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
    // Larger suffix values would need base-128 OID encoding and a different length byte.
    oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix])
  });

  // node_modules/@noble/hashes/_md.js
  var HashMD = class {
    blockLen;
    outputLen;
    canXOF = false;
    padOffset;
    isLE;
    // For partial updates less than block size
    buffer;
    view;
    finished = false;
    length = 0;
    pos = 0;
    destroyed = false;
    constructor(blockLen, outputLen, padOffset, isLE) {
      anumber(blockLen, "blockLen");
      anumber(outputLen, "outputLen");
      anumber(padOffset, "padOffset");
      abool(isLE, "isLE");
      this.blockLen = blockLen;
      this.outputLen = outputLen;
      this.padOffset = padOffset;
      this.isLE = isLE;
      this.buffer = new Uint8Array(blockLen);
      this.view = createView(this.buffer);
    }
    update(data) {
      aexists(this);
      abytes(data);
      const { view, buffer, blockLen } = this;
      const len = data.length;
      let processed = false;
      for (let pos = 0; pos < len; ) {
        const take = Math.min(blockLen - this.pos, len - pos);
        if (take === blockLen) {
          if (len - pos < 2 * blockLen && data.byteLength - pos >= blockLen) {
            buffer.set(len === blockLen ? data : data.subarray(pos, pos + blockLen));
            this.process(view, 0);
            buffer.fill(0);
            pos += blockLen;
            processed = true;
            continue;
          }
          const dataView = createView(data);
          for (; blockLen <= len - pos; pos += blockLen)
            this.process(dataView, pos);
          processed = true;
          continue;
        }
        buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos);
        this.pos += take;
        pos += take;
        if (this.pos === blockLen) {
          this.process(view, 0);
          this.pos = 0;
          processed = true;
        }
      }
      this.length += data.length;
      if (processed)
        this.roundClean();
      return this;
    }
    digestInto(out) {
      aexists(this);
      aoutput(out, this);
      this.finished = true;
      const { buffer, view, blockLen, isLE } = this;
      let { pos } = this;
      buffer[pos++] = 128;
      buffer.fill(0, pos);
      if (this.padOffset > blockLen - pos) {
        this.process(view, 0);
        buffer.fill(0);
      }
      setU64FromNum(view, blockLen - 8, this.length * 8, isLE);
      this.process(view, 0);
      this.roundClean();
      const len = this.outputLen;
      const outLen = len / 4;
      const state = this.get();
      if (len % 4 || outLen > state.length)
        throw new Error("invalid outputLen");
      for (let i = 0, p = 0; i < outLen; i++, p += 4) {
        const w = state[i];
        if (isLE) {
          out[p] = w;
          out[p + 1] = w >>> 8;
          out[p + 2] = w >>> 16;
          out[p + 3] = w >>> 24;
        } else {
          out[p] = w >>> 24;
          out[p + 1] = w >>> 16;
          out[p + 2] = w >>> 8;
          out[p + 3] = w;
        }
      }
    }
    digest() {
      const { buffer, outputLen } = this;
      this.digestInto(buffer);
      const res = buffer.slice(0, outputLen);
      this.destroy();
      return res;
    }
    _cloneIntoMeta(to) {
      const { buffer, length, finished, destroyed, pos } = this;
      to.destroyed = destroyed;
      to.finished = finished;
      to.length = length;
      to.pos = pos;
      if (pos)
        to.buffer.set(buffer);
      return to;
    }
    clone() {
      return this._cloneInto();
    }
  };
  var SHA512_IV = /* @__PURE__ */ Uint32Array.from([
    1779033703,
    4089235720,
    3144134277,
    2227873595,
    1013904242,
    4271175723,
    2773480762,
    1595750129,
    1359893119,
    2917565137,
    2600822924,
    725511199,
    528734635,
    4215389547,
    1541459225,
    327033209
  ]);

  // node_modules/@noble/hashes/sha2.js
  function setBig32(out, pos, word) {
    out[pos] = word >>> 24;
    out[pos + 1] = word >>> 16;
    out[pos + 2] = word >>> 8;
    out[pos + 3] = word;
  }
  var SHA512_K = /* @__PURE__ */ (() => {
    const K = new Uint32Array(160);
    const big = BigInt;
    const _2n = big(2);
    const _3n = big(3);
    const _2_32n = big(2 ** 32);
    for (let p = 2, i = 0; i < 160; p++) {
      let d = 2;
      while (p % d)
        d++;
      if (d < p)
        continue;
      const n = big(p) << big(192);
      let y = big(Math.ceil(Math.cbrt(p) * 2 ** 40)) << big(24);
      let x;
      do {
        x = y;
        y = (_2n * x + n / (x * x)) / _3n;
      } while (y < x);
      K[i++] = Number(x / _2_32n);
      K[i++] = Number(x % _2_32n);
    }
    return K;
  })();
  var SHA512_W_H = /* @__PURE__ */ new Uint32Array(16);
  var SHA512_W_L = /* @__PURE__ */ new Uint32Array(16);
  var SHA512_S = /* @__PURE__ */ new Int32Array(16);
  var sha512OneShotBusy = false;
  function sha512Compress(S, Wh, Wl) {
    let Ah = S[0] | 0;
    let Al = S[1] | 0;
    let Bh = S[2] | 0;
    let Bl = S[3] | 0;
    let Ch = S[4] | 0;
    let Cl = S[5] | 0;
    let Dh = S[6] | 0;
    let Dl = S[7] | 0;
    let Eh = S[8] | 0;
    let El = S[9] | 0;
    let Fh = S[10] | 0;
    let Fl = S[11] | 0;
    let Gh = S[12] | 0;
    let Gl = S[13] | 0;
    let Hh = S[14] | 0;
    let Hl = S[15] | 0;
    for (let i = 0; i < 80; i++) {
      const j = i & 15;
      if (i >= 16) {
        const xh = Wh[j + 1 & 15];
        const xl = Wl[j + 1 & 15];
        const yh = Wh[j + 14 & 15];
        const yl = Wl[j + 14 & 15];
        const s0h = xh >>> 1 ^ xl << 31 ^ xh >>> 8 ^ xl << 24 ^ xh >>> 7;
        const s0l = xh << 31 ^ xl >>> 1 ^ xh << 24 ^ xl >>> 8 ^ xh << 25 ^ xl >>> 7;
        const s1h = yh >>> 19 ^ yl << 13 ^ yh << 3 ^ yl >>> 29 ^ yh >>> 6;
        const s1l = yh << 13 ^ yl >>> 19 ^ yh >>> 29 ^ yl << 3 ^ yh << 26 ^ yl >>> 6;
        const lo = Wl[j + 9 & 15] + Wl[j] + (s0l >>> 0) + (s1l >>> 0);
        Wh[j] = Wh[j + 9 & 15] + Wh[j] + s0h + s1h + (lo / 2 ** 32 | 0);
        Wl[j] = lo;
      }
      const S1h = Eh >>> 14 ^ El << 18 ^ Eh >>> 18 ^ El << 14 ^ Eh << 23 ^ El >>> 9;
      const S1l = Eh << 18 ^ El >>> 14 ^ Eh << 14 ^ El >>> 18 ^ Eh >>> 9 ^ El << 23;
      const t1l = (Hl >>> 0) + SHA512_K[2 * i + 1] + Wl[j] + ((Gl ^ El & (Fl ^ Gl)) >>> 0) + (S1l >>> 0);
      const T1h = Hh + SHA512_K[2 * i] + Wh[j] + (Gh ^ Eh & (Fh ^ Gh)) + S1h;
      const S0h = Ah >>> 28 ^ Al << 4 ^ Ah << 30 ^ Al >>> 2 ^ Ah << 25 ^ Al >>> 7;
      const S0l = Ah << 4 ^ Al >>> 28 ^ Ah >>> 2 ^ Al << 30 ^ Ah >>> 7 ^ Al << 25;
      const MAJh = Ah & Bh ^ Ch & (Ah ^ Bh);
      const MAJl = Al & Bl ^ Cl & (Al ^ Bl);
      Hh = Gh;
      Hl = Gl;
      Gh = Fh;
      Gl = Fl;
      Fh = Eh;
      Fl = El;
      const el = (Dl >>> 0) + t1l;
      Eh = Dh + T1h + (el / 2 ** 32 | 0) | 0;
      El = el | 0;
      Dh = Ch;
      Dl = Cl;
      Ch = Bh;
      Cl = Bl;
      Bh = Ah;
      Bl = Al;
      const al = t1l + (S0l >>> 0) + (MAJl >>> 0);
      Ah = T1h + S0h + MAJh + (al / 2 ** 32 | 0) | 0;
      Al = al | 0;
    }
    let l = (S[1] >>> 0) + (Al >>> 0);
    S[0] += Ah + (l / 2 ** 32 | 0);
    S[1] = l;
    l = (S[3] >>> 0) + (Bl >>> 0);
    S[2] += Bh + (l / 2 ** 32 | 0);
    S[3] = l;
    l = (S[5] >>> 0) + (Cl >>> 0);
    S[4] += Ch + (l / 2 ** 32 | 0);
    S[5] = l;
    l = (S[7] >>> 0) + (Dl >>> 0);
    S[6] += Dh + (l / 2 ** 32 | 0);
    S[7] = l;
    l = (S[9] >>> 0) + (El >>> 0);
    S[8] += Eh + (l / 2 ** 32 | 0);
    S[9] = l;
    l = (S[11] >>> 0) + (Fl >>> 0);
    S[10] += Fh + (l / 2 ** 32 | 0);
    S[11] = l;
    l = (S[13] >>> 0) + (Gl >>> 0);
    S[12] += Gh + (l / 2 ** 32 | 0);
    S[13] = l;
    l = (S[15] >>> 0) + (Hl >>> 0);
    S[14] += Hh + (l / 2 ** 32 | 0);
    S[15] = l;
  }
  function sha512PaddedWord(input, len, pos) {
    if (pos + 4 <= len)
      return input[pos] << 24 | input[pos + 1] << 16 | input[pos + 2] << 8 | input[pos + 3];
    let word = 0;
    for (let k = 0; k < 4 && pos + k <= len; k++)
      word |= (pos + k < len ? input[pos + k] : 128) << 24 - 8 * k;
    return word;
  }
  function sha512OneShotCore(input, len, IV, outputLen, S, Wh, Wl) {
    S.set(IV);
    const end = len < 112 ? 128 : 256;
    for (let block = 0; block < end; block += 128) {
      for (let i = 0; i < 16; i++) {
        Wh[i] = sha512PaddedWord(input, len, block + i * 8);
        Wl[i] = sha512PaddedWord(input, len, block + i * 8 + 4);
      }
      if (block + 128 === end)
        Wl[15] = len * 8;
      sha512Compress(S, Wh, Wl);
    }
    const out = new Uint8Array(outputLen);
    for (let pos = 0; pos < outputLen; pos += 4)
      setBig32(out, pos, S[pos >>> 2]);
    return out;
  }
  function sha512HashOneShot(input, len, IV, outputLen) {
    const shared = !sha512OneShotBusy;
    const S = shared ? SHA512_S : new Int32Array(16);
    const Wh = shared ? SHA512_W_H : new Uint32Array(16);
    const Wl = shared ? SHA512_W_L : new Uint32Array(16);
    if (shared)
      sha512OneShotBusy = true;
    try {
      return sha512OneShotCore(input, len, IV, outputLen, S, Wh, Wl);
    } finally {
      clean(S, Wh, Wl);
      if (shared)
        sha512OneShotBusy = false;
    }
  }
  function sha512Wrap(stateful, IV) {
    const outputLen = stateful.outputLen;
    return _wrapShortHash(stateful, 239, (input, len) => sha512HashOneShot(input, len, IV, outputLen));
  }
  var SHA2_64B = class extends HashMD {
    // Chaining value as sixteen high/low u32 halves: Ah, Al, Bh, Bl, ..., Hh, Hl. The shared
    // compressor updates it in place, so `process()` copies no state in or out. Int32Array matches
    // the compressor's other callers (one element type at every call site).
    S;
    constructor(outputLen, IV) {
      super(128, outputLen, 16, false);
      this.S = new Int32Array(IV);
    }
    get() {
      return this.S;
    }
    _cloneInto(to) {
      (to ||= new this.constructor()).S.set(this.S);
      return this._cloneIntoMeta(to);
    }
    process(view, offset) {
      for (let i = 0; i < 16; i++, offset += 8) {
        SHA512_W_H[i] = view.getUint32(offset);
        SHA512_W_L[i] = view.getUint32(offset + 4);
      }
      sha512Compress(this.S, SHA512_W_H, SHA512_W_L);
    }
    roundClean() {
      clean(SHA512_W_H, SHA512_W_L);
    }
    destroy() {
      this.destroyed = true;
      clean(this.buffer, this.S);
    }
  };
  var _SHA512 = class extends SHA2_64B {
    constructor() {
      super(64, SHA512_IV);
    }
  };
  var sha512 = /* @__PURE__ */ sha512Wrap(
    /* @__PURE__ */ _createHasher(() => new _SHA512(), /* @__PURE__ */ oidNist(3)),
    SHA512_IV
  );

  // src/bytes.ts
  var ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var LOOKUP = {};
  for (let i = 0; i < ALPHABET.length; i++) LOOKUP[ALPHABET[i]] = i;
  function base64Encode(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i];
      const hasB = i + 1 < bytes.length;
      const hasC = i + 2 < bytes.length;
      const b = hasB ? bytes[i + 1] : 0;
      const c = hasC ? bytes[i + 2] : 0;
      out += ALPHABET[a >> 2];
      out += ALPHABET[(a & 3) << 4 | b >> 4];
      out += hasB ? ALPHABET[(b & 15) << 2 | c >> 6] : "=";
      out += hasC ? ALPHABET[c & 63] : "=";
    }
    return out;
  }
  function base64Decode(text) {
    const clean2 = text.replace(/\s+/g, "");
    if (clean2.length % 4 !== 0) throw new Error("invalid base64: length is not a multiple of 4");
    if (clean2.length === 0) return new Uint8Array(0);
    let padding = 0;
    if (clean2.endsWith("==")) padding = 2;
    else if (clean2.endsWith("=")) padding = 1;
    const dataLength = clean2.length - padding;
    for (let i = 0; i < dataLength; i++) {
      if (LOOKUP[clean2[i]] === void 0) throw new Error("invalid base64 character");
    }
    for (let i = dataLength; i < clean2.length; i++) {
      if (clean2[i] !== "=") throw new Error("invalid base64 padding");
    }
    const out = new Uint8Array(clean2.length / 4 * 3 - padding);
    let pos = 0;
    for (let i = 0; i < clean2.length; i += 4) {
      const chars = [clean2[i], clean2[i + 1], clean2[i + 2], clean2[i + 3]];
      for (let j = 0; j < 4; j++) {
        if (chars[j] === "=") chars[j] = "A";
      }
      const n = LOOKUP[chars[0]] << 18 | LOOKUP[chars[1]] << 12 | LOOKUP[chars[2]] << 6 | LOOKUP[chars[3]];
      if (pos < out.length) out[pos++] = n >> 16 & 255;
      if (pos < out.length) out[pos++] = n >> 8 & 255;
      if (pos < out.length) out[pos++] = n & 255;
    }
    return out;
  }
  function utf8Encode(text) {
    const out = [];
    for (let i = 0; i < text.length; i++) {
      let code = text.charCodeAt(i);
      if (code >= 55296 && code <= 56319 && i + 1 < text.length) {
        const low = text.charCodeAt(i + 1);
        if (low >= 56320 && low <= 57343) {
          code = 65536 + (code - 55296 << 10) + (low - 56320);
          i++;
        }
      }
      if (code >= 55296 && code <= 57343) code = 65533;
      if (code < 128) out.push(code);
      else if (code < 2048) out.push(192 | code >> 6, 128 | code & 63);
      else if (code < 65536) {
        out.push(224 | code >> 12, 128 | code >> 6 & 63, 128 | code & 63);
      } else {
        out.push(
          240 | code >> 18,
          128 | code >> 12 & 63,
          128 | code >> 6 & 63,
          128 | code & 63
        );
      }
    }
    return Uint8Array.from(out);
  }
  function decodeByteMarkers(value) {
    if (value instanceof Uint8Array) return value;
    if (Array.isArray(value)) return value.map(decodeByteMarkers);
    if (value !== null && typeof value === "object") {
      const record = value;
      const keys = Object.keys(record);
      if (keys.length === 1 && keys[0] === "$bytes_base64") {
        if (typeof record.$bytes_base64 !== "string") {
          throw new Error("$bytes_base64 must be a base64 string");
        }
        return base64Decode(record.$bytes_base64);
      }
      const out = {};
      for (const key of keys) out[key] = decodeByteMarkers(record[key]);
      return out;
    }
    return value;
  }
  function encodeValue(value) {
    if (value === void 0) return null;
    if (typeof value === "function") return true;
    if (value instanceof Uint8Array) return { $bytes_base64: base64Encode(value) };
    if (Array.isArray(value)) return value.map(encodeValue);
    if (value !== null && typeof value === "object") {
      const record = value;
      const out = {};
      for (const key of Object.keys(record)) out[key] = encodeValue(record[key]);
      return out;
    }
    if (typeof value === "number" && !Number.isFinite(value)) return null;
    return value;
  }

  // src/keys.ts
  var RESERVED_PREFIX = "sunbird-mcp-";
  var INDEX_KEY = `${RESERVED_PREFIX}keys-index`;
  var KEY_PREFIX = `${RESERVED_PREFIX}key-`;
  var KEY_MARK = "sbmcp_";
  var KEY_RANDOM_BYTES = 32;
  var MAX_NAME_CHARS = 64;
  var MAX_SLUG_CHARS = 64 - KEY_PREFIX.length;
  var MAX_SECRET_BYTES = 1024;
  var SECRET_NAME = /^[A-Za-z0-9_-]{1,64}$/;
  var SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  var RAW_KEY = /^sbmcp_[0-9a-f]{64}$/;
  var VERIFIER = /^[0-9a-f]{128}$/;
  var records = [];
  var loaded = false;
  var loading = null;
  var keyring = false;
  var changed = null;
  var mutationQueue = Promise.resolve();
  function errorText(err) {
    return String(err?.message || err);
  }
  function redactSecrets(text) {
    return text.replace(/sbmcp_[0-9a-fA-F]+/g, "[redacted API key]");
  }
  function setOnKeysChanged(handler) {
    changed = handler;
  }
  function notifyChanged() {
    if (changed) changed();
  }
  function keyringInUse() {
    return keyring;
  }
  function verifierFor(key) {
    return bytesToHex(sha512(utf8Encode(key)));
  }
  function verifiers() {
    return records.map((record) => ({ name: record.name, verifier: record.verifier }));
  }
  function listKeys() {
    return records.map((record) => ({ ...record }));
  }
  function randomHex(length) {
    if (typeof phoenix.randomBytes !== "function") {
      throw new Error("phoenix.randomBytes is unavailable; cannot generate an API key");
    }
    const bytes = phoenix.randomBytes(length);
    if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
      throw new Error("phoenix.randomBytes returned unexpected bytes");
    }
    return bytesToHex(bytes);
  }
  function isStoredValue(value) {
    return typeof value === "string" && value.length > 0 && !value.includes("\0") && utf8Encode(value).length <= MAX_SECRET_BYTES;
  }
  function secretName(slug) {
    const name = `${KEY_PREFIX}${slug}`;
    if (!SECRET_NAME.test(name)) throw new Error(`invalid API key storage name "${name}"`);
    return name;
  }
  function isStoredKey(entry) {
    if (entry === null || typeof entry !== "object") return false;
    const item = entry;
    if (typeof item.name !== "string" || typeof item.slug !== "string" || typeof item.createdAt !== "string") {
      return false;
    }
    if (item.name.length === 0 || Array.from(item.name).length > MAX_NAME_CHARS || /[\u0000-\u001f\u007f]/.test(item.name)) {
      return false;
    }
    if (item.slug.length === 0 || item.slug.length > MAX_SLUG_CHARS || !SLUG.test(item.slug)) {
      return false;
    }
    return item.createdAt.length > 0;
  }
  function readIndex() {
    const raw = phoenix.storage.get(INDEX_KEY);
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seenSlugs = /* @__PURE__ */ new Set();
    for (const entry of raw) {
      if (!isStoredKey(entry) || seenSlugs.has(entry.slug)) continue;
      seenSlugs.add(entry.slug);
      out.push({ name: entry.name, slug: entry.slug, createdAt: entry.createdAt });
    }
    return out;
  }
  function writeIndex() {
    phoenix.storage.set(
      INDEX_KEY,
      records.map(({ name, slug, createdAt }) => ({ name, slug, createdAt }))
    );
  }
  async function probeKeyring() {
    const secrets = phoenix.secrets;
    if (!secrets || typeof secrets.get !== "function") return false;
    try {
      await secrets.get(`${KEY_PREFIX}probe`);
      return true;
    } catch {
      return false;
    }
  }
  async function readStoredValue(slug) {
    const name = secretName(slug);
    if (keyring) {
      try {
        const value2 = await phoenix.secrets.get(name);
        if (isStoredValue(value2)) return { value: value2, fromKeyring: true };
      } catch (err) {
        phoenix.log.warn(
          `sunbird-mcp: system keychain read failed; using plugin storage: ${redactSecrets(errorText(err))}`
        );
        keyring = false;
      }
    }
    const value = phoenix.storage.get(name);
    return isStoredValue(value) ? { value, fromKeyring: false } : null;
  }
  async function writeStoredValue(slug, verifier) {
    const name = secretName(slug);
    if (!VERIFIER.test(verifier)) throw new Error("refusing to store an invalid API key verifier");
    if (keyring) {
      try {
        await phoenix.secrets.set(name, verifier);
        return "keyring";
      } catch (err) {
        phoenix.log.warn(
          `sunbird-mcp: system keychain write failed; using plugin storage: ${redactSecrets(errorText(err))}`
        );
        keyring = false;
      }
    }
    phoenix.storage.set(name, verifier);
    return "storage";
  }
  async function removeStoredValue(slug) {
    const name = secretName(slug);
    if (keyring) {
      try {
        await phoenix.secrets.delete(name);
      } catch (err) {
        phoenix.log.warn(
          `sunbird-mcp: system keychain delete failed; removing plugin storage copy too: ${redactSecrets(errorText(err))}`
        );
      }
    }
    phoenix.storage.delete(name);
  }
  function parseStoredValue(value) {
    if (RAW_KEY.test(value)) return { verifier: verifierFor(value), migrated: true };
    if (VERIFIER.test(value)) return { verifier: value, migrated: false };
    return null;
  }
  function loadKeys() {
    if (loaded) return Promise.resolve();
    if (loading) return loading;
    const attempt = (async () => {
      keyring = await probeKeyring();
      if (!keyring) {
        phoenix.log.warn(
          "sunbird-mcp: system keychain unavailable; API keys are stored in plugin storage"
        );
      }
      const index = readIndex();
      const next = [];
      for (const entry of index) {
        const stored = await readStoredValue(entry.slug);
        if (stored === null) {
          phoenix.log.warn(
            `sunbird-mcp: stored API key "${redactSecrets(entry.name)}" is missing; it will be dropped when the key list is next saved`
          );
          continue;
        }
        const parsed = parseStoredValue(stored.value);
        if (parsed === null) {
          phoenix.log.warn(
            `sunbird-mcp: stored API key "${redactSecrets(entry.name)}" is damaged; it will be dropped when the key list is next saved`
          );
          continue;
        }
        if (parsed.migrated) {
          phoenix.log.info(
            `sunbird-mcp: migrated API key "${redactSecrets(entry.name)}" to a one-time verifier; the raw key was discarded`
          );
          try {
            const usedKeyring = await writeStoredValue(entry.slug, parsed.verifier);
            if (usedKeyring === "keyring" && stored.fromKeyring === false) {
              phoenix.storage.delete(secretName(entry.slug));
            }
          } catch (err) {
            phoenix.log.warn(
              `sunbird-mcp: could not migrate API key "${redactSecrets(entry.name)}": ${redactSecrets(errorText(err))}`
            );
          }
        } else if (!stored.fromKeyring && keyring) {
          try {
            await phoenix.secrets.set(secretName(entry.slug), parsed.verifier);
            phoenix.storage.delete(secretName(entry.slug));
          } catch (err) {
            phoenix.log.warn(
              `sunbird-mcp: system keychain write failed; keeping the verifier in plugin storage: ${redactSecrets(errorText(err))}`
            );
          }
        }
        next.push({ ...entry, verifier: parsed.verifier });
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
  function nameChars(text) {
    return Array.from(text).filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return !(char.length === 1 && code >= 55296 && code <= 57343);
    });
  }
  function cleanName(requested) {
    const collapsed = requested.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    return nameChars(collapsed).slice(0, MAX_NAME_CHARS).join("").trim();
  }
  function uniqueName() {
    const taken = new Set(records.map((record) => record.name.toLowerCase()));
    let n = 1;
    while (taken.has(`key-${n}`)) n += 1;
    return `key-${n}`;
  }
  function uniqueSlug(name) {
    const taken = new Set(records.map((record) => record.slug));
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, MAX_SLUG_CHARS) || "key";
    let slug = base;
    for (let n = 2; taken.has(slug); n += 1) {
      const suffix = `-${n}`;
      slug = `${base.slice(0, Math.max(1, MAX_SLUG_CHARS - suffix.length))}${suffix}`;
    }
    return slug;
  }
  function serialize(work) {
    const run2 = mutationQueue.then(work, work);
    mutationQueue = run2.then(
      () => void 0,
      () => void 0
    );
    return run2;
  }
  async function prepareKey() {
    await loadKeys();
    const name = uniqueName();
    const slug = uniqueSlug(name);
    const key = `${KEY_MARK}${randomHex(KEY_RANDOM_BYTES)}`;
    const verifier = verifierFor(key);
    const createdAt = (/* @__PURE__ */ new Date()).toISOString();
    return { name, slug, createdAt, verifier, key };
  }
  function saveKey(record, requestedName) {
    return serialize(async () => {
      await loadKeys();
      const name = cleanName(requestedName);
      if (!name) throw new Error("the new API key name is empty");
      if (records.some((existing) => existing.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`an API key named "${name}" already exists`);
      }
      const slug = records.some((existing) => existing.slug === record.slug) ? uniqueSlug(name) : record.slug;
      const verifier = verifierFor(record.key);
      await writeStoredValue(slug, verifier);
      const stored = { name, slug, createdAt: record.createdAt, verifier };
      records.push(stored);
      try {
        writeIndex();
      } catch (err) {
        const index = records.indexOf(stored);
        if (index >= 0) records.splice(index, 1);
        try {
          await removeStoredValue(slug);
        } catch {
        }
        throw err;
      }
      notifyChanged();
      return stored;
    });
  }
  function renameKey(target2, requestedName) {
    return serialize(async () => {
      await loadKeys();
      const name = cleanName(requestedName);
      if (!name) throw new Error("the new API key name is empty");
      const trimmed = target2.trim();
      const index = records.findIndex(
        (record) => record.slug === trimmed || record.name.toLowerCase() === trimmed.toLowerCase()
      );
      if (index < 0) throw new Error(`no API key named "${trimmed}"`);
      const duplicate = records.some(
        (record, i) => i !== index && record.name.toLowerCase() === name.toLowerCase()
      );
      if (duplicate) throw new Error(`an API key named "${name}" already exists`);
      const previous = records[index];
      records[index] = { ...previous, name };
      try {
        writeIndex();
      } catch (err) {
        records[index] = previous;
        throw err;
      }
      notifyChanged();
      return { ...records[index] };
    });
  }
  function revokeKey(slug) {
    return serialize(async () => {
      await loadKeys();
      const index = records.findIndex((record) => record.slug === slug);
      if (index < 0) return null;
      const removed = records[index];
      await removeStoredValue(slug);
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

  // src/ops.ts
  var evaluate = new Function("phoenix", "code", "return eval(code)");
  function bodyOf(res) {
    const text = res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  function isFetchResponse(value) {
    if (value === null || typeof value !== "object") return false;
    const record = value;
    return typeof record.status === "number" && typeof record.ok === "boolean" && typeof record.text === "function" && typeof record.json === "function" && typeof record.bytes === "function";
  }
  function tree(from, depth) {
    const root = from === void 0 || from === null ? phoenix.ui.root() : from;
    const max = Math.min(depth === void 0 || depth === null ? 4 : depth, 10);
    const nodes = [];
    const walk = (id, level) => {
      const node = phoenix.ui.node(id);
      if (!node) return;
      const { id: nodeId, kind, accessibilityId, parent, children } = node;
      nodes.push({ id: nodeId, kind, accessibilityId, parent, children });
      if (level < max) for (const child of children) walk(child, level + 1);
    };
    if (root !== null && root !== void 0) walk(root, 0);
    return nodes;
  }
  function target(path) {
    if (path === "ui.tree") {
      return {
        owner: null,
        fn: (from, depth) => tree(from, depth)
      };
    }
    if (path === "gateway.list") {
      return {
        owner: null,
        fn: () => Object.keys(phoenix.gateway).sort()
      };
    }
    if (path === "storage.keys") {
      return {
        owner: null,
        fn: () => phoenix.storage.keys().filter((key) => !key.startsWith("sunbird-mcp-"))
      };
    }
    if (path === "dispatch" || path === "enqueue") {
      return {
        owner: null,
        fn: (sig, payload) => {
          if (typeof sig !== "string" || sig.length === 0) {
            throw new Error("gateway signal name must be a non-empty string");
          }
          const gateway = phoenix.gateway;
          const handle = gateway[sig];
          if (handle === void 0) {
            throw new Error(`unknown gateway signal: ${sig}`);
          }
          return phoenix[path](handle, payload);
        }
      };
    }
    const parts = path.split(".");
    let owner = phoenix;
    for (let i = 0; i < parts.length - 1; i++) {
      owner = owner?.[parts[i]];
      if (owner === void 0 || owner === null) {
        throw new Error(`phoenix.${path} is not available`);
      }
    }
    const fn = owner[parts[parts.length - 1]];
    if (typeof fn !== "function") {
      if (fn === void 0) {
        throw new Error(`phoenix.${path} is not available`);
      }
      return { owner: null, fn: () => fn };
    }
    return { owner, fn };
  }
  async function call(path, rawArgs, responseMode) {
    const raw = rawArgs ?? [];
    if (!Array.isArray(raw)) {
      throw new Error("Op args must be an array");
    }
    const args = decodeByteMarkers(raw);
    const { owner, fn } = target(path);
    const value = await fn.apply(owner, args);
    if (isFetchResponse(value)) {
      if (responseMode === "base64") {
        return { status: value.status, ok: value.ok, bytes_base64: base64Encode(value.bytes()) };
      }
      if (responseMode === "text") {
        return { status: value.status, ok: value.ok, text: value.text() };
      }
      return { status: value.status, ok: value.ok, body: bodyOf(value) };
    }
    return encodeValue(value);
  }
  async function run(op, args) {
    switch (op) {
      case "call":
        return call(String(args.path), args.args, args.response);
      case "eval":
      case "discord_eval":
        if (typeof args.code !== "string") {
          throw new Error("Op eval code must be a string");
        }
        return encodeValue(await evaluate(phoenix, args.code));
    }
    throw new Error(`unknown op ${op}`);
  }

  // src/bridge.ts
  var DEFAULT_BRIDGE_PORT = 8787;
  var bridgePort = DEFAULT_BRIDGE_PORT;
  var boundPort = null;
  var boundUrl = null;
  var userLabel = null;
  var messageLimit = null;
  var libraryId = null;
  var running = false;
  var starting = false;
  var stopped = false;
  var generation = 0;
  var failures = 0;
  function setBridgePort(port) {
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      phoenix.log.warn(
        `sunbird-mcp: ignoring invalid bridge port ${String(port)}; keeping ${bridgePort}`
      );
      return null;
    }
    bridgePort = port;
    return bridgePort;
  }
  function callNative(name, arg) {
    if (libraryId === null) throw new Error("the native bridge is not loaded");
    const native = phoenix.native;
    if (!native) throw new Error("phoenix.native is unavailable");
    const raw = arg === void 0 ? native.call(libraryId, name) : native.call(libraryId, name, arg);
    if (typeof raw !== "string" || raw.length === 0) return null;
    return JSON.parse(raw);
  }
  var sleep = (ms) => typeof phoenix.sleep === "function" ? phoenix.sleep(ms) : Promise.resolve();
  function brief(value, limit = 200) {
    const text = typeof value === "string" ? value : String(value);
    return text.length > limit ? `${text.slice(0, limit)}\u2026` : text;
  }
  function fail(reason) {
    failures += 1;
    if (failures >= 3) {
      phoenix.log.error(
        `sunbird-mcp: native bridge loop stopped after 3 failures (${reason}); reload the plugin or press Restart bridge`
      );
      return true;
    }
    phoenix.log.warn(`sunbird-mcp: native bridge failure ${failures}/3 (${reason})`);
    return false;
  }
  async function execute(op) {
    const path = typeof op.args?.path === "string" ? ` ${op.args.path}` : "";
    phoenix.log.info(`sunbird-mcp: op ${op.tool} ${op.op}${path}`);
    const reply = await run(op.op, op.args).then(
      (value) => ({ id: op.id, ok: true, value }),
      (err) => ({ id: op.id, ok: false, error: errorText(err) })
    );
    if (reply.ok) {
      let size = 0;
      try {
        size = JSON.stringify(reply.value)?.length ?? 0;
      } catch {
        size = 0;
      }
      phoenix.log.info(`sunbird-mcp: ok ${op.tool} ${size} B`);
    } else {
      phoenix.log.warn(`sunbird-mcp: err ${op.tool}: ${brief(reply.error)}`);
    }
    return reply;
  }
  async function loop(myGeneration) {
    while (!stopped && running && myGeneration === generation && libraryId !== null) {
      let op;
      try {
        op = callNative("sunbird_mcp_next");
      } catch (err) {
        if (fail(errorText(err))) break;
        await sleep(250);
        continue;
      }
      if (!op || typeof op !== "object" || typeof op.id !== "string") {
        await sleep(20);
        continue;
      }
      failures = 0;
      const reply = await execute(op);
      try {
        const posted = callNative("sunbird_mcp_result", JSON.stringify(reply));
        if (!posted || posted.ok !== true) {
          throw new Error(posted?.error ?? "the native bridge refused the result");
        }
      } catch (err) {
        phoenix.log.warn(
          `sunbird-mcp: could not deliver the result for ${op.id}: ${brief(errorText(err))}`
        );
      }
    }
    if (myGeneration === generation) running = false;
  }
  async function startBridge() {
    if (stopped || running || starting) return;
    if (!phoenix.native) {
      phoenix.log.error(
        "sunbird-mcp: phoenix.native is unavailable; grant the native permission and accept Sunbird's prompt"
      );
      return;
    }
    starting = true;
    try {
      libraryId = await phoenix.native.load(
        "https://github.com/Kyza/sunbird-mcp/releases/latest/download/libsunbird_mcp.so",
        "49a7853f58377fba6ec10cb1df91991e28400a30850d8ef5c231f8027cdeadf8"
      );
      if (stopped) {
        try {
          callNative("sunbird_mcp_stop");
        } catch {
        }
        libraryId = null;
        return;
      }
      const reply = callNative(
        "sunbird_mcp_start",
        JSON.stringify({ port: bridgePort, keys: verifiers() })
      );
      if (!reply || reply.ok !== true) {
        throw new Error(reply?.error ?? "the native bridge did not start");
      }
      running = true;
      failures = 0;
      boundPort = typeof reply.port === "number" ? reply.port : bridgePort;
      boundUrl = typeof reply.url === "string" ? reply.url : `http://127.0.0.1:${boundPort}/mcp`;
      if (bridgePort === 0) {
        phoenix.log.warn(
          `sunbird-mcp: ephemeral bridge port ${boundPort}; MCP clients must be pointed at ${boundUrl} after every restart`
        );
      }
      const myGeneration = ++generation;
      phoenix.log.info(`sunbird-mcp: native bridge listening on ${boundUrl}`);
      void loop(myGeneration);
      void updateBridgeUser();
    } catch (err) {
      libraryId = null;
      running = false;
      boundPort = null;
      boundUrl = null;
      phoenix.log.error(`sunbird-mcp: could not start the native bridge: ${brief(errorText(err))}`);
    } finally {
      starting = false;
    }
  }
  async function updateBridgeUser() {
    if (libraryId === null || !running) return false;
    try {
      const me = await phoenix.discord.me();
      if (!me) {
        phoenix.log.warn(
          "sunbird-mcp: discord.me() returned null; the message length limit will use the 2,000/4,000 default"
        );
        return false;
      }
      const premiumType = Number(me.premium_type ?? 0) || 0;
      const payload = {
        id: String(me.id ?? ""),
        username: String(me.username ?? ""),
        global_name: me.global_name ?? null,
        premium_type: premiumType
      };
      const reply = callNative("sunbird_mcp_set_user", JSON.stringify(payload));
      if (!reply || reply.ok !== true) {
        throw new Error(reply?.error ?? "the native bridge refused the user info");
      }
      const limit = Number(reply.max_message_length) || (premiumType > 0 ? 4e3 : 2e3);
      userLabel = String(me.global_name || me.username || "unknown");
      messageLimit = limit;
      phoenix.log.info(
        `sunbird-mcp: signed in as ${userLabel} (${premiumType > 0 ? "Nitro" : "no Nitro"}, message limit ${limit} characters)`
      );
      return true;
    } catch (err) {
      phoenix.log.warn(`sunbird-mcp: could not report the signed-in user: ${brief(errorText(err))}`);
      return false;
    }
  }
  function updateBridgeKeys() {
    if (libraryId === null || !running) return;
    try {
      const reply = callNative("sunbird_mcp_set_keys", JSON.stringify({ keys: verifiers() }));
      if (!reply || reply.ok !== true) {
        throw new Error(reply?.error ?? "the native bridge refused the key list");
      }
    } catch (err) {
      phoenix.log.warn(`sunbird-mcp: could not update API key verifiers: ${brief(errorText(err))}`);
    }
  }
  function stopBridge() {
    stopped = true;
    running = false;
    generation++;
    boundPort = null;
    boundUrl = null;
    userLabel = null;
    messageLimit = null;
    if (libraryId !== null) {
      try {
        callNative("sunbird_mcp_stop");
      } catch {
      }
    }
  }
  function bridgeStatus() {
    return {
      running,
      port: boundPort ?? bridgePort,
      requestedPort: bridgePort,
      url: boundUrl ?? `http://127.0.0.1:${bridgePort}/mcp`,
      user: userLabel,
      messageLimit,
      library: libraryId,
      keys: verifiers().length
    };
  }
  async function restartBridge() {
    phoenix.log.info("sunbird-mcp: restarting the native bridge");
    stopped = true;
    generation++;
    running = false;
    if (libraryId !== null) {
      try {
        callNative("sunbird_mcp_stop");
      } catch {
      }
    }
    stopped = false;
    await startBridge();
  }

  // src/settings.ts
  var keysPanel = null;
  var namingPanel = null;
  var returnToKeys = false;
  var renameTarget = null;
  var renameTo = "";
  function closeHandle(handle) {
    if (handle === null) return;
    try {
      handle.close();
    } catch {
    }
  }
  function closeModals() {
    closeHandle(keysPanel);
    closeHandle(namingPanel);
    keysPanel = null;
    namingPanel = null;
  }
  function openModal(options) {
    return phoenix.ui.openPage({ title: options.title, sections: options.sections });
  }
  function copyText(text, what) {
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
  function namingOptions(record, saved) {
    let pendingName = record.name;
    const notice = saved ? `This is the only time API key "${record.name}" will be shown. The plugin stores only its SHA-512 verifier, so the key cannot be recovered later.` : `This key has not been saved yet. Press Save Key to store its SHA-512 verifier, or Cancel to discard it.`;
    return {
      title: `API Key "${record.name}" (Shown Once)`,
      sections: [
        {
          type: "notice",
          variant: "danger",
          title: saved ? "Copy This API Key Now" : "Save Or Discard This API Key",
          text: notice
        },
        { type: "code", title: record.name, text: record.key },
        ...saved ? [] : [
          {
            type: "field",
            title: "API Key Name",
            description: "Type a name for this key, then press Save Key.",
            value: record.name,
            onInput: (text) => {
              pendingName = text;
            }
          }
        ],
        {
          type: "buttons",
          buttons: [
            ...saved ? [] : [
              {
                label: "Save Key",
                primary: true,
                onPress: () => {
                  void saveGeneratedName(record, pendingName);
                }
              }
            ],
            {
              label: "Copy API Key Again",
              onPress: () => {
                if (copyText(record.key, `API key "${record.name}"`)) {
                  phoenix.log.info(`sunbird-mcp: copied API key "${record.name}" to the clipboard`);
                }
              }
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
              }
            }
          ]
        }
      ]
    };
  }
  function openOneTimeKeyPage(record, reopenKeys = keysPanel !== null, saved = false) {
    returnToKeys = reopenKeys;
    closeModals();
    namingPanel = openModal(namingOptions(record, saved));
  }
  async function saveGeneratedName(record, requested) {
    try {
      const reopenKeys = returnToKeys;
      const saved = await saveKey(record, requested);
      phoenix.log.info(
        `sunbird-mcp: saved API key "${saved.name}"; shown once, only its verifier is stored (${keyringInUse() ? "system keychain" : "plugin storage"})`
      );
      openOneTimeKeyPage({ ...record, ...saved }, reopenKeys, true);
    } catch (err) {
      phoenix.log.warn(
        `sunbird-mcp: could not save the API key: ${redactSecrets(errorText(err))}`
      );
    }
  }
  async function generateAndShow() {
    try {
      const record = await prepareKey();
      if (copyText(record.key, `API key "${record.name}"`)) {
        phoenix.log.info(`sunbird-mcp: copied API key "${record.name}" to the clipboard`);
      }
      openOneTimeKeyPage(record, keysPanel !== null, false);
    } catch (err) {
      phoenix.log.error(
        `sunbird-mcp: could not generate an API key: ${redactSecrets(errorText(err))}`
      );
    }
  }
  async function revokeFromPage(slug) {
    try {
      const name = await revokeKey(slug);
      if (name !== null) {
        phoenix.log.info(`sunbird-mcp: revoked API key "${name}"`);
      }
      refreshKeysPage();
    } catch (err) {
      phoenix.log.error(
        `sunbird-mcp: could not revoke the API key: ${redactSecrets(errorText(err))}`
      );
    }
  }
  async function renameFromPage() {
    try {
      if (renameTarget === null) throw new Error("no API key is selected");
      if (renameTo.trim() === "") throw new Error("type the new name first");
      const renamed = await renameKey(renameTarget, renameTo);
      phoenix.log.info(`sunbird-mcp: renamed API key to "${renamed.name}"`);
      refreshKeysPage();
    } catch (err) {
      phoenix.log.warn(
        `sunbird-mcp: could not rename the API key: ${redactSecrets(errorText(err))}`
      );
    }
  }
  function keysOptions() {
    const keys = listKeys();
    const status = bridgeStatus();
    renameTarget = keys[0]?.slug ?? null;
    renameTo = "";
    const limit = status.messageLimit ?? 0;
    const userLine = status.user ? `Signed in as ${status.user}; message limit: ${String(limit).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} characters (${limit > 2e3 ? "Nitro" : "no Nitro"})` : "Signed-in user not reported yet; message limit is 2,000 characters without Nitro or 4,000 with Nitro";
    const sections = [
      {
        type: "code",
        title: "Bridge Status",
        text: `${status.running ? `Running on ${status.url}` : `Not running (port ${status.requestedPort}; check Sunbird's log for the native bridge error)`}
${userLine}
API keys: ${keys.length} (${keyringInUse() ? "system keychain" : "plugin storage"})
API keys are shown only once, when generated. They cannot be copied or recovered here.`
      }
    ];
    if (keys.length === 0) {
      sections.push({
        type: "text",
        title: "API Keys",
        text: "No API keys yet. Generate one below."
      });
    }
    for (const record of keys) {
      sections.push({
        type: "code",
        title: record.name,
        text: `Created ${record.createdAt}
Verifier ${record.verifier.slice(0, 16)}\u2026`
      });
      sections.push({
        type: "buttons",
        buttons: [
          {
            label: `Revoke ${record.name}`,
            danger: true,
            onPress: () => {
              void revokeFromPage(record.slug);
            }
          }
        ]
      });
    }
    if (keys.length > 0) {
      sections.push({
        type: "select",
        title: "Rename API Key: Which One?",
        description: "Pick a key, type its new name below, then press Rename.",
        options: keys.map((record) => ({ label: record.name, value: record.slug })),
        value: keys[0].slug,
        onChange: (value) => {
          renameTarget = value;
        }
      });
      sections.push({
        type: "field",
        title: "Rename API Key: New Name",
        description: "Renaming changes only the label. The key itself and its verifier stay the same.",
        value: "",
        onInput: (text) => {
          renameTo = text;
        }
      });
      sections.push({
        type: "buttons",
        buttons: [
          {
            label: "Rename Selected Key",
            primary: true,
            onPress: () => {
              void renameFromPage();
            }
          }
        ]
      });
    }
    sections.push({
      type: "buttons",
      buttons: [
        {
          label: "Generate API Key",
          onPress: () => {
            void generateAndShow();
          }
        }
      ]
    });
    return { title: "sunbird-mcp API Keys", sections };
  }
  function refreshKeysPage() {
    if (keysPanel === null) return;
    closeHandle(keysPanel);
    keysPanel = openModal(keysOptions());
  }
  async function openKeysPage() {
    try {
      await loadKeys();
      closeModals();
      keysPanel = openModal(keysOptions());
    } catch (err) {
      phoenix.log.error(
        `sunbird-mcp: could not open the API key page: ${redactSecrets(errorText(err))}`
      );
    }
  }
  var settings = phoenix.settings.define({
    generate_key: {
      type: "button",
      title: "Generate API Key",
      description: "Generate an API key, copy it to the clipboard, and open the naming dialog. Nothing is stored until Save Key; Cancel discards it. The key is shown only once; only its SHA-512 verifier is stored.",
      onPress: () => {
        void generateAndShow();
      }
    },
    show_keys: {
      type: "button",
      title: "Show API Keys",
      description: "Open the API keys modal to generate, rename or revoke keys and show the bridge status. Keys cannot be shown or copied again.",
      onPress: () => {
        void openKeysPage();
      }
    },
    port: {
      type: "number",
      default: 8787,
      title: "Bridge Port",
      description: "The loopback port for /mcp and /health, from 0 to 65535. Use 0 for an ephemeral port; clients must then be pointed at the reported URL after every restart.",
      onChange: (value) => {
        const port = setBridgePort(Number(value));
        if (port === null) return;
        phoenix.log.info(
          port === 0 ? "sunbird-mcp: bridge port set to 0 (ephemeral); restarting the native bridge" : `sunbird-mcp: bridge port set to ${port}; restarting the native bridge`
        );
        void restartBridge().then(() => refreshKeysPage());
      }
    },
    restart_bridge: {
      type: "button",
      title: "Restart Bridge",
      description: "Restart the loopback MCP server on the configured port.",
      onPress: () => {
        void restartBridge().then(() => refreshKeysPage());
      }
    }
  });

  // src/index.ts
  phoenix.onUnload(() => {
    stopBridge();
  });
  setOnKeysChanged(() => updateBridgeKeys());
  if (typeof phoenix.onAccountSwitch === "function") {
    phoenix.onAccountSwitch(() => {
      void updateBridgeUser();
    });
  }
  void (async () => {
    try {
      setBridgePort(Number(settings.port ?? 8787));
      await loadKeys();
      await startBridge();
    } catch (err) {
      phoenix.log.error(`sunbird-mcp: failed to start: ${errorText(err)}`);
    }
  })();
})();
