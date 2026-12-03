// Low-level crypto for qzec.
// - Ecash: blind Diffie-Hellman key exchange (BDHKE) on secp256k1, Cashu NUT-00 compatible,
//   with DLEQ proofs (NUT-12) so a receiver can check a note offline.
// - Identity: hybrid keys, classic Schnorr (BIP-340) + post-quantum ML-DSA-44 (FIPS 204).
import { secp256k1, schnorr } from '@noble/curves/secp256k1.js';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes, concatBytes, randomBytes } from '@noble/hashes/utils.js';

export { bytesToHex, hexToBytes, utf8ToBytes, concatBytes, randomBytes, sha256 };

export const Point = secp256k1.Point;
export const G = Point.BASE;
export const N = Point.Fn.ORDER;

// ---------- small helpers ----------
export const b2n = (b) => BigInt('0x' + (bytesToHex(b) || '0'));
export const mod = (a) => ((a % N) + N) % N;
export const n2hex = (n) => n.toString(16).padStart(64, '0');
export const hex2n = (h) => BigInt('0x' + h);
export const ptHex = (p) => p.toHex(true);
export const hexPt = (h) => Point.fromHex(h);

export function randomScalar() {
  for (;;) {
    const k = b2n(randomBytes(32));
    if (k > 0n && k < N) return k;
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export function b64(bytes) {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63];
  }
  return out;
}
const B64I = Object.fromEntries([...B64].map((c, i) => [c, i]));
export function unb64(str) {
  const s = str.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const c = [0, 1, 2, 3].map((j) => (i + j < s.length ? B64I[s[i + j]] : 0));
    if (c.some((x) => x === undefined)) throw new Error('bad base64');
    const n = (c[0] << 18) | (c[1] << 12) | (c[2] << 6) | c[3];
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

// ---------- hash_to_curve (Cashu NUT-00) ----------
const H2C_DOMAIN = utf8ToBytes('Secp256k1_HashToCurve_Cashu_');
export function hashToCurve(msg) {
  const h = sha256(concatBytes(H2C_DOMAIN, msg));
  const ctr = new Uint8Array(4);
  for (let c = 0; c < 65536; c++) {
    new DataView(ctr.buffer).setUint32(0, c, true);
    const x = sha256(concatBytes(h, ctr));
    try {
      return Point.fromBytes(concatBytes(new Uint8Array([2]), x));
    } catch {
      /* not on curve, try next counter */
    }
  }
  throw new Error('hashToCurve: no valid point');
}

// ---------- BDHKE ----------
// Wallet: B_ = Y + rG
export function blind(secretStr, r = randomScalar()) {
  const Y = hashToCurve(utf8ToBytes(secretStr));
  return { B_: Y.add(G.multiply(r)), r, Y };
}
// Mint: C_ = kB_, plus DLEQ proof that log_G(K) == log_B_(C_)
export function signBlinded(B_, k) {
  const K = G.multiply(k);
  const C_ = B_.multiply(k);
  const p = randomScalar();
  const R1 = G.multiply(p);
  const R2 = B_.multiply(p);
  const e = hashE(R1, R2, K, C_);
  const s = mod(p + e * k);
  return { C_, e, s };
}
// Wallet: C = C_ - rK
export function unblind(C_, r, K) {
  return C_.subtract(K.multiply(r));
}
// Mint-side check with the private key
export function verifyWithKey(secretStr, C, k) {
  return hashToCurve(utf8ToBytes(secretStr)).multiply(k).equals(C);
}

// NUT-12 hash: sha256 of the concatenated uncompressed hex encodings
export function hashE(...pts) {
  const s = pts.map((p) => p.toHex(false)).join('');
  return b2n(sha256(utf8ToBytes(s)));
}
function dleqCheck(B_, C_, K, e, s) {
  const R1 = G.multiply(s).subtract(K.multiply(e));
  const R2 = B_.multiply(s).subtract(C_.multiply(e));
  return hashE(R1, R2, K, C_) === e;
}
export function verifyDleqBlinded(B_, C_, K, e, s) {
  try {
    return dleqCheck(B_, C_, K, e, s);
  } catch {
    return false;
  }
}
// Offline check by anyone holding the note: rebuild B_ and C_ from (secret, C, r)
export function verifyDleqOffline(secretStr, C, K, e, s, r) {
  try {
    const Y = hashToCurve(utf8ToBytes(secretStr));
    const B_ = Y.add(G.multiply(r));
    const C_ = C.add(K.multiply(r));
    return dleqCheck(B_, C_, K, e, s);
  } catch {
    return false;
  }
}

// ---------- Hybrid identity: Schnorr + ML-DSA-44 ----------
const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function base32(bytes) {
  let bits = 0;
  let val = 0;
  let out = '';
  for (const b of bytes) {
    val = (val << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BECH[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BECH[(val << (5 - bits)) & 31];
  return out;
}

export function addressOf(schnorrPub, mldsaPub) {
  const h = sha256(concatBytes(utf8ToBytes('qzec/addr/v1'), schnorrPub, mldsaPub)).slice(0, 20);
  const chk = sha256(h).slice(0, 2);
  return 'qz1' + base32(concatBytes(h, chk));
}

export function isAddress(a) {
  return typeof a === 'string' && /^qz1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{36}$/.test(a);
}

export function identityFromSeed(seed) {
  const ssk = sha256(concatBytes(utf8ToBytes('qzec/schnorr'), seed));
  const sp = schnorr.getPublicKey(ssk);
  const q = ml_dsa44.keygen(sha256(concatBytes(utf8ToBytes('qzec/mldsa'), seed)));
  return { ssk, sp, qsk: q.secretKey, qp: q.publicKey, address: addressOf(sp, q.publicKey) };
}

export function hybridSign(msg, id) {
  return {
    s: bytesToHex(schnorr.sign(msg, id.ssk)),
    q: b64(ml_dsa44.sign(msg, id.qsk)),
  };
}

// Both signatures must be valid: the classic one AND the post-quantum one.
export function hybridVerify(msg, sig, spHex, qpB64) {
  const r = { classic: false, pq: false };
  try {
    r.classic = schnorr.verify(hexToBytes(sig.s), msg, hexToBytes(spHex));
  } catch {
    r.classic = false;
  }
  try {
    r.pq = ml_dsa44.verify(unb64(sig.q), msg, unb64(qpB64));
  } catch {
    r.pq = false;
  }
  r.ok = r.classic && r.pq;
  return r;
}
