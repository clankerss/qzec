// Payload <-> text, and text <-> animated QR frames.
import { b64, unb64, bytesToHex, randomBytes } from './crypto.js';
import { FountainDecoder, parseFountainFrame } from './fountain.js';
export { FountainEncoder } from './fountain.js';

const PREFIX = 'qzec:';

async function pipe(bytes, stream) {
  const s = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// JSON -> deflate -> base64url, with a version letter.
export async function encodePayload(obj) {
  const raw = new TextEncoder().encode(JSON.stringify(obj));
  if (typeof CompressionStream !== 'undefined') {
    const z = await pipe(raw, new CompressionStream('deflate-raw'));
    if (z.length < raw.length) return PREFIX + 'z' + b64(z);
  }
  return PREFIX + 'j' + b64(raw);
}

export async function decodePayload(text) {
  const t = text.trim();
  if (!t.startsWith(PREFIX)) throw new Error('not a qzec code');
  const kind = t[PREFIX.length];
  const data = unb64(t.slice(PREFIX.length + 1));
  let raw = data;
  if (kind === 'z') raw = await pipe(data, new DecompressionStream('deflate-raw'));
  else if (kind !== 'j') throw new Error('unknown qzec code version');
  return JSON.parse(new TextDecoder().decode(raw));
}

// ---------- animated QR framing ----------
// Frame: ZQ|<id>|<index>|<count>|<chunk>
export const FRAME_CHARS = 420;

export function toFrames(text, size = FRAME_CHARS) {
  const id = bytesToHex(randomBytes(3));
  const n = Math.max(1, Math.ceil(text.length / size));
  const frames = [];
  for (let i = 0; i < n; i++) frames.push(`ZQ|${id}|${i}|${n}|${text.slice(i * size, (i + 1) * size)}`);
  return frames;
}

// Collects frames from a scanner. Plain qzec:... codes (single QR) are accepted too.
export class FrameCollector {
  constructor() {
    this.reset();
  }
  reset() {
    this.id = null;
    this.n = 0;
    this.parts = new Map();
    this.fd = null;
  }
  // returns { done, text, have, total }
  push(str) {
    if (str.startsWith(PREFIX)) return { done: true, text: str, have: 1, total: 1 };
    if (str.startsWith('ZF|')) {
      const f = parseFountainFrame(str);
      if (!f) return { done: false, have: 0, total: 0, ignored: true };
      if (!this.fd || this.fd.id !== f.id) this.fd = new FountainDecoder(f.id, f.n, f.len);
      this.fd.add(f.seq, f.data);
      return this.fd.done ? { done: true, text: this.fd.text(), have: f.n, total: f.n } : { done: false, have: this.fd.have, total: f.n };
    }
    const m = /^ZQ\|([0-9a-f]{6})\|(\d+)\|(\d+)\|([\s\S]*)$/.exec(str);
    if (!m) return { done: false, have: this.parts.size, total: this.n, ignored: true };
    const [, id, i, n] = m;
    if (this.id !== id) {
      this.reset();
      this.id = id;
      this.n = +n;
    }
    this.parts.set(+i, m[4]);
    if (this.parts.size === this.n) {
      let text = '';
      for (let k = 0; k < this.n; k++) text += this.parts.get(k);
      return { done: true, text, have: this.n, total: this.n };
    }
    return { done: false, have: this.parts.size, total: this.n };
  }
}
