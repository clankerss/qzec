// qzec core: notes, transfer bundles, mint and wallet.
//
// Model
// - A note is a Cashu-style ecash token. Its secret is locked to an owner address (qz1...),
//   so only that owner can move it.
// - To pay offline, the owner signs a transfer bundle "these notes now belong to <address>".
//   Every bundle carries a hybrid signature: Schnorr (classic) + ML-DSA-44 (post-quantum).
//   Both must verify. A relay or a thief who copies the payment cannot redirect it.
// - The receiver checks everything offline: the mint's DLEQ proof, the lock, every bundle.
// - Double-spend cannot be stopped while everyone is offline, but the mint catches it at claim
//   time and can prove who did it: the same owner signed two different bundles for one note.
import {
  G, N, mod, b2n, n2hex, hex2n, ptHex, hexPt, randomScalar, b64, unb64,
  blind, signBlinded, unblind, verifyDleqBlinded, verifyDleqOffline, hashToCurve,
  identityFromSeed, hybridSign, hybridVerify, addressOf, isAddress,
  sha256, bytesToHex, hexToBytes, utf8ToBytes, randomBytes,
} from './crypto.js';

// ---------- amounts ----------
// 1 unit = 0.00001 ZEC (1,000 zatoshi). Denominations are powers of two up to 2^30 units.
export const UNITS_PER_ZEC = 100000;
export const MAX_POW = 30;
export const DENOMS = Array.from({ length: MAX_POW + 1 }, (_, i) => 2 ** i);
export const isDenom = (a) => Number.isInteger(a) && a > 0 && a <= 2 ** MAX_POW && (a & (a - 1)) === 0;

export function toUnits(zec) {
  const s = String(zec).trim().replace(',', '.');
  if (!/^\d*(\.\d*)?$/.test(s) || s === '' || s === '.') return NaN;
  return Math.round(parseFloat(s) * UNITS_PER_ZEC);
}
export function fmt(units) {
  let v = (units / UNITS_PER_ZEC).toFixed(5).replace(/0+$/, '');
  const dec = v.split('.')[1] || '';
  if (dec.length < 2) v = v.replace(/\.?\d*$/, (m) => '.' + (m.replace('.', '') + '00').slice(0, 2));
  return v;
}

// Exact payment from power-of-two notes: greedy is optimal for a divisible coin system.
export function selectNotes(notes, amount) {
  const sorted = [...notes].sort((x, y) => y.p.a - x.p.a);
  const pick = [];
  let rem = amount;
  for (const n of sorted) {
    if (n.p.a <= rem) {
      pick.push(n);
      rem -= n.p.a;
      if (rem === 0) break;
    }
  }
  return rem === 0 ? pick : null;
}
// Largest R such that every amount 1..R can be paid exactly without change.
export function reachOf(notes) {
  let reach = 0;
  for (const a of notes.map((n) => n.p.a).sort((x, y) => x - y)) {
    if (a <= reach + 1) reach += a;
    else break;
  }
  return reach;
}
// Split a total into a "ladder" 1,2,4,... first, so many amounts can be paid offline,
// then the remainder in binary.
export function ladder(total) {
  const out = [];
  let rest = total;
  let d = 1;
  while (rest >= d && d <= 2 ** MAX_POW) {
    out.push(d);
    rest -= d;
    d *= 2;
  }
  for (let i = MAX_POW; i >= 0 && rest > 0; i--) {
    const v = 2 ** i;
    while (rest >= v) {
      out.push(v);
      rest -= v;
    }
  }
  return out;
}

// ---------- locks ----------
export function lockSecret(address) {
  return JSON.stringify(['ZPLOCK', { nonce: bytesToHex(randomBytes(16)), data: address }]);
}
export function lockOwner(secret) {
  try {
    const j = JSON.parse(secret);
    if (Array.isArray(j) && j[0] === 'ZPLOCK' && isAddress(j[1]?.data)) return j[1].data;
  } catch {
    /* fallthrough */
  }
  return null;
}
export const noteY = (proof) => ptHex(hashToCurve(utf8ToBytes(proof.s)));

// ---------- transfer bundles ----------
export const MINT_DEST = 'MINT';

export function bundleMsg(b) {
  const parts = ['qzec/transfer/v1', b.from.sp, b.from.qp, b.to, b.notes.join(','), String(b.t), b.n, b.out || ''];
  return sha256(utf8ToBytes(parts.join('|')));
}
export const bundleId = (b) => bytesToHex(bundleMsg(b)).slice(0, 32);

export function makeBundle(id, to, ys, out = '') {
  const b = {
    v: 1,
    from: { sp: bytesToHex(id.sp), qp: b64(id.qp) },
    to,
    notes: [...ys].sort(),
    t: Date.now(),
    n: bytesToHex(randomBytes(8)),
    out,
  };
  b.sig = hybridSign(bundleMsg(b), id);
  return b;
}

const vcache = new Map();
export function verifyBundle(b) {
  try {
    const key = bundleId(b) + '|' + b.sig.s + '|' + b.sig.q;
    if (vcache.has(key)) return vcache.get(key);
    const signer = addressOf(hexToBytes(b.from.sp), unb64(b.from.qp));
    const r = hybridVerify(bundleMsg(b), b.sig, b.from.sp, b.from.qp);
    const res = { ok: r.ok, classic: r.classic, pq: r.pq, signer };
    if (vcache.size > 2000) vcache.clear();
    vcache.set(key, res);
    return res;
  } catch (e) {
    return { ok: false, classic: false, pq: false, signer: null };
  }
}

// Walk a note's ownership chain. Returns the final owner or a reason it is invalid.
export function walkChain(proof, chain, Y) {
  let owner = lockOwner(proof.s);
  if (!owner) return { ok: false, reason: 'note is not locked to an address' };
  for (const b of chain) {
    if (!b) return { ok: false, reason: 'missing transfer record' };
    const v = verifyBundle(b);
    if (!v.classic) return { ok: false, reason: 'classic signature invalid' };
    if (!v.pq) return { ok: false, reason: 'post-quantum signature invalid' };
    if (v.signer !== owner) return { ok: false, reason: 'transfer signed by someone who did not own the note' };
    if (!b.notes.includes(Y)) return { ok: false, reason: 'transfer does not cover this note' };
    owner = b.to;
  }
  return { ok: true, owner };
}

export const outputsHash = (outputs) =>
  bytesToHex(sha256(utf8ToBytes(outputs.map((o) => o.a + ':' + o.B).join(',')))).slice(0, 32);

// ---------- Mint ----------
export class Mint {
  static create(name = 'Community mint') {
    return new Mint({ name, seed: bytesToHex(randomBytes(32)), reserve: 0, spent: {}, cheats: [], issued: 0, redeemed: 0, log: [] });
  }
  constructor(state) {
    this.s = state;
    const seed = hexToBytes(state.seed);
    this.k = {};
    this.K = {};
    for (const a of DENOMS) {
      const k = mod(b2n(sha256(new Uint8Array([...seed, ...utf8ToBytes('qzec/mint/' + a)]))));
      this.k[a] = k;
      this.K[a] = G.multiply(k);
    }
    const all = DENOMS.map((a) => ptHex(this.K[a])).join('');
    this.id = '00' + bytesToHex(sha256(hexToBytes(all))).slice(0, 14);
  }
  toJSON() {
    return this.s;
  }
  get name() {
    return this.s.name;
  }
  info() {
    const keys = {};
    for (const a of DENOMS) keys[a] = b64(this.K[a].toBytes(true));
    return { type: 'mint', name: this.s.name, id: this.id, keys };
  }
  stats() {
    return {
      reserve: this.s.reserve,
      circulating: this.s.issued - this.s.redeemed,
      spent: Object.keys(this.s.spent).length,
      cheats: this.s.cheats.length,
    };
  }
  _log(msg) {
    this.s.log.unshift({ t: Date.now(), msg });
    this.s.log = this.s.log.slice(0, 50);
  }
  _sign(outputs) {
    const sigs = [];
    for (const o of outputs) {
      if (!isDenom(o.a)) throw new Error('bad output amount');
      const { C_, e, s } = signBlinded(hexPt(o.B), this.k[o.a]);
      sigs.push({ C: ptHex(C_), e: n2hex(e), z: n2hex(s) });
    }
    this.s.issued += outputs.reduce((x, o) => x + o.a, 0);
    return sigs;
  }

  // Demo deposit: real ZEC is not moved yet, the mint just credits the amount.
  deposit(req) {
    try {
      const total = req.outputs.reduce((x, o) => x + o.a, 0);
      if (total !== req.amount || total <= 0) throw new Error('outputs do not match amount');
      const sigs = this._sign(req.outputs);
      this.s.reserve += total;
      this._log(`Deposit ${fmt(total)} ZEC (simulated)`);
      return { type: 'minted', id: req.id, ok: true, sigs };
    } catch (e) {
      return { type: 'minted', id: req.id, ok: false, reason: e.message };
    }
  }

  // Issue notes for an amount that was paid for elsewhere (a confirmed on-chain deposit).
  issue(outputs, amount) {
    const total = outputs.reduce((x, o) => x + o.a, 0);
    if (total !== amount || total <= 0) throw new Error('outputs do not match the paid amount');
    const sigs = this._sign(outputs);
    this.s.reserve += total;
    this._log(`Deposit ${fmt(total)} ZEC`);
    return sigs;
  }

  // Check a claim without changing anything except the cheater record.
  // opts.fee: withdrawal fee in units; opts.validateAddress(addr) -> bool
  prepareClaim(req, opts = {}) {
    const fail = (reason, bad = []) => {
      this._log(`Claim rejected: ${reason}`);
      return { ok: false, resp: { type: 'claimed', id: req.id, ok: false, reason, bad } };
    };
    try {
      if (req.mint !== this.id) return fail('notes are from another mint');
      const claimV = verifyBundle(req.claim);
      if (!claimV.ok) return fail('claim signature invalid');
      if (req.claim.to !== MINT_DEST) return fail('claim is not addressed to the mint');
      if (req.claim.out !== outputsHash(req.outputs)) return fail('outputs were tampered with');
      const ys = [];
      let total = 0;
      const bad = [];
      const chains = [];
      for (const n of req.notes) {
        const Y = noteY(n.p);
        ys.push(Y);
        total += n.p.a;
        if (!isDenom(n.p.a)) {
          bad.push({ Y, reason: 'bad amount' });
          continue;
        }
        let C;
        try {
          C = hexPt(n.p.C);
        } catch {
          bad.push({ Y, reason: 'bad signature point' });
          continue;
        }
        if (!hashToCurve(utf8ToBytes(n.p.s)).multiply(this.k[n.p.a]).equals(C)) {
          bad.push({ Y, reason: 'not issued by this mint (forged)' });
          continue;
        }
        const chain = n.c.map((cid) => req.b[cid]);
        const w = walkChain(n.p, chain, Y);
        if (!w.ok) {
          bad.push({ Y, reason: w.reason });
          continue;
        }
        if (w.owner !== claimV.signer) {
          bad.push({ Y, reason: 'claimer does not own this note' });
          continue;
        }
        const full = [...chain, req.claim];
        const prior = this.s.spent[Y];
        if (prior) {
          const ids = full.map(bundleId);
          let i = 0;
          while (i < ids.length && i < prior.length && ids[i] === bundleId(prior[i])) i++;
          if (i === ids.length && i === prior.length) {
            bad.push({ Y, reason: 'already claimed' });
            continue;
          }
          // The same owner signed two different transfers of this note: that is the double-spender.
          const cheater = i === 0 ? lockOwner(n.p.s) : prior[i - 1].to;
          const key = cheater + '|' + bundleId(full[i]);
          const ex = this.s.cheats.find((c) => c.key === key);
          if (ex) {
            if (!ex.ys.includes(Y)) {
              ex.ys.push(Y);
              ex.amount += n.p.a;
            }
          } else {
            this.s.cheats.unshift({ key, ys: [Y], amount: n.p.a, cheater, first: prior[i], second: full[i], t: Date.now() });
          }
          bad.push({ Y, reason: 'double-spent', cheater });
          continue;
        }
        chains.push([Y, full]);
      }
      if (new Set(ys).size !== ys.length) return fail('duplicate notes in claim');
      if ([...ys].sort().join(',') !== req.claim.notes.join(',')) return fail('claim does not match notes');
      if (bad.length) {
        const ds = bad.filter((b) => b.reason === 'double-spent');
        return fail(ds.length ? `double-spend caught, cheater ${short(ds[0].cheater)}` : bad[0].reason, bad);
      }
      const outTotal = req.outputs.reduce((x, o) => x + o.a, 0);
      const wd = req.withdraw ? req.withdraw.amount : 0;
      const fee = wd ? opts.fee || 0 : 0;
      if (wd && !(Number.isInteger(wd) && wd > 0)) return fail('bad withdrawal amount');
      if (wd && (req.withdraw.fee || 0) < fee) return fail(`withdrawal fee is ${fmt(fee)} ZEC`);
      const paidFee = wd ? req.withdraw.fee || 0 : 0;
      if (outTotal + wd + paidFee !== total) return fail('amounts do not add up');
      const valid = opts.validateAddress || isZcashAddress;
      if (wd && !valid(req.withdraw.to)) return fail('invalid Zcash address for this network');
      return { ok: true, req, total, wd, fee: paidFee, chains, signer: claimV.signer };
    } catch (e) {
      return fail('malformed claim: ' + e.message);
    }
  }

  // Apply a prepared claim: mark notes spent, sign new outputs.
  commitClaim(prep, { tx = null } = {}) {
    const { req, total, wd, fee, chains, signer } = prep;
    for (const [Y] of chains) if (this.s.spent[Y]) throw new Error('note was spent concurrently');
    const sigs = this._sign(req.outputs);
    for (const [Y, full] of chains) this.s.spent[Y] = full;
    this.s.redeemed += total;
    if (wd) {
      this.s.reserve -= wd + fee;
      this.s.fees = (this.s.fees || 0) + fee;
      this._log(`Withdraw ${fmt(wd)} ZEC to ${short(req.withdraw.to)}${tx ? ' tx ' + tx.slice(0, 10) + '…' : ''}`);
    }
    this._log(`Claimed ${fmt(total)} ZEC for ${short(signer)}`);
    return { type: 'claimed', id: req.id, ok: true, sigs, tx, withdrawn: wd, fee };
  }

  // In-browser mint: prepare + commit with a simulated withdrawal.
  claim(req) {
    const prep = this.prepareClaim(req);
    if (!prep.ok) return prep.resp;
    const tx = prep.wd ? bytesToHex(sha256(utf8ToBytes(req.id + req.withdraw.to + prep.wd))) : null;
    return this.commitClaim(prep, { tx });
  }
}

// Zcash address shape check (mainnet or testnet). The server can be stricter per network.
const B32 = '[02-9ac-hj-np-z]';
const B58 = '[1-9A-HJ-NP-Za-km-z]';
export const ZADDR = {
  main: new RegExp(`^(u1${B32}{60,}|zs1${B32}{70,}|t[13]${B58}{33}|tex1${B32}{30,})$`),
  test: new RegExp(`^(utest1${B32}{60,}|ztestsapling1${B32}{60,}|t[m2]${B58}{33}|textest1${B32}{30,})$`),
};
export const isZcashAddress = (a, network) =>
  typeof a === 'string' && (network ? ZADDR[network]?.test(a) : ZADDR.main.test(a) || ZADDR.test.test(a));

export const short = (a) => (a && a.length > 14 ? a.slice(0, 7) + '…' + a.slice(-5) : a || '?');

// ---------- Wallet ----------
export class Wallet {
  static create(name = 'My wallet') {
    return new Wallet({ name, seed: bytesToHex(randomBytes(32)), mint: null, notes: [], bundles: {}, pending: {}, history: [] });
  }
  constructor(state) {
    this.s = state;
    this.id = identityFromSeed(hexToBytes(state.seed));
    this._keys = null;
  }
  toJSON() {
    return this.s;
  }
  get address() {
    return this.id.address;
  }
  get name() {
    return this.s.name;
  }
  get mint() {
    return this.s.mint;
  }
  setMint(info) {
    if (info?.type !== 'mint' || !info.keys) throw new Error('not a mint code');
    if (this.s.mint && this.s.mint.id !== info.id && this.s.notes.length) throw new Error('wallet already holds notes from another mint');
    this.s.mint = info;
    this._keys = null;
  }
  K(a) {
    if (!this._keys) {
      this._keys = {};
      for (const [amt, k] of Object.entries(this.s.mint.keys)) this._keys[amt] = hexPt(bytesToHex(unb64(k)));
    }
    return this._keys[a];
  }
  balance() {
    let settled = 0;
    let offline = 0;
    for (const n of this.s.notes) n.c.length ? (offline += n.p.a) : (settled += n.p.a);
    return { settled, offline, total: settled + offline, reach: reachOf(this.s.notes), count: this.s.notes.length };
  }
  _hist(h) {
    this.s.history.unshift({ t: Date.now(), ...h });
    this.s.history = this.s.history.slice(0, 100);
  }
  _gc() {
    const used = new Set(this.s.notes.flatMap((n) => n.c));
    for (const k of Object.keys(this.s.bundles)) if (!used.has(k)) delete this.s.bundles[k];
  }
  _outputs(amounts) {
    const outs = [];
    const keep = [];
    for (const a of amounts) {
      const secret = lockSecret(this.address);
      const { B_, r } = blind(secret);
      outs.push({ a, B: ptHex(B_) });
      keep.push({ a, s: secret, r: n2hex(r), B: ptHex(B_) });
    }
    return { outs, keep };
  }
  _finish(id, sigs) {
    const keep = this.s.pending[id];
    if (!keep) throw new Error('unknown or already finished request');
    if (sigs.length !== keep.length) throw new Error('wrong number of signatures');
    const fresh = [];
    keep.forEach((k, i) => {
      const sg = sigs[i];
      const K = this.K(k.a);
      const C_ = hexPt(sg.C);
      if (!verifyDleqBlinded(hexPt(k.B), C_, K, hex2n(sg.e), hex2n(sg.z))) throw new Error('mint proof invalid');
      const C = unblind(C_, hex2n(k.r), K);
      fresh.push({ p: { a: k.a, s: k.s, C: ptHex(C), e: sg.e, z: sg.z, r: k.r }, c: [] });
    });
    delete this.s.pending[id];
    return fresh;
  }

  depositRequest(amount) {
    if (!this.s.mint) throw new Error('connect a mint first');
    if (!(amount > 0)) throw new Error('enter an amount');
    const { outs, keep } = this._outputs(ladder(amount));
    const id = bytesToHex(randomBytes(8));
    this.s.pending[id] = keep;
    return { type: 'deposit', id, mint: this.s.mint.id, amount, outputs: outs };
  }
  finishDeposit(resp) {
    if (!resp.ok) throw new Error(resp.reason || 'deposit failed');
    const fresh = this._finish(resp.id, resp.sigs);
    this.s.notes.push(...fresh);
    const total = fresh.reduce((x, n) => x + n.p.a, 0);
    this._hist({ kind: 'deposit', amount: total, note: 'Deposit (simulated)' });
    return total;
  }

  // Pay offline. cheat=true keeps a copy of the notes (for the double-spend demo).
  pay(amount, to, { cheat = false, use = null } = {}) {
    if (!this.s.mint) throw new Error('connect a mint first');
    if (!isAddress(to)) throw new Error('not a valid qz1 address');
    if (to === this.address) throw new Error('that is your own address');
    const pick = use || selectNotes(this.s.notes, amount);
    if (!pick) {
      const b = this.balance();
      if (amount > b.total) throw new Error('not enough balance');
      throw new Error(`can't pay this exact amount offline (no change). Pay up to ${fmt(b.reach)} ZEC, or settle at the mint to re-split.`);
    }
    const ys = pick.map((n) => noteY(n.p));
    const bundle = makeBundle(this.id, to, ys);
    const bid = bundleId(bundle);
    const b = { [bid]: bundle };
    for (const n of pick) for (const c of n.c) b[c] = this.s.bundles[c];
    const payload = { type: 'pay', v: 1, mint: this.s.mint.id, from: this.address, to, amount, notes: pick.map((n) => ({ p: n.p, c: [...n.c, bid] })), b };
    this.lastPick = pick;
    if (!cheat) {
      const set = new Set(pick);
      this.s.notes = this.s.notes.filter((n) => !set.has(n));
      this._gc();
    }
    this._hist({ kind: 'sent', amount, peer: to, note: cheat ? 'Sent (copy kept: cheat mode)' : 'Sent offline' });
    return payload;
  }

  // Put the notes of an undelivered payment back. Only safe if the receiver never scanned it:
  // if both sides later claim, the mint will name this wallet as the double-spender.
  cancelPayment(pay) {
    if (pay?.type !== 'pay' || pay.from !== this.address) throw new Error('not your payment');
    const have = new Set(this.s.notes.map((n) => noteY(n.p)));
    let back = 0;
    for (const n of pay.notes) {
      if (have.has(noteY(n.p))) continue;
      const c = n.c.slice(0, -1);
      for (const cid of c) this.s.bundles[cid] = pay.b[cid];
      this.s.notes.push({ p: n.p, c });
      back += n.p.a;
    }
    if (back) this._hist({ kind: 'cancelled', amount: back, note: 'Payment cancelled, notes returned' });
    return back;
  }

  // Verify a payment with no internet. Returns details for the UI.
  checkPayment(pay) {
    if (pay?.type !== 'pay') return { ok: false, reason: 'not a payment code' };
    if (!this.s.mint) return { ok: false, reason: 'connect the mint first' };
    if (pay.mint !== this.s.mint.id) return { ok: false, reason: 'payment is from a different mint' };
    if (pay.to !== this.address) return { ok: false, reason: 'payment is addressed to a different wallet' };
    let total = 0;
    let hops = 0;
    const have = new Set(this.s.notes.map((n) => noteY(n.p)));
    for (const n of pay.notes) {
      const p = n.p;
      if (!isDenom(p.a)) return { ok: false, reason: 'bad note amount' };
      const K = this.K(p.a);
      let C;
      try {
        C = hexPt(p.C);
      } catch {
        return { ok: false, reason: 'bad note' };
      }
      if (!verifyDleqOffline(p.s, C, K, hex2n(p.e), hex2n(p.z), hex2n(p.r))) return { ok: false, reason: 'note was not signed by the mint (forged)' };
      const Y = noteY(p);
      if (have.has(Y)) return { ok: false, reason: 'you already hold one of these notes' };
      const chain = n.c.map((cid) => pay.b[cid]);
      const w = walkChain(p, chain, Y);
      if (!w.ok) return { ok: false, reason: w.reason };
      if (w.owner !== this.address) return { ok: false, reason: 'notes were not transferred to you' };
      hops = Math.max(hops, chain.length);
      total += p.a;
    }
    if (total !== pay.amount) return { ok: false, reason: 'amount does not match notes' };
    return { ok: true, amount: total, from: pay.from, notes: pay.notes.length, hops };
  }
  receive(pay) {
    const r = this.checkPayment(pay);
    if (!r.ok) return r;
    for (const n of pay.notes) {
      for (const cid of n.c) this.s.bundles[cid] = pay.b[cid];
      this.s.notes.push({ p: n.p, c: n.c });
    }
    this._hist({ kind: 'received', amount: r.amount, peer: pay.from, note: 'Verified offline, not claimed yet' });
    return r;
  }

  // Claim all notes at the mint: settles offline payments and re-splits into a fresh ladder.
  claimRequest({ withdraw = null } = {}) {
    if (!this.s.mint) throw new Error('connect a mint first');
    if (!this.s.notes.length) throw new Error('nothing to claim');
    const total = this.s.notes.reduce((x, n) => x + n.p.a, 0);
    const wd = withdraw ? withdraw.amount : 0;
    const fee = withdraw ? withdraw.fee || 0 : 0;
    if (wd + fee > total) throw new Error(fee ? `not enough balance (withdrawal fee is ${fmt(fee)} ZEC)` : 'not enough balance');
    const rest = total - wd - fee;
    const { outs, keep } = this._outputs(rest > 0 ? ladder(rest) : []);
    const id = bytesToHex(randomBytes(8));
    const ys = this.s.notes.map((n) => noteY(n.p));
    const claim = makeBundle(this.id, MINT_DEST, ys, outputsHash(outs));
    const b = {};
    for (const n of this.s.notes) for (const c of n.c) b[c] = this.s.bundles[c];
    if (this.s.pendingClaim) delete this.s.pending[this.s.pendingClaim.id];
    this.s.pending[id] = keep;
    const req = { type: 'claim', id, mint: this.s.mint.id, notes: this.s.notes.map((n) => ({ p: n.p, c: n.c })), b, claim, outputs: outs, withdraw };
    this.s.pendingClaim = { id, ys, req };
    return req;
  }
  finishClaim(resp) {
    const pc = this.s.pendingClaim;
    if (!pc || pc.id !== resp.id) throw new Error('this answer is for a different claim');
    if (!resp.ok) {
      delete this.s.pending[resp.id];
      delete this.s.pendingClaim;
      const badYs = new Set((resp.bad || []).map((x) => x.Y));
      const lost = this.s.notes.filter((n) => badYs.has(noteY(n.p)));
      this.s.notes = this.s.notes.filter((n) => !badYs.has(noteY(n.p)));
      this._gc();
      const amt = lost.reduce((x, n) => x + n.p.a, 0);
      if (amt) this._hist({ kind: 'rejected', amount: amt, note: resp.reason });
      return { ok: false, reason: resp.reason, lost: amt, bad: resp.bad || [] };
    }
    const fresh = this._finish(resp.id, resp.sigs);
    const ys = new Set(pc.ys);
    const before = this.s.notes.filter((n) => ys.has(noteY(n.p))).reduce((x, n) => x + n.p.a, 0);
    this.s.notes = this.s.notes.filter((n) => !ys.has(noteY(n.p)));
    this.s.notes.push(...fresh);
    delete this.s.pendingClaim;
    this._gc();
    if (resp.withdrawn) this._hist({ kind: 'withdraw', amount: resp.withdrawn + (resp.fee || 0), note: `Withdrawn on-chain${resp.fee ? ` (fee ${fmt(resp.fee)})` : ''} · tx ${String(resp.tx).slice(0, 10)}…`, tx: resp.tx });
    this._hist({ kind: 'claimed', amount: before - (resp.withdrawn || 0) - (resp.fee || 0), note: 'Settled at mint' });
    return { ok: true, amount: before, withdrawn: resp.withdrawn || 0, fee: resp.fee || 0, tx: resp.tx };
  }
}
