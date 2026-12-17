// @description Control Discord from a local MCP bridge
// @version 0.3.0
// @author tester
// @permissions http discord hooks
"use strict";
(() => {
  // src/ops.ts
  var evaluate = new Function("phoenix", "code", "return eval(code)");
  function jsonSafe(value) {
    try {
      const json = JSON.stringify(value);
      return json === void 0 ? String(value) : JSON.parse(json);
    } catch {
      return String(value);
    }
  }
  function bodyOf(res) {
    const text = res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  function tree(from, depth) {
    const root = from === void 0 || from === null ? phoenix.ui.root() : from;
    const max = Math.min(depth === void 0 ? 4 : depth, 10);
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
  async function run(op, args) {
    switch (op) {
      case "http": {
        const res = await phoenix.discord.request(args.path, { method: args.method, body: args.body });
        return { status: res.status, body: bodyOf(res) };
      }
      case "ui.find":
        return phoenix.ui.find(args.match);
      case "ui.node":
        return phoenix.ui.node(args.id);
      case "ui.tree":
        return tree(args.from, args.depth);
      case "ui.dispatch":
        return phoenix.ui.dispatch(args.node, args.event, args.payload);
      case "ui.patchProps":
        return Boolean(phoenix.ui.patchProps(args.match, args.patch));
      case "discord_eval":
      // PROTOCOL.md's op name; `eval` kept as the short form
      case "eval":
        return jsonSafe(await evaluate(phoenix, args.code));
    }
    throw new Error(`unknown op ${op}`);
  }

  // node_modules/@noble/ciphers/utils.js
  function isBytes(a) {
    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
  }
  var atitle = (title) => title ? `"${title}" ` : "";
  function abool(value, title = "") {
    if (typeof value !== "boolean")
      throw new TypeError(atitle(title) + "expected boolean, got type=" + typeof value);
    return value;
  }
  function anumber(n, title = "") {
    if (typeof n !== "number")
      throw new TypeError(atitle(title) + "expected number, got " + typeof n);
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError(atitle(title) + "expected integer >= 0, got " + n);
    return n;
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
  function u32(arr) {
    return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
  }
  var isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
  function byteSwap(word) {
    return word << 24 & 4278190080 | word << 8 & 16711680 | word >>> 8 & 65280 | word >>> 24 & 255;
  }
  function byteSwap32(arr) {
    for (let i = 0; i < arr.length; i++) {
      arr[i] = byteSwap(arr[i]);
    }
    return arr;
  }
  var swap32IfBE = isLE ? (u) => u : byteSwap32;
  function overlapBytes(a, b) {
    if (!a.byteLength || !b.byteLength)
      return false;
    return a.buffer === b.buffer && // best we can do, may fail with an obscure Proxy
    a.byteOffset < b.byteOffset + b.byteLength && // a starts before b end
    b.byteOffset < a.byteOffset + a.byteLength;
  }
  function equalBytes(a, b) {
    a = abytes(a);
    b = abytes(b);
    if (a.length !== b.length)
      return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++)
      diff |= a[i] ^ b[i];
    return diff === 0;
  }
  function _checkExtraAAD(args, withAAD, start2 = 0) {
    for (let i = start2; i < args.length; i++) {
      if (isBytes(args[i]))
        throw new TypeError(withAAD ? "AAD expected as a single argument" : "AAD not supported");
    }
  }
  function _consumeEncryption(consumed) {
    if (!consumed)
      return true;
    const error = new Error("cannot encrypt() twice with same key + nonce");
    Object.defineProperty(error, "code", { value: "ERR_CIPHER_ENCRYPT_TWICE" });
    throw error;
  }
  var wrapCipher = /* @__NO_SIDE_EFFECTS__ */ (params, constructor) => {
    function wrappedCipher(key2, ...args) {
      abytes(key2, void 0, "key");
      if (params.nonceLength !== void 0) {
        const nonce = args[0];
        abytes(nonce, params.varSizeNonce ? void 0 : params.nonceLength, "nonce");
        args[0] = copyBytes(nonce);
      }
      const tagl = params.tagLength;
      const aadStart = params.nonceLength !== void 0 ? 1 : 0;
      if (!params.withAAD)
        _checkExtraAAD(args, false, aadStart);
      if (params.withAAD && args[aadStart] !== void 0)
        abytes(args[aadStart], void 0, "AAD");
      const cipher = constructor(key2, ...args);
      const checkOutput = (fnLength, output) => {
        if (output !== void 0) {
          if (fnLength !== 2)
            throw new TypeError("cipher output not supported");
          abytes(output, void 0, "output");
        }
      };
      let consumed = false;
      const wrCipher = {
        encrypt(data, output) {
          consumed = _consumeEncryption(consumed);
          abytes(data, void 0, "data");
          checkOutput(cipher.encrypt.length, output);
          return cipher.encrypt(data, output);
        },
        decrypt(data, output) {
          abytes(data, void 0, "data");
          if (tagl && data.length < tagl)
            throw new Error('"ciphertext" expected length >= tagLength=' + tagl);
          checkOutput(cipher.decrypt.length, output);
          return cipher.decrypt(data, output);
        }
      };
      return wrCipher;
    }
    Object.assign(wrappedCipher, params);
    return wrappedCipher;
  };
  function getOutput(expectedLength, out, onlyAligned = true) {
    anumber(expectedLength, "expectedLength");
    abool(onlyAligned, "onlyAligned");
    if (out === void 0)
      return new Uint8Array(expectedLength);
    abytes(out, expectedLength, "output");
    if (onlyAligned && !isAligned32(out))
      throw new Error("invalid output, must be aligned");
    return out;
  }
  function isAligned32(bytes) {
    return bytes.byteOffset % 4 === 0;
  }
  function copyBytes(bytes) {
    abytes(bytes);
    const res = new Uint8Array(bytes.length);
    res.set(bytes);
    return res;
  }

  // node_modules/@noble/ciphers/_arx.js
  function rotl(a, b) {
    return a << b | a >>> 32 - b;
  }
  function _getPoly1305Output(length, output, key2, nonce, AAD) {
    const out = getOutput(length, output, false);
    if (output && (overlapBytes(out, key2) || overlapBytes(out, nonce)))
      throw new RangeError("output overlapping key or nonce is not supported");
    if (output && AAD && overlapBytes(out, AAD))
      throw new RangeError("output overlapping AAD is not supported");
    return out;
  }

  // node_modules/@noble/ciphers/_poly1305.js
  var TWO_22 = 4194304;
  var INV_22 = 1 / 4194304;
  var INV_32 = 1 / 4294967296;
  function polyCarryFold(st, off) {
    let c = 0;
    for (let i = 0; i < 5; i++) {
      const v = st[off + i] + c;
      c = Math.floor(v * INV_22);
      st[off + i] = v - c * TWO_22;
    }
    let h5 = st[off + 5] + c;
    c = Math.floor(h5 / 1048576);
    st[off + 5] = h5 - c * 1048576;
    let h0 = st[off] + c * 5;
    c = Math.floor(h0 * INV_22);
    st[off] = h0 - c * TWO_22;
    for (let i = 1; i < 5; i++) {
      const v = st[off + i] + c;
      c = v >>> 22;
      st[off + i] = v & 4194303;
    }
    h5 = st[off + 5] + c;
    c = h5 >>> 20;
    st[off + 5] = h5 & 1048575;
    h0 = st[off] + c * 5;
    c = h0 >>> 22;
    st[off] = h0 & 4194303;
    st[off + 1] += c;
  }
  function _polyInitR2(st) {
    const r0 = st[6];
    const r1 = st[7];
    const r2 = st[8];
    const r3 = st[9];
    const r4 = st[10];
    const r5 = st[11];
    const s1 = 20 * r1;
    const s2 = 20 * r2;
    const s3 = 20 * r3;
    const s4 = 20 * r4;
    const s5 = 20 * r5;
    st[12] = r0 * r0 + r1 * s5 + r2 * s4 + r3 * s3 + r4 * s2 + r5 * s1;
    st[13] = r0 * r1 + r1 * r0 + r2 * s5 + r3 * s4 + r4 * s3 + r5 * s2;
    st[14] = r0 * r2 + r1 * r1 + r2 * r0 + r3 * s5 + r4 * s4 + r5 * s3;
    st[15] = r0 * r3 + r1 * r2 + r2 * r1 + r3 * r0 + r4 * s5 + r5 * s4;
    st[16] = r0 * r4 + r1 * r3 + r2 * r2 + r3 * r1 + r4 * r0 + r5 * s5;
    st[17] = r0 * r5 + r1 * r4 + r2 * r3 + r3 * r2 + r4 * r1 + r5 * r0;
    polyCarryFold(st, 12);
  }
  function _polyBlocks2Way(st, m32, n32) {
    let h0 = st[0];
    let h1 = st[1];
    let h2 = st[2];
    let h3 = st[3];
    let h4 = st[4];
    let h5 = st[5];
    const r0 = st[6];
    const r1 = st[7];
    const r2 = st[8];
    const r3 = st[9];
    const r4 = st[10];
    const r5 = st[11];
    const q0 = st[12];
    const q1 = st[13];
    const q2 = st[14];
    const q3 = st[15];
    const q4 = st[16];
    const q5 = st[17];
    const s1 = 20 * r1;
    const s2 = 20 * r2;
    const s3 = 20 * r3;
    const s4 = 20 * r4;
    const s5 = 20 * r5;
    const p1 = 20 * q1;
    const p2 = 20 * q2;
    const p3 = 20 * q3;
    const p4 = 20 * q4;
    const p5 = 20 * q5;
    for (let i = 0; i < n32; i += 8) {
      const a0 = m32[i];
      const a1 = m32[i + 1];
      const a2 = m32[i + 2];
      const a3 = m32[i + 3];
      const b0 = m32[i + 4];
      const b1 = m32[i + 5];
      const b2 = m32[i + 6];
      const b3 = m32[i + 7];
      h0 += a0 & 4194303;
      h1 += (a0 >>> 22 | a1 << 10) & 4194303;
      h2 += (a1 >>> 12 | a2 << 20) & 4194303;
      h3 += a2 >>> 2 & 4194303;
      h4 += (a2 >>> 24 | a3 << 8) & 4194303;
      h5 += a3 >>> 14 | 262144;
      const m0 = b0 & 4194303;
      const m1 = (b0 >>> 22 | b1 << 10) & 4194303;
      const m2 = (b1 >>> 12 | b2 << 20) & 4194303;
      const m3 = b2 >>> 2 & 4194303;
      const m4 = (b2 >>> 24 | b3 << 8) & 4194303;
      const m5 = b3 >>> 14 | 262144;
      const d0 = h0 * q0 + h1 * p5 + h2 * p4 + h3 * p3 + h4 * p2 + h5 * p1 + m0 * r0 + m1 * s5 + m2 * s4 + m3 * s3 + m4 * s2 + m5 * s1;
      const d1 = h0 * q1 + h1 * q0 + h2 * p5 + h3 * p4 + h4 * p3 + h5 * p2 + m0 * r1 + m1 * r0 + m2 * s5 + m3 * s4 + m4 * s3 + m5 * s2;
      const d2 = h0 * q2 + h1 * q1 + h2 * q0 + h3 * p5 + h4 * p4 + h5 * p3 + m0 * r2 + m1 * r1 + m2 * r0 + m3 * s5 + m4 * s4 + m5 * s3;
      const d3 = h0 * q3 + h1 * q2 + h2 * q1 + h3 * q0 + h4 * p5 + h5 * p4 + m0 * r3 + m1 * r2 + m2 * r1 + m3 * r0 + m4 * s5 + m5 * s4;
      const d4 = h0 * q4 + h1 * q3 + h2 * q2 + h3 * q1 + h4 * q0 + h5 * p5 + m0 * r4 + m1 * r3 + m2 * r2 + m3 * r1 + m4 * r0 + m5 * s5;
      const d5 = h0 * q5 + h1 * q4 + h2 * q3 + h3 * q2 + h4 * q1 + h5 * q0 + m0 * r5 + m1 * r4 + m2 * r3 + m3 * r2 + m4 * r1 + m5 * r0;
      const c0 = d0 * INV_22 | 0;
      const c1 = d1 * INV_22 | 0;
      const c2 = d2 * INV_22 | 0;
      const c3 = d3 * INV_22 | 0;
      const c4 = d4 * INV_22 | 0;
      const c5 = d5 * INV_22 | 0;
      const t0 = (d0 & 4194303) + c5 * 20;
      const t1 = (d1 & 4194303) + c0;
      const t2 = (d2 & 4194303) + c1;
      const t3 = (d3 & 4194303) + c2;
      const t4 = (d4 & 4194303) + c3;
      const t5 = (d5 & 4194303) + c4;
      h0 = (t0 & 4194303) + (t5 >>> 22) * 20;
      h1 = (t1 & 4194303) + (t0 >>> 22);
      h2 = (t2 & 4194303) + (t1 >>> 22);
      h3 = (t3 & 4194303) + (t2 >>> 22);
      h4 = (t4 & 4194303) + (t3 >>> 22);
      h5 = (t5 & 4194303) + (t4 >>> 22);
    }
    st[0] = h0;
    st[1] = h1;
    st[2] = h2;
    st[3] = h3;
    st[4] = h4;
    st[5] = h5;
  }
  function _polyStep1(st, w0, w1, w2, w3, hibit = 262144) {
    const r0 = st[6];
    const r1 = st[7];
    const r2 = st[8];
    const r3 = st[9];
    const r4 = st[10];
    const r5 = st[11];
    const s1 = 20 * r1;
    const s2 = 20 * r2;
    const s3 = 20 * r3;
    const s4 = 20 * r4;
    const s5 = 20 * r5;
    const h0 = st[0] + (w0 & 4194303);
    const h1 = st[1] + ((w0 >>> 22 | w1 << 10) & 4194303);
    const h2 = st[2] + ((w1 >>> 12 | w2 << 20) & 4194303);
    const h3 = st[3] + (w2 >>> 2 & 4194303);
    const h4 = st[4] + ((w2 >>> 24 | w3 << 8) & 4194303);
    const h5 = st[5] + (w3 >>> 14 | hibit);
    const d0 = h0 * r0 + h1 * s5 + h2 * s4 + h3 * s3 + h4 * s2 + h5 * s1;
    const d1 = h0 * r1 + h1 * r0 + h2 * s5 + h3 * s4 + h4 * s3 + h5 * s2;
    const d2 = h0 * r2 + h1 * r1 + h2 * r0 + h3 * s5 + h4 * s4 + h5 * s3;
    const d3 = h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * s5 + h5 * s4;
    const d4 = h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0 + h5 * s5;
    const d5 = h0 * r5 + h1 * r4 + h2 * r3 + h3 * r2 + h4 * r1 + h5 * r0;
    const c0 = d0 * INV_22 | 0;
    const c1 = d1 * INV_22 | 0;
    const c2 = d2 * INV_22 | 0;
    const c3 = d3 * INV_22 | 0;
    const c4 = d4 * INV_22 | 0;
    const c5 = d5 * INV_22 | 0;
    const t0 = (d0 & 4194303) + c5 * 20;
    const t1 = (d1 & 4194303) + c0;
    const t2 = (d2 & 4194303) + c1;
    const t3 = (d3 & 4194303) + c2;
    const t4 = (d4 & 4194303) + c3;
    const t5 = (d5 & 4194303) + c4;
    st[0] = (t0 & 4194303) + (t5 >>> 22) * 20;
    st[1] = (t1 & 4194303) + (t0 >>> 22);
    st[2] = (t2 & 4194303) + (t1 >>> 22);
    st[3] = (t3 & 4194303) + (t2 >>> 22);
    st[4] = (t4 & 4194303) + (t3 >>> 22);
    st[5] = (t5 & 4194303) + (t4 >>> 22);
  }
  function _polyInitKey(st, k0, k1, k2, k3, wantR2) {
    k0 &= 268435455;
    k1 &= 268435452;
    k2 &= 268435452;
    k3 &= 268435452;
    st.fill(0, 0, 6);
    st[6] = k0 & 4194303;
    st[7] = (k0 >>> 22 | k1 << 10) & 4194303;
    st[8] = (k1 >>> 12 | k2 << 20) & 4194303;
    st[9] = k2 >>> 2 & 4194303;
    st[10] = (k2 >>> 24 | k3 << 8) & 4194303;
    st[11] = k3 >>> 14;
    if (wantR2)
      _polyInitR2(st);
  }
  function _polyFinalize(st, pad, out, off) {
    polyCarryFold(st, 0);
    let h0 = st[0];
    let h1 = st[1];
    let h2 = st[2];
    let h3 = st[3];
    let h4 = st[4];
    let h5 = st[5];
    let g0 = h0 + 5;
    let c = g0 >>> 22;
    g0 &= 4194303;
    let g1 = h1 + c;
    c = g1 >>> 22;
    g1 &= 4194303;
    let g2 = h2 + c;
    c = g2 >>> 22;
    g2 &= 4194303;
    let g3 = h3 + c;
    c = g3 >>> 22;
    g3 &= 4194303;
    let g4 = h4 + c;
    c = g4 >>> 22;
    g4 &= 4194303;
    let g5 = h5 + c;
    c = g5 >>> 20;
    g5 &= 1048575;
    const mask = -c;
    const nmask = ~mask;
    h0 = h0 & nmask | g0 & mask;
    h1 = h1 & nmask | g1 & mask;
    h2 = h2 & nmask | g2 & mask;
    h3 = h3 & nmask | g3 & mask;
    h4 = h4 & nmask | g4 & mask;
    h5 = h5 & nmask | g5 & mask;
    let f = 0;
    for (let i = 0; i < 4; i++) {
      const oi = i === 0 ? (h0 | h1 << 22) >>> 0 : i === 1 ? (h1 >>> 10 | h2 << 12) >>> 0 : i === 2 ? (h2 >>> 20 | h3 << 2 | h4 << 24) >>> 0 : (h4 >>> 8 | h5 << 14) >>> 0;
      f = oi + pad[i] + Math.floor(f * INV_32);
      const w = f | 0;
      out[off + i * 4] = w;
      out[off + i * 4 + 1] = w >>> 8;
      out[off + i * 4 + 2] = w >>> 16;
      out[off + i * 4 + 3] = w >>> 24;
    }
  }

  // node_modules/@noble/ciphers/chacha.js
  function chachaCore(s, k, n, out, cnt, rounds = 20) {
    let y00 = s[0], y01 = s[1], y02 = s[2], y03 = s[3], y04 = k[0], y05 = k[1], y06 = k[2], y07 = k[3], y08 = k[4], y09 = k[5], y10 = k[6], y11 = k[7], y12 = cnt, y13 = n[0], y14 = n[1], y15 = n[2];
    let x00 = y00, x01 = y01, x02 = y02, x03 = y03, x04 = y04, x05 = y05, x06 = y06, x07 = y07, x08 = y08, x09 = y09, x10 = y10, x11 = y11, x12 = y12, x13 = y13, x14 = y14, x15 = y15;
    for (let r = 0; r < rounds; r += 2) {
      x00 = x00 + x04 | 0;
      x12 = rotl(x12 ^ x00, 16);
      x08 = x08 + x12 | 0;
      x04 = rotl(x04 ^ x08, 12);
      x00 = x00 + x04 | 0;
      x12 = rotl(x12 ^ x00, 8);
      x08 = x08 + x12 | 0;
      x04 = rotl(x04 ^ x08, 7);
      x01 = x01 + x05 | 0;
      x13 = rotl(x13 ^ x01, 16);
      x09 = x09 + x13 | 0;
      x05 = rotl(x05 ^ x09, 12);
      x01 = x01 + x05 | 0;
      x13 = rotl(x13 ^ x01, 8);
      x09 = x09 + x13 | 0;
      x05 = rotl(x05 ^ x09, 7);
      x02 = x02 + x06 | 0;
      x14 = rotl(x14 ^ x02, 16);
      x10 = x10 + x14 | 0;
      x06 = rotl(x06 ^ x10, 12);
      x02 = x02 + x06 | 0;
      x14 = rotl(x14 ^ x02, 8);
      x10 = x10 + x14 | 0;
      x06 = rotl(x06 ^ x10, 7);
      x03 = x03 + x07 | 0;
      x15 = rotl(x15 ^ x03, 16);
      x11 = x11 + x15 | 0;
      x07 = rotl(x07 ^ x11, 12);
      x03 = x03 + x07 | 0;
      x15 = rotl(x15 ^ x03, 8);
      x11 = x11 + x15 | 0;
      x07 = rotl(x07 ^ x11, 7);
      x00 = x00 + x05 | 0;
      x15 = rotl(x15 ^ x00, 16);
      x10 = x10 + x15 | 0;
      x05 = rotl(x05 ^ x10, 12);
      x00 = x00 + x05 | 0;
      x15 = rotl(x15 ^ x00, 8);
      x10 = x10 + x15 | 0;
      x05 = rotl(x05 ^ x10, 7);
      x01 = x01 + x06 | 0;
      x12 = rotl(x12 ^ x01, 16);
      x11 = x11 + x12 | 0;
      x06 = rotl(x06 ^ x11, 12);
      x01 = x01 + x06 | 0;
      x12 = rotl(x12 ^ x01, 8);
      x11 = x11 + x12 | 0;
      x06 = rotl(x06 ^ x11, 7);
      x02 = x02 + x07 | 0;
      x13 = rotl(x13 ^ x02, 16);
      x08 = x08 + x13 | 0;
      x07 = rotl(x07 ^ x08, 12);
      x02 = x02 + x07 | 0;
      x13 = rotl(x13 ^ x02, 8);
      x08 = x08 + x13 | 0;
      x07 = rotl(x07 ^ x08, 7);
      x03 = x03 + x04 | 0;
      x14 = rotl(x14 ^ x03, 16);
      x09 = x09 + x14 | 0;
      x04 = rotl(x04 ^ x09, 12);
      x03 = x03 + x04 | 0;
      x14 = rotl(x14 ^ x03, 8);
      x09 = x09 + x14 | 0;
      x04 = rotl(x04 ^ x09, 7);
    }
    let oi = 0;
    out[oi++] = y00 + x00 | 0;
    out[oi++] = y01 + x01 | 0;
    out[oi++] = y02 + x02 | 0;
    out[oi++] = y03 + x03 | 0;
    out[oi++] = y04 + x04 | 0;
    out[oi++] = y05 + x05 | 0;
    out[oi++] = y06 + x06 | 0;
    out[oi++] = y07 + x07 | 0;
    out[oi++] = y08 + x08 | 0;
    out[oi++] = y09 + x09 | 0;
    out[oi++] = y10 + x10 | 0;
    out[oi++] = y11 + x11 | 0;
    out[oi++] = y12 + x12 | 0;
    out[oi++] = y13 + x13 | 0;
    out[oi++] = y14 + x14 | 0;
    out[oi++] = y15 + x15 | 0;
  }
  var SIGMA32 = /* @__PURE__ */ Uint32Array.of(1634760805, 857760878, 2036477234, 1797285236);
  var AEAD_K = /* @__PURE__ */ new Uint32Array(8);
  var AEAD_N = /* @__PURE__ */ new Uint32Array(3);
  var AEAD_I = /* @__PURE__ */ new Uint32Array(4);
  var AEAD_I1 = /* @__PURE__ */ (() => AEAD_I.subarray(1))();
  var BLK_U8 = /* @__PURE__ */ new Uint8Array(64);
  var BLK_U32 = /* @__PURE__ */ (() => new Uint32Array(BLK_U8.buffer))();
  var CHUNK_U8 = /* @__PURE__ */ new Uint8Array(4096);
  var CHUNK_I32 = /* @__PURE__ */ (() => new Int32Array(CHUNK_U8.buffer))();
  var POLY_ST = /* @__PURE__ */ new Float64Array(18);
  var POLY_PAD = /* @__PURE__ */ new Uint32Array(4);
  var TAG_BUF = /* @__PURE__ */ new Uint8Array(16);
  function i32le(b, i) {
    return b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24;
  }
  var MAX_AEAD_LENGTH = 4294967294 * 64;
  function checkAeadLength(len) {
    if (len > MAX_AEAD_LENGTH)
      throw new Error("arx: counter overflow");
  }
  function loadAeadKeyNonce(key2, nonce, isX) {
    if (key2.length !== 32)
      abytes(key2, 32, "arx key");
    for (let i = 0; i < 8; i++)
      AEAD_K[i] = i32le(key2, i * 4);
    if (isX) {
      if (nonce.length !== 24)
        throw new Error("arx: extended nonce must be 24 bytes");
      for (let i = 0; i < 4; i++)
        AEAD_I[i] = i32le(nonce, i * 4);
      chachaCore(SIGMA32, AEAD_K, AEAD_I1, BLK_U32, AEAD_I[0]);
      AEAD_K[0] = BLK_U32[0] - SIGMA32[0] | 0;
      AEAD_K[1] = BLK_U32[1] - SIGMA32[1] | 0;
      AEAD_K[2] = BLK_U32[2] - SIGMA32[2] | 0;
      AEAD_K[3] = BLK_U32[3] - SIGMA32[3] | 0;
      AEAD_K[4] = BLK_U32[12] - AEAD_I[0] | 0;
      AEAD_K[5] = BLK_U32[13] - AEAD_I[1] | 0;
      AEAD_K[6] = BLK_U32[14] - AEAD_I[2] | 0;
      AEAD_K[7] = BLK_U32[15] - AEAD_I[3] | 0;
      AEAD_N[0] = 0;
      AEAD_N[1] = i32le(nonce, 16);
      AEAD_N[2] = i32le(nonce, 20);
    } else {
      if (nonce.length !== 12)
        throw new Error("arx: nonce must be 12 or 16 bytes");
      AEAD_N[0] = i32le(nonce, 0);
      AEAD_N[1] = i32le(nonce, 4);
      AEAD_N[2] = i32le(nonce, 8);
    }
  }
  function xorAeadPayload(src, dst) {
    const len = src.length;
    const fullBytes = len - len % 64;
    let cnt = 1;
    if (fullBytes > 0) {
      if (isLE && ((src.byteOffset | dst.byteOffset) & 3) === 0) {
        const d32 = u32(src);
        const o32 = u32(dst);
        const fullWords = fullBytes / 4;
        for (let p = 0; p < fullWords; p += 16, cnt++) {
          chachaCore(SIGMA32, AEAD_K, AEAD_N, BLK_U32, cnt);
          for (let j = 0; j < 16; j++)
            o32[p + j] = d32[p + j] ^ BLK_U32[j];
        }
      } else {
        for (let pos = 0; pos < fullBytes; pos += 64, cnt++) {
          chachaCore(SIGMA32, AEAD_K, AEAD_N, BLK_U32, cnt);
          if (!isLE)
            swap32IfBE(BLK_U32);
          for (let j = 0; j < 64; j++)
            dst[pos + j] = src[pos + j] ^ BLK_U8[j];
        }
      }
    }
    const rem = len - fullBytes;
    if (rem > 0) {
      chachaCore(SIGMA32, AEAD_K, AEAD_N, BLK_U32, cnt);
      if (!isLE)
        swap32IfBE(BLK_U32);
      for (let j = 0; j < rem; j++)
        dst[fullBytes + j] = src[fullBytes + j] ^ BLK_U8[j];
    }
  }
  function absorbPadded(buf) {
    const len = buf.length;
    let pos = 0;
    if (len >= 128 && isLE) {
      const full32 = len - len % 32;
      if ((buf.byteOffset & 3) === 0) {
        _polyBlocks2Way(POLY_ST, new Int32Array(buf.buffer, buf.byteOffset, full32 / 4), full32 / 4);
        pos = full32;
      } else {
        for (; pos < full32; ) {
          const take = Math.min(4096, full32 - pos);
          CHUNK_U8.set(buf.subarray(pos, pos + take));
          _polyBlocks2Way(POLY_ST, CHUNK_I32, take >>> 2);
          pos += take;
        }
        CHUNK_I32.fill(0);
      }
    }
    const full16 = len - len % 16;
    for (; pos < full16; pos += 16) {
      _polyStep1(POLY_ST, i32le(buf, pos), i32le(buf, pos + 4), i32le(buf, pos + 8), i32le(buf, pos + 12));
    }
    const rem = len - full16;
    if (rem > 0) {
      BLK_U32.fill(0, 0, 4);
      for (let j = 0; j < rem; j++)
        BLK_U8[j] = buf[full16 + j];
      _polyStep1(POLY_ST, i32le(BLK_U8, 0), i32le(BLK_U8, 4), i32le(BLK_U8, 8), i32le(BLK_U8, 12));
    }
  }
  function computeTag(ct, aad, tagOut, off, authKey) {
    const aadLen = aad ? aad.length : 0;
    const wantR2 = isLE && (ct.length >= 128 || aadLen >= 128);
    if (authKey) {
      for (let i = 0; i < 4; i++)
        POLY_PAD[i] = i32le(authKey, 16 + i * 4) >>> 0;
      _polyInitKey(POLY_ST, i32le(authKey, 0), i32le(authKey, 4), i32le(authKey, 8), i32le(authKey, 12), wantR2);
    } else {
      chachaCore(SIGMA32, AEAD_K, AEAD_N, BLK_U32, 0);
      POLY_PAD[0] = BLK_U32[4];
      POLY_PAD[1] = BLK_U32[5];
      POLY_PAD[2] = BLK_U32[6];
      POLY_PAD[3] = BLK_U32[7];
      _polyInitKey(POLY_ST, BLK_U32[0] | 0, BLK_U32[1] | 0, BLK_U32[2] | 0, BLK_U32[3] | 0, wantR2);
    }
    if (aadLen > 0)
      absorbPadded(aad);
    if (ct.length > 0)
      absorbPadded(ct);
    _polyStep1(POLY_ST, aadLen | 0, Math.floor(aadLen / 4294967296) | 0, ct.length | 0, Math.floor(ct.length / 4294967296) | 0);
    _polyFinalize(POLY_ST, POLY_PAD, tagOut, off);
  }
  function wipeAead(clearTag) {
    AEAD_K.fill(0);
    AEAD_N.fill(0);
    AEAD_I.fill(0);
    BLK_U32.fill(0);
    POLY_ST.fill(0);
    POLY_PAD.fill(0);
    if (clearTag)
      TAG_BUF.fill(0);
  }
  function pinAAD(AAD) {
    return AAD === void 0 ? void 0 : abytes(AAD, void 0, "AAD").subarray(0, AAD.length);
  }
  function makeAead(isX) {
    return (key2, nonce, AAD, ...extra) => {
      _checkExtraAAD(extra, true);
      return {
        encrypt(plaintext, output) {
          const aad = pinAAD(AAD);
          const plength = plaintext.length;
          checkAeadLength(plength);
          const out = _getPoly1305Output(plength + 16, output, key2, nonce, aad);
          const oPlain = out.subarray(0, plength);
          try {
            loadAeadKeyNonce(key2, nonce, isX);
            let src = plaintext;
            if (output && overlapBytes(plaintext, oPlain) && plaintext.byteOffset < oPlain.byteOffset) {
              oPlain.set(plaintext);
              src = oPlain;
            }
            xorAeadPayload(src, oPlain);
            computeTag(oPlain, aad, out, plength);
            return out;
          } finally {
            wipeAead(false);
          }
        },
        decrypt(ciphertext, output) {
          const aad = pinAAD(AAD);
          const plength = ciphertext.length - 16;
          checkAeadLength(plength);
          const out = _getPoly1305Output(plength, output, key2, nonce);
          const data = ciphertext.subarray(0, plength);
          const passedTag = ciphertext.subarray(plength);
          try {
            loadAeadKeyNonce(key2, nonce, isX);
            computeTag(data, aad, TAG_BUF, 0);
            if (!equalBytes(passedTag, TAG_BUF))
              throw new Error("invalid tag");
            let src = data;
            if (output && overlapBytes(data, out) && data.byteOffset < out.byteOffset) {
              out.set(data);
              src = out;
            }
            xorAeadPayload(src, out);
            return out;
          } finally {
            wipeAead(true);
          }
        }
      };
    };
  }
  var chacha20poly1305 = /* @__PURE__ */ wrapCipher(
    { blockSize: 64, nonceLength: 12, tagLength: 16, withAAD: true },
    /* @__PURE__ */ makeAead(false)
  );

  // node_modules/@noble/hashes/utils.js
  function isBytes2(a) {
    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
  }
  var atitle2 = (title) => title ? `"${title}" ` : "";
  var hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  function anumber2(n, title = "") {
    if (typeof n !== "number")
      throw new TypeError(atitle2(title) + "expected number, got " + typeof n);
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError(atitle2(title) + "expected integer >= 0, got " + n);
    return n;
  }
  function _checkOutputLength(length, title = "outputLen") {
    anumber2(length, title);
    if (length >= 2 ** 29)
      throw new RangeError(atitle2(title) + "expected fewer than 2^29 bytes");
    return length;
  }
  function abool2(value, title = "") {
    if (typeof value !== "boolean")
      throw new TypeError(atitle2(title) + "expected boolean, got type=" + typeof value);
    return value;
  }
  function abytes2(value, length, title = "") {
    if (isBytes2(value) && (length === void 0 || value.length === length))
      return value;
    if (length !== void 0)
      anumber2(length, "length");
    const bytes = isBytes2(value);
    const ofLen = length !== void 0 ? ` of length ${length}` : "";
    const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
    const message = atitle2(title) + "expected Uint8Array" + ofLen + ", got " + got;
    if (!bytes)
      throw new TypeError(message);
    throw new RangeError(message);
  }
  function ahash(h) {
    if (typeof h !== "function" || typeof h.create !== "function")
      throw new TypeError("expected hash wrapped by utils.createHasher");
    if (Object.prototype.hasOwnProperty.call(h, "tupleMode") && h.tupleMode)
      throw new TypeError("expected a byte-stream hash");
    anumber2(h.outputLen);
    anumber2(h.blockLen);
    if (h.outputLen < 1 || h.blockLen < 1)
      throw new Error("hash blockLen / outputLen must be >= 1");
  }
  var aobject = (value, label) => {
    if (value === null || typeof value !== "object" || Array.isArray(value) || Object.prototype.toString.call(value) !== "[object Object]")
      throw new TypeError(atitle2(label === "object" ? "" : label) + "expected object, got type=" + typeof value);
  };
  var aopts = (value, label) => {
    aobject(value, label);
    if (ArrayBuffer.isView(value))
      throw new TypeError(`"${label}" expected object, got ArrayBuffer view`);
    if (hasOwn(value, "__proto__"))
      throw new TypeError(`"${label}.__proto__" is not allowed`);
  };
  function aexists(instance, checkFinished = true) {
    if (checkFinished !== true && checkFinished !== false)
      throw new TypeError('"checkFinished" expected boolean, got type=' + typeof checkFinished);
    if (instance.destroyed)
      throw new Error("hash was destroyed");
    if (checkFinished && instance.finished)
      throw new Error("digest() was already called");
  }
  function aoutput(out, instance) {
    abytes2(out, void 0, "output");
    const min = instance.outputLen;
    if (!(out.length >= min)) {
      throw new RangeError('"output" expected length >= ' + min);
    }
  }
  function clean2(...arrays) {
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
    abytes2(bytes);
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
  function asciiToBase16(ch) {
    return ch >= 48 && ch <= 57 ? ch - 48 : ch >= 65 && ch <= 70 ? ch - (65 - 10) : ch >= 97 && ch <= 102 ? ch - (97 - 10) : void 0;
  }
  function hexToBytes(hex) {
    if (typeof hex !== "string")
      throw new TypeError("hex string expected, got " + typeof hex);
    if (hasHexBuiltin) {
      try {
        return Uint8Array.fromHex(hex);
      } catch (error) {
        if (error instanceof SyntaxError)
          throw new RangeError(error.message);
        throw error;
      }
    }
    const hl = hex.length;
    const al = hl / 2;
    if (hl % 2)
      throw new RangeError("hex string expected, got unpadded hex of length " + hl);
    const array = new Uint8Array(al);
    for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
      const n1 = asciiToBase16(hex.charCodeAt(hi));
      const n2 = asciiToBase16(hex.charCodeAt(hi + 1));
      if (n1 === void 0 || n2 === void 0) {
        const char = hex[hi] + hex[hi + 1];
        throw new RangeError('hex string expected, got non-hex character "' + char + '" at index ' + hi);
      }
      array[ai] = n1 * 16 + n2;
    }
    return array;
  }
  function utf8ToBytes(str) {
    if (typeof str !== "string")
      throw new TypeError("string expected");
    const encoded = new TextEncoder().encode(str);
    try {
      return new Uint8Array(encoded);
    } finally {
      clean2(encoded);
    }
  }
  function kdfInputToBytes(data, errorTitle = "") {
    if (typeof data === "string")
      return utf8ToBytes(data);
    return abytes2(data, void 0, errorTitle);
  }
  function checkOpts2(defaults, opts, title = "opts", keys = []) {
    aopts(defaults, "defaults");
    if (opts !== void 0)
      aopts(opts, title);
    const merged = Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts);
    if (opts === void 0)
      return merged;
    const proto = Object.getPrototypeOf(opts);
    if ((proto === Object.prototype || proto === null) && Object.getOwnPropertyNames(opts).length === Object.keys(opts).length)
      return merged;
    for (const k of keys.concat(Object.keys(defaults))) {
      if (hasOwn(opts, k)) {
        if (!Object.prototype.propertyIsEnumerable.call(opts, k))
          merged[k] = opts[k];
      } else if (k in opts) {
        for (let p = proto; p !== null; p = Object.getPrototypeOf(p)) {
          if (!hasOwn(p, k))
            continue;
          if (p === Object.prototype)
            break;
          throw new TypeError(`"${k}" option must be an own property`);
        }
      }
    }
    return merged;
  }
  function _hashOnce(hash, message) {
    try {
      _checkOutputLength(hash.outputLen);
      return hash.update(message).digest();
    } catch (error) {
      hash.destroy();
      throw error;
    }
  }
  function _digestOutput(hash) {
    let out;
    try {
      out = new Uint8Array(_checkOutputLength(hash.outputLen));
      hash.digestInto(out);
      return out;
    } catch (error) {
      if (out)
        clean2(out);
      hash.destroy();
      throw error;
    }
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

  // node_modules/@noble/hashes/hmac.js
  var _HMAC = class {
    oHash;
    iHash;
    blockLen;
    outputLen;
    canXOF = false;
    finished = false;
    destroyed = false;
    constructor(hash, key2) {
      ahash(hash);
      abytes2(key2, void 0, "key");
      this.iHash = hash.create();
      if (typeof this.iHash.update !== "function")
        throw new Error("expected Hash instance");
      this.blockLen = this.iHash.blockLen;
      this.outputLen = this.iHash.outputLen;
      const blockLen = this.blockLen;
      const pad = new Uint8Array(blockLen);
      let hashedKey;
      let oHash;
      try {
        if (key2.length > blockLen) {
          const keyHash = hash.create();
          try {
            hashedKey = new Uint8Array(_checkOutputLength(keyHash.outputLen));
            keyHash.update(key2).digestInto(hashedKey);
          } finally {
            keyHash.destroy();
          }
        }
        pad.set(hashedKey ?? key2);
        for (let i = 0; i < pad.length; i++)
          pad[i] ^= 54;
        this.iHash.update(pad);
        this.oHash = oHash = hash.create();
        for (let i = 0; i < pad.length; i++)
          pad[i] ^= 54 ^ 92;
        oHash.update(pad);
      } catch (error) {
        this.iHash.destroy();
        oHash?.destroy();
        throw error;
      } finally {
        clean2(pad);
        if (hashedKey)
          clean2(hashedKey);
      }
    }
    update(buf) {
      aexists(this);
      this.iHash.update(buf);
      return this;
    }
    digestInto(out) {
      aexists(this);
      aoutput(out, this);
      this.finished = true;
      const buf = out.subarray(0, this.outputLen);
      this.iHash.digestInto(buf);
      this.oHash.update(buf);
      this.oHash.digestInto(buf);
      this.destroy();
    }
    digest() {
      aexists(this);
      return _digestOutput(this);
    }
    _cloneInto(to) {
      const existing = to;
      to ||= Object.create(Object.getPrototypeOf(this), {});
      const { oHash, iHash, finished, destroyed, blockLen, outputLen, canXOF } = this;
      to = to;
      to.finished = finished;
      to.destroyed = destroyed;
      to.blockLen = blockLen;
      to.outputLen = outputLen;
      to.canXOF = canXOF;
      to.oHash = oHash._cloneInto(existing?.oHash);
      to.iHash = iHash._cloneInto(existing?.iHash);
      return to;
    }
    clone() {
      return this._cloneInto();
    }
    destroy() {
      this.destroyed = true;
      this.oHash.destroy();
      this.iHash.destroy();
    }
  };
  var hmac = /* @__PURE__ */ (() => {
    const hmac_ = ((hash, key2, message) => _hashOnce(new _HMAC(hash, key2), message));
    hmac_.create = (hash, key2) => new _HMAC(hash, key2);
    return hmac_;
  })();

  // node_modules/@noble/hashes/pbkdf2.js
  function pbkdf2Init(hash, _password, _salt, _opts) {
    ahash(hash);
    const opts = checkOpts2({ dkLen: 32, asyncTick: 10 }, _opts, "opts", ["c"]);
    const { c, dkLen, asyncTick } = opts;
    anumber2(c, "c");
    anumber2(dkLen, "dkLen");
    anumber2(asyncTick, "asyncTick");
    if (c < 1)
      throw new Error('"c" (iterations) must be >= 1');
    if (dkLen < 1)
      throw new RangeError('"dkLen" must be >= 1');
    if (dkLen > (2 ** 32 - 1) * hash.outputLen)
      throw new RangeError("derived key too long");
    _checkOutputLength(dkLen, "dkLen");
    const p = kdfInputToBytes(_password, "password");
    try {
      const s = kdfInputToBytes(_salt, "salt");
      try {
        const DK = new Uint8Array(dkLen);
        const { iHash, oHash, outputLen } = hmac.create(hash, p);
        const u = new Uint8Array(outputLen);
        const eng = pbkdf2Engine(iHash, oHash, s, u);
        return { c, dkLen, asyncTick, DK, outputLen, eng };
      } finally {
        if (typeof _salt === "string")
          clean2(s);
      }
    } finally {
      if (typeof _password === "string")
        clean2(p);
    }
  }
  function pbkdf2Engine(iHash, oHash, salt2, u) {
    const counter2 = new Uint8Array(4);
    const view = createView(counter2);
    const salted = iHash._cloneInto().update(salt2);
    const work = oHash._cloneInto();
    const iClone = iHash._cloneInto;
    const oClone = oHash._cloneInto;
    return {
      u1: (ti, Ti) => {
        view.setInt32(0, ti, false);
        salted._cloneInto(work).update(counter2).digestInto(u);
        oHash._cloneInto(work).update(u).digestInto(u);
        Ti.set(u.subarray(0, Ti.length));
      },
      // Whole `F` inner loop for the sync variant: one optimized function owns the hot loop.
      rounds: (c, Ti) => {
        for (let ui = 1; ui < c; ui++) {
          iClone.call(iHash, work).update(u).digestInto(u);
          oClone.call(oHash, work).update(u).digestInto(u);
          for (let i = 0; i < Ti.length; i++)
            Ti[i] ^= u[i];
        }
      },
      output: (DK) => {
        iHash.destroy();
        oHash.destroy();
        salted.destroy();
        work.destroy();
        clean2(u);
        return DK;
      }
    };
  }
  function pbkdf2(hash, password, salt2, opts) {
    const { c, dkLen, DK, outputLen, eng } = pbkdf2Init(hash, password, salt2, opts);
    for (let ti = 1, pos = 0; pos < dkLen; ti++, pos += outputLen) {
      const Ti = DK.subarray(pos, pos + outputLen);
      eng.u1(ti, Ti);
      eng.rounds(c, Ti);
    }
    return eng.output(DK);
  }

  // node_modules/@noble/hashes/_u64.js
  var fromNumH = (n) => n / 2 ** 32 | 0;
  var fromNumL = (n) => n >>> 0;
  function setU64FromNum(view, byteOffset, n, isLE2) {
    const h = fromNumH(n);
    const l = fromNumL(n);
    view.setUint32(byteOffset, isLE2 ? l : h, isLE2);
    view.setUint32(byteOffset + 4, isLE2 ? h : l, isLE2);
  }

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
    constructor(blockLen, outputLen, padOffset, isLE2) {
      anumber2(blockLen, "blockLen");
      anumber2(outputLen, "outputLen");
      anumber2(padOffset, "padOffset");
      abool2(isLE2, "isLE");
      this.blockLen = blockLen;
      this.outputLen = outputLen;
      this.padOffset = padOffset;
      this.isLE = isLE2;
      this.buffer = new Uint8Array(blockLen);
      this.view = createView(this.buffer);
    }
    update(data) {
      aexists(this);
      abytes2(data);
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
      const { buffer, view, blockLen, isLE: isLE2 } = this;
      let { pos } = this;
      buffer[pos++] = 128;
      buffer.fill(0, pos);
      if (this.padOffset > blockLen - pos) {
        this.process(view, 0);
        buffer.fill(0);
      }
      setU64FromNum(view, blockLen - 8, this.length * 8, isLE2);
      this.process(view, 0);
      this.roundClean();
      const len = this.outputLen;
      const outLen = len / 4;
      const state = this.get();
      if (len % 4 || outLen > state.length)
        throw new Error("invalid outputLen");
      for (let i = 0, p = 0; i < outLen; i++, p += 4) {
        const w = state[i];
        if (isLE2) {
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
  function _primeRoots(out, fn, check) {
    let h = 0;
    for (let p = 2, i = 0; i < out.length; p++) {
      let d = 2;
      while (p % d)
        d++;
      if (d === p) {
        const w = fn(p) % 1 * 2 ** 32 | 0;
        out[i++] = w;
        h = (h << 5) - h + w | 0;
      }
    }
    if (h !== check)
      throw new Error("invalid SHA2 constants");
    return out;
  }
  var SHA256_IV = /* @__PURE__ */ _primeRoots(
    /* @__PURE__ */ new Uint32Array(8),
    Math.sqrt,
    -1516613119
  );

  // node_modules/@noble/hashes/sha2.js
  var SHA256_K = /* @__PURE__ */ _primeRoots(
    /* @__PURE__ */ new Int32Array(64),
    Math.cbrt,
    -366505483
  );
  var SHA256_W = /* @__PURE__ */ new Int32Array(/* @__PURE__ */ new ArrayBuffer(64));
  var sha256OneShotBusy = false;
  function setBig32(out, pos, word) {
    out[pos] = word >>> 24;
    out[pos + 1] = word >>> 16;
    out[pos + 2] = word >>> 8;
    out[pos + 3] = word;
  }
  var SHA256_S = /* @__PURE__ */ new Int32Array(8);
  function sha256Compress(S, W) {
    let A = S[0], B = S[1], C = S[2], D = S[3], E = S[4], F = S[5], G = S[6], H = S[7];
    let T1 = 0, T2 = 0;
    for (let i = 0; i < 64; i += 2) {
      const j = i & 15;
      let w0 = W[j];
      if (i >= 16) {
        const W15 = W[j + 1 & 15], W2 = W[j + 14 & 15];
        w0 = (w0 + ((W15 >>> 7 | W15 << 25) ^ (W15 >>> 18 | W15 << 14) ^ W15 >>> 3) | 0) + (W[j + 9 & 15] + ((W2 >>> 17 | W2 << 15) ^ (W2 >>> 19 | W2 << 13) ^ W2 >>> 10) | 0) | 0;
        W[j] = w0;
      }
      T1 = ((H + SHA256_K[i] | 0) + w0 | 0) + (G ^ E & (F ^ G)) | 0;
      T1 = T1 + ((E >>> 6 | E << 26) ^ (E >>> 11 | E << 21) ^ (E >>> 25 | E << 7)) | 0;
      T2 = ((A >>> 2 | A << 30) ^ (A >>> 13 | A << 19) ^ (A >>> 22 | A << 10)) + (A & B ^ C & (A ^ B)) | 0;
      H = G;
      G = F;
      F = E;
      E = D + T1 | 0;
      D = C;
      C = B;
      B = A;
      A = T1 + T2 | 0;
      const j1 = i + 1 & 15;
      let w1 = W[j1];
      if (i >= 16) {
        const W15 = W[j1 + 1 & 15], W2 = W[j1 + 14 & 15];
        w1 = (w1 + ((W15 >>> 7 | W15 << 25) ^ (W15 >>> 18 | W15 << 14) ^ W15 >>> 3) | 0) + (W[j1 + 9 & 15] + ((W2 >>> 17 | W2 << 15) ^ (W2 >>> 19 | W2 << 13) ^ W2 >>> 10) | 0) | 0;
        W[j1] = w1;
      }
      T1 = ((H + SHA256_K[i + 1] | 0) + w1 | 0) + (G ^ E & (F ^ G)) | 0;
      T1 = T1 + ((E >>> 6 | E << 26) ^ (E >>> 11 | E << 21) ^ (E >>> 25 | E << 7)) | 0;
      T2 = ((A >>> 2 | A << 30) ^ (A >>> 13 | A << 19) ^ (A >>> 22 | A << 10)) + (A & B ^ C & (A ^ B)) | 0;
      H = G;
      G = F;
      F = E;
      E = D + T1 | 0;
      D = C;
      C = B;
      B = A;
      A = T1 + T2 | 0;
    }
    S[0] = A + S[0] | 0;
    S[1] = B + S[1] | 0;
    S[2] = C + S[2] | 0;
    S[3] = D + S[3] | 0;
    S[4] = E + S[4] | 0;
    S[5] = F + S[5] | 0;
    S[6] = G + S[6] | 0;
    S[7] = H + S[7] | 0;
  }
  function sha256OneShotCore(input, len, IV, outputLen, W, S) {
    S.set(IV);
    for (let start2 = 0; ; start2 += 64) {
      const blockLen = Math.min(64, Math.max(0, len - start2));
      let pos = 0;
      for (; pos + 4 <= blockLen; pos += 4) {
        const offset = start2 + pos;
        W[pos >>> 2] = input[offset] << 24 | input[offset + 1] << 16 | input[offset + 2] << 8 | input[offset + 3];
      }
      for (let i = pos >>> 2; i < 16; i++)
        W[i] = 0;
      let word = 0;
      let shift = 24;
      for (; pos < blockLen; pos++, shift -= 8)
        word |= input[start2 + pos] << shift;
      if (len >= start2 && blockLen < 64)
        W[pos >>> 2] = word | 128 << shift;
      const last = len - start2 < 56;
      if (last)
        W[15] = len * 8;
      sha256Compress(S, W);
      if (last)
        break;
    }
    const out = new Uint8Array(outputLen);
    for (let pos = 0; pos < outputLen; pos += 4)
      setBig32(out, pos, S[pos >>> 2]);
    return out;
  }
  function sha256HashOneShot(input, len, IV, outputLen) {
    const shared = !sha256OneShotBusy;
    const W = shared ? SHA256_W : new Int32Array(16);
    const S = shared ? SHA256_S : new Int32Array(8);
    if (shared)
      sha256OneShotBusy = true;
    try {
      return sha256OneShotCore(input, len, IV, outputLen, W, S);
    } finally {
      for (let i = 0; i < 16; i++)
        W[i] = 0;
      for (let i = 0; i < 8; i++)
        S[i] = 0;
      if (shared)
        sha256OneShotBusy = false;
    }
  }
  function sha256Wrap(stateful, IV) {
    const outputLen = stateful.outputLen;
    return _wrapShortHash(stateful, 119, (input, len) => sha256HashOneShot(input, len, IV, outputLen));
  }
  var SHA2_32B = class extends HashMD {
    // Chaining value in one Int32Array(8), updated in place by the shared sha256Compress().
    S;
    constructor(outputLen, IV) {
      super(64, outputLen, 8, false);
      const S = new Int32Array(8);
      S.set(IV);
      this.S = S;
    }
    get() {
      return this.S;
    }
    _cloneInto(to) {
      (to ||= new this.constructor()).S.set(this.S);
      return this._cloneIntoMeta(to);
    }
    process(view, offset) {
      for (let i = 0; i < 16; i++, offset += 4)
        SHA256_W[i] = view.getInt32(offset, false);
      sha256Compress(this.S, SHA256_W);
    }
    roundClean() {
      for (let i = 0; i < 16; i++)
        SHA256_W[i] = 0;
    }
    destroy() {
      this.destroyed = true;
      this.buffer.fill(0);
      for (let i = 0; i < 8; i++)
        this.S[i] = 0;
    }
  };
  var _SHA256 = class extends SHA2_32B {
    constructor() {
      super(32, SHA256_IV);
    }
  };
  var sha256 = /* @__PURE__ */ sha256Wrap(
    /* @__PURE__ */ _createHasher(() => new _SHA256(), /* @__PURE__ */ oidNist(1)),
    SHA256_IV
  );

  // src/crypto.ts
  var toHex = bytesToHex;
  var fromHex = hexToBytes;
  function pbkdf2Sha256(password, salt2, iterations2, length = 32) {
    return pbkdf2(sha256, password, salt2, { c: iterations2, dkLen: length });
  }
  function aeadSeal(key2, nonce, plaintext, aad) {
    return chacha20poly1305(key2, nonce, aad).encrypt(plaintext);
  }
  function aeadOpen(key2, nonce, sealed, aad) {
    try {
      return chacha20poly1305(key2, nonce, aad).decrypt(sealed);
    } catch {
      return null;
    }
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
  function utf8Decode(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; ) {
      const first = bytes[i++];
      let code;
      let extra;
      if (first < 128) {
        code = first;
        extra = 0;
      } else if (first >= 192 && first < 224) {
        code = first & 31;
        extra = 1;
      } else if (first >= 224 && first < 240) {
        code = first & 15;
        extra = 2;
      } else if (first >= 240 && first < 248) {
        code = first & 7;
        extra = 3;
      } else {
        throw new Error("invalid UTF-8");
      }
      if (i + extra > bytes.length) throw new Error("invalid UTF-8");
      for (let j = 0; j < extra; j++) {
        const next = bytes[i++];
        if ((next & 192) !== 128) throw new Error("invalid UTF-8");
        code = code << 6 | next & 63;
      }
      if (code > 1114111) throw new Error("invalid UTF-8");
      if (code >= 65536) {
        code -= 65536;
        out += String.fromCharCode(55296 + (code >> 10), 56320 + (code & 1023));
      } else {
        out += String.fromCharCode(code);
      }
    }
    return out;
  }
  function randomBytes2(length) {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) out[i] = Math.floor(Math.random() * 256);
    return out;
  }

  // src/policy.ts
  var STORAGE_KEY = "policy";
  var VERSION = 1;
  var ITERATIONS = 6e4;
  var MAX_ITERATIONS = 1e6;
  var SALT_LENGTH = 16;
  var policy = null;
  var key = null;
  var salt = "";
  var iterations = ITERATIONS;
  var counter = 0;
  var isUnlocked = () => policy !== null;
  var hasPolicy = () => phoenix.storage.get(STORAGE_KEY) !== void 0;
  var switchEnabled = (name) => name !== void 0 && policy !== null && policy.switches[name] === true;
  var bridgeSecret = () => policy === null ? "" : policy.secret;
  var headerAad = (iterations2, salt2) => utf8Encode(`sunbird-mcp policy v1 ${iterations2} ${salt2}`);
  function nonceFor(count) {
    const nonce = new Uint8Array(12);
    for (let i = 0; i < 8; i++) nonce[11 - i] = Math.floor(count / 2 ** (8 * i)) & 255;
    return nonce;
  }
  function parseEnvelope(raw) {
    if (typeof raw !== "object" || raw === null) return null;
    const envelope = raw;
    if (envelope.v !== VERSION) return null;
    if (typeof envelope.salt !== "string" || typeof envelope.blob !== "string") return null;
    if (!Number.isInteger(envelope.iterations) || envelope.iterations < 1 || envelope.iterations > MAX_ITERATIONS) {
      return null;
    }
    if (!Number.isInteger(envelope.counter) || envelope.counter < 0) return null;
    return envelope;
  }
  function parsePolicy(bytes) {
    const raw = JSON.parse(utf8Decode(bytes));
    if (typeof raw !== "object" || raw === null) throw new Error("policy is not an object");
    const record = raw;
    if (typeof record.secret !== "string") throw new Error("policy has no secret");
    if (typeof record.switches !== "object" || record.switches === null) {
      throw new Error("policy has no switches");
    }
    const switches = {};
    for (const [name, on] of Object.entries(record.switches)) {
      if (on === true || on === false) switches[name] = on;
    }
    return { switches, secret: record.secret };
  }
  function save() {
    if (policy === null || key === null) return;
    counter += 1;
    const sealed = aeadSeal(
      key,
      nonceFor(counter),
      utf8Encode(JSON.stringify(policy)),
      headerAad(iterations, salt)
    );
    const envelope = { v: VERSION, iterations, salt, counter, blob: toHex(sealed) };
    phoenix.storage.set(STORAGE_KEY, envelope);
  }
  function unlock(password, seed) {
    if (!password) return "empty-password";
    const raw = phoenix.storage.get(STORAGE_KEY);
    if (raw === void 0 || raw === null) {
      salt = toHex(randomBytes2(SALT_LENGTH));
      iterations = ITERATIONS;
      counter = 0;
      const freshKey2 = pbkdf2Sha256(utf8Encode(password), fromHex(salt), iterations);
      if (key !== null) key.fill(0);
      key = freshKey2;
      policy = { switches: { ...seed.switches }, secret: seed.secret };
      save();
      return null;
    }
    const saved = parseEnvelope(raw);
    if (saved === null) return "damaged-policy";
    let nextKey;
    let opened;
    try {
      nextKey = pbkdf2Sha256(utf8Encode(password), fromHex(saved.salt), saved.iterations);
      opened = aeadOpen(
        nextKey,
        nonceFor(saved.counter),
        fromHex(saved.blob),
        headerAad(saved.iterations, saved.salt)
      );
    } catch {
      return "damaged-policy";
    }
    if (opened === null) {
      nextKey.fill(0);
      return "wrong-password";
    }
    let next;
    try {
      next = parsePolicy(opened);
    } catch {
      nextKey.fill(0);
      return "damaged-policy";
    }
    if (key !== null) key.fill(0);
    nextKey.fill(0);
    const nextSalt = toHex(randomBytes2(SALT_LENGTH));
    const freshKey = pbkdf2Sha256(utf8Encode(password), fromHex(nextSalt), saved.iterations);
    salt = nextSalt;
    iterations = saved.iterations;
    counter = 0;
    key = freshKey;
    policy = next;
    save();
    return null;
  }
  function lock() {
    if (key !== null) key.fill(0);
    key = null;
    policy = null;
  }
  function changePassword(password) {
    if (policy === null || key === null) return "locked";
    if (!password) return "empty-password";
    const nextSalt = toHex(randomBytes2(SALT_LENGTH));
    const nextKey = pbkdf2Sha256(utf8Encode(password), fromHex(nextSalt), iterations);
    key.fill(0);
    key = nextKey;
    salt = nextSalt;
    counter = 0;
    save();
    return null;
  }
  function resetPolicy() {
    lock();
    phoenix.storage.delete(STORAGE_KEY);
  }
  function setSwitch(name, on) {
    if (policy === null) return false;
    policy.switches[name] = on;
    save();
    return true;
  }
  function setSecret(value) {
    if (policy === null) return false;
    policy.secret = value;
    save();
    return true;
  }

  // src/settings.ts
  var SWITCHES = {
    read_messages: "Read messages",
    read_channels: "List your channels",
    read_guilds: "List your servers",
    read_users: "Read users and members",
    send: "Send and reply to messages",
    edit: "Edit messages",
    delete: "Delete messages",
    react: "React to messages and mark channels read",
    presence: "Change your status and voice state (drives the UI)",
    eval: "DANGER: run arbitrary JavaScript as you, bypassing every other switch"
  };
  var KEYS = Object.keys(SWITCHES);
  var enabledSwitches = () => KEYS.filter((key2) => switchEnabled(key2));
  var passwordValue = () => String(settings.password ?? "");
  var rowPolicy = () => ({
    switches: Object.fromEntries(KEYS.map((key2) => [key2, settings[key2] === true])),
    secret: String(settings.secret ?? "").trim()
  });
  function rowDiffs() {
    const rows = rowPolicy();
    const diffs = [];
    for (const key2 of KEYS) {
      const row = rows.switches[key2] ? "on" : "off";
      const sealed = switchEnabled(key2) ? "on" : "off";
      if (row !== sealed) diffs.push(`${key2} ${sealed}->${row}`);
    }
    if (rows.secret !== bridgeSecret()) diffs.push("secret differs");
    return diffs;
  }
  function pressUnlock() {
    const failure = unlock(passwordValue(), rowPolicy());
    if (failure !== null) {
      phoenix.log.warn(`sunbird-mcp: unlock refused (${failure})`);
      return;
    }
    const diffs = rowDiffs();
    if (diffs.length > 0) {
      phoenix.log.warn(
        `sunbird-mcp: policy differs from the settings rows (policy->row): ${diffs.join(", ")}`
      );
    }
    phoenix.log.info(`sunbird-mcp: unlocked (switches: ${enabledSwitches().join(",") || "none"})`);
    report();
    start();
  }
  function pressLock() {
    const secret = bridgeSecret();
    lock();
    stop();
    phoenix.log.info("sunbird-mcp: locked");
    if (secret) void report([], secret);
  }
  function pressReset() {
    const secret = bridgeSecret();
    resetPolicy();
    stop();
    phoenix.log.info(
      "sunbird-mcp: policy reset; the settings rows will be sealed anew on the next Unlock"
    );
    if (secret) void report([], secret);
  }
  function pressChangePassword() {
    const failure = changePassword(String(settings.new_password ?? ""));
    if (failure !== null) {
      const why = failure === "locked" ? "the policy is locked; enter the password and press Unlock" : "the new password is empty";
      phoenix.log.warn(`sunbird-mcp: password change refused (${why})`);
      return;
    }
    phoenix.log.info("sunbird-mcp: password changed; the policy was re-sealed under a fresh salt");
  }
  var refuseLocked = () => {
    if (!hasPolicy()) return;
    phoenix.log.warn("sunbird-mcp: the policy is locked; enter the password and press Unlock");
  };
  var spec = {
    password: {
      type: "secret",
      title: "Password",
      description: "Unlocks the encrypted policy; every tool switch and the bridge secret live inside it"
    },
    unlock: {
      type: "button",
      title: "Unlock",
      description: "Decrypt the policy with the password; the first Unlock seals these rows as it",
      onPress: pressUnlock
    },
    lock: {
      type: "button",
      title: "Lock",
      description: "Forget the policy and stop the chain",
      onPress: pressLock
    },
    new_password: {
      type: "secret",
      title: "New Password",
      description: "The password Change Password re-seals the policy under; it replaces the old one"
    },
    change_password: {
      type: "button",
      title: "Change Password",
      description: "Re-key the unlocked policy under New Password and a fresh salt",
      onPress: pressChangePassword
    },
    reset: {
      type: "button",
      title: "Reset Policy (Forgets Password)",
      description: "Deletes the sealed policy and stops the chain; the next Unlock seals these rows from scratch. Pressing it again is harmless",
      onPress: pressReset
    },
    secret: {
      type: "secret",
      title: "Bridge secret",
      description: "Printed by the bridge on first run, ~/.config/sunbird-mcp/secret; only the sealed policy is read",
      onChange: (value) => {
        if (setSecret(value.trim())) report();
        else refuseLocked();
      }
    },
    reconnect: {
      type: "button",
      title: "Reconnect",
      description: "Restart the chain after it stopped; resets the failure count",
      onPress: () => start()
    }
  };
  for (const key2 of KEYS) {
    spec[key2] = {
      type: "switch",
      title: SWITCHES[key2],
      default: false,
      onChange: (on) => {
        if (setSwitch(key2, on)) report();
        else refuseLocked();
      }
    };
  }
  var settings = phoenix.settings.define(spec);

  // src/chain.ts
  var BRIDGE = "http://127.0.0.1:8787";
  var unloaded = false;
  var stopped = false;
  var busy = false;
  var failures = 0;
  var errText = (err) => String(err?.message || err);
  var brief = (value, limit = 240) => {
    let text;
    if (typeof value === "string") {
      text = value;
    } else {
      try {
        text = JSON.stringify(value) ?? String(value);
      } catch {
        text = String(value);
      }
    }
    return text.length > limit ? `${text.slice(0, limit)}\u2026` : text;
  };
  var size = (value) => {
    try {
      return JSON.stringify(value)?.length ?? 0;
    } catch {
      return 0;
    }
  };
  async function report(switches = enabledSwitches(), secret = bridgeSecret()) {
    if (!secret) return;
    try {
      await phoenix.fetch(`${BRIDGE}/switches`, {
        method: "POST",
        headers: { "X-Bridge-Secret": secret },
        body: { switches }
      });
    } catch (err) {
      phoenix.log.warn(`sunbird-mcp: could not report switches: ${errText(err)}`);
    }
  }
  function fail(reason) {
    failures += 1;
    if (failures >= 3) {
      phoenix.log.error(`sunbird-mcp: chain stopped after 3 failures (${reason}); press Reconnect`);
      return true;
    }
    phoenix.log.warn(`sunbird-mcp: chain failure ${failures}/3 (${reason})`);
    return false;
  }
  function send(body) {
    return phoenix.fetch(`${BRIDGE}/result`, {
      method: "POST",
      headers: { "X-Bridge-Secret": bridgeSecret() },
      body
    });
  }
  async function handle(cmd) {
    const { id, tool, switch: sw, op } = cmd;
    const args = cmd.args ?? {};
    phoenix.log.info(`sunbird-mcp: op ${tool} (${sw}) ${op} ${brief(args)}`);
    const reply = switchEnabled(sw) ? await run(op, args).then(
      (value) => ({ id, ok: true, value }),
      (err) => ({ id, ok: false, error: errText(err) })
    ) : { id, ok: false, error: `tool ${tool} is switched off in the Sunbird plugin settings (switch: ${sw})` };
    if (reply.ok) phoenix.log.info(`sunbird-mcp: ok ${tool} ${size(reply.value)} B`);
    else phoenix.log.warn(`sunbird-mcp: err ${tool}: ${brief(reply.error, 200)}`);
    await send(reply);
  }
  async function loop() {
    if (busy || stopped) return;
    busy = true;
    try {
      await report();
      while (!stopped) {
        const secret = bridgeSecret();
        if (!secret) {
          if (fail("no bridge secret set; paste it in the plugin settings")) return;
          continue;
        }
        let res;
        try {
          res = await phoenix.fetch(`${BRIDGE}/next?wait=10&switches=${enabledSwitches().join(",")}`, {
            headers: { "X-Bridge-Secret": secret }
          });
        } catch (err) {
          if (fail(errText(err))) return;
          continue;
        }
        if (res.status === 401) {
          phoenix.log.error(
            "sunbird-mcp: the bridge rejected the secret (401); stopped. Fix the secret, then press Reconnect"
          );
          return;
        }
        if (res.status !== 204 && !res.ok) {
          if (fail(`/next returned ${res.status}`)) return;
          continue;
        }
        failures = 0;
        if (res.status === 204) continue;
        let cmd;
        try {
          cmd = res.json();
        } catch (err) {
          if (fail(`bad command: ${errText(err)}`)) return;
          continue;
        }
        try {
          await handle(cmd);
        } catch (err) {
          if (fail(`/result: ${errText(err)}`)) return;
        }
      }
    } finally {
      busy = false;
    }
  }
  function start() {
    if (unloaded) return;
    if (!bridgeSecret()) {
      phoenix.log.info(
        isUnlocked() ? "sunbird-mcp: no bridge secret set; paste it in the plugin settings" : "sunbird-mcp: locked; enter the password and press Unlock"
      );
      return;
    }
    stopped = false;
    failures = 0;
    phoenix.log.info(`sunbird-mcp: chain armed (switches: ${enabledSwitches().join(",") || "none"})`);
    loop().catch((err) => phoenix.log.error(`sunbird-mcp: chain failed: ${errText(err)}`));
  }
  function stop() {
    stopped = true;
  }
  phoenix.onUnload(() => {
    unloaded = true;
    stopped = true;
  });

  // src/index.ts
  start();
})();
/*! Bundled license information:

@noble/ciphers/utils.js:
  (*! noble-ciphers - MIT License (c) 2023 Paul Miller (paulmillr.com) *)
*/
