// Fountain-coded animated QR.
//
// The first n frames carry the n blocks of the payload as they are. Every frame after that is
// the XOR of a random half of the blocks, picked by a seeded generator. The receiver can collect any
// mix of frames, in any order, and rebuild the payload once it has a little more than n of
// them. A missed frame never forces it to wait for the whole loop to come round again.
//
// Frame: ZF|<id>|<n>|<len>|<seq>|<base64url block>
import { b64, unb64, bytesToHex, randomBytes } from './crypto.js';

export const BLOCK = 300; // bytes per frame, about 400 base64 characters

function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Which blocks frame `seq` combines. Sender and receiver compute the same answer.
// After the first n plain frames, each block is included with probability 1/2. With a
// Gaussian-elimination decoder that needs only about n + 2 frames in total, whichever arrive.
export function blocksFor(id, n, seq) {
  if (seq < n) return [seq];
  const r = rng(fnv(id + ':' + seq));
  const out = [];
  for (let i = 0; i < n; i++) if (r() < 0.5) out.push(i);
  if (!out.length) out.push(Math.floor(r() * n));
  return out;
}

// qzec:<z|j><base64url> becomes its raw bytes (smaller); anything else is sent as UTF-8 text.
function toBytes(text) {
  const m = /^qzec:([zj])([A-Za-z0-9_-]*)$/.exec(text);
  if (m) {
    const data = unb64(m[2]);
    const out = new Uint8Array(data.length + 1);
    out[0] = m[1].charCodeAt(0);
    out.set(data, 1);
    return out;
  }
  const t = new TextEncoder().encode(text);
  const out = new Uint8Array(t.length + 1);
  out.set(t, 1);
  return out;
}
function fromBytes(bytes) {
  const kind = bytes[0];
  if (kind === 0) return new TextDecoder().decode(bytes.subarray(1));
  return 'qzec:' + String.fromCharCode(kind) + b64(bytes.subarray(1));
}

export class FountainEncoder {
  constructor(text, block = BLOCK) {
    this.id = bytesToHex(randomBytes(3));
    const bytes = toBytes(text);
    this.len = bytes.length;
    this.n = Math.max(1, Math.ceil(bytes.length / block));
    this.blocks = [];
    for (let i = 0; i < this.n; i++) {
      const b = new Uint8Array(block);
      b.set(bytes.subarray(i * block, (i + 1) * block));
      this.blocks.push(b);
    }
  }
  frame(seq) {
    const idx = blocksFor(this.id, this.n, seq);
    const out = new Uint8Array(this.blocks[0].length);
    for (const i of idx) for (let k = 0; k < out.length; k++) out[k] ^= this.blocks[i][k];
    return `ZF|${this.id}|${this.n}|${this.len}|${seq}|${b64(out)}`;
  }
}

// Online Gaussian elimination over GF(2), kept in reduced row-echelon form.
export class FountainDecoder {
  constructor(id, n, len) {
    Object.assign(this, { id, n, len, piv: new Array(n).fill(null), have: 0, seen: new Set() });
  }
  get done() {
    return this.have === this.n;
  }
  add(seq, data) {
    if (this.seen.has(seq) || this.done) return;
    this.seen.add(seq);
    let mask = 0n;
    for (const i of blocksFor(this.id, this.n, seq)) mask ^= 1n << BigInt(i);
    data = Uint8Array.from(data);
    for (let i = 0; i < this.n; i++) {
      const row = this.piv[i];
      if (row && (mask >> BigInt(i)) & 1n) {
        mask ^= row.mask;
        for (let k = 0; k < data.length; k++) data[k] ^= row.data[k];
      }
    }
    if (mask === 0n) return; // nothing new
    let p = 0;
    while (!((mask >> BigInt(p)) & 1n)) p++;
    const bit = 1n << BigInt(p);
    for (const row of this.piv) {
      if (row && row.mask & bit) {
        row.mask ^= mask;
        for (let k = 0; k < data.length; k++) row.data[k] ^= data[k];
      }
    }
    this.piv[p] = { mask, data };
    this.have++;
  }
  text() {
    const size = this.piv[0].data.length;
    const bytes = new Uint8Array(this.n * size);
    this.piv.forEach((r, i) => bytes.set(r.data, i * size));
    return fromBytes(bytes.subarray(0, this.len));
  }
}

const RE = /^ZF\|([0-9a-f]{6})\|(\d+)\|(\d+)\|(\d+)\|([A-Za-z0-9_-]+)$/;
export function parseFountainFrame(s) {
  const m = RE.exec(s);
  if (!m) return null;
  return { id: m[1], n: +m[2], len: +m[3], seq: +m[4], data: unb64(m[5]) };
}
