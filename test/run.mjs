import assert from 'node:assert/strict';
import { hashToCurve, blind, bytesToHex, hexToBytes, utf8ToBytes, ptHex } from '../src/crypto.js';
import { Mint, Wallet, toUnits, fmt, ladder, reachOf, noteY } from '../src/core.js';
import { encodePayload, decodePayload, toFrames, FrameCollector, FountainEncoder } from '../src/codec.js';
import qrcode from 'qrcode-generator';
import jsQR from 'jsqr';

let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n     ', e.message); process.exitCode = 1; } };
const clone = (o) => JSON.parse(JSON.stringify(o));

await t('Cashu NUT-00 hash_to_curve vectors', () => {
  const v = [
    ['0000000000000000000000000000000000000000000000000000000000000000', '024cce997d3b518f739663b757deaec95bcd9473c30a14ac2fd04023a739d1a725'],
    ['0000000000000000000000000000000000000000000000000000000000000001', '022e7158e11c9506f1aa4248bf531298daa7febd6194f003edcd9b93ade6253acf'],
    ['0000000000000000000000000000000000000000000000000000000000000002', '026cdbe15362df59cd1dd3c9c11de8aedac2106eca69236ecd9fbe117af897be4f'],
  ];
  for (const [m, y] of v) assert.equal(ptHex(hashToCurve(hexToBytes(m))), y);
});
await t('Cashu NUT-00 blinded message vector', () => {
  const { B_ } = blind('test_message', 1n);
  assert.equal(ptHex(B_), '025cc16fe33b953e2ace39653efb3e7a7049711ae1d8a2f7a9108753f1cdea742b');
});
await t('amount helpers', () => {
  assert.equal(toUnits('0.12'), 12000); assert.equal(fmt(12000), '0.12'); assert.equal(fmt(50000), '0.50'); assert.equal(fmt(12345), '0.12345'); assert.equal(fmt(100000), '1.00'); assert.equal(fmt(1), '0.00001');
  const l = ladder(50000); assert.equal(l.reduce((a, b) => a + b, 0), 50000);
  assert.ok(reachOf(l.map((a) => ({ p: { a } }))) >= 32767);
});

const mint = Mint.create('Warung mint');
const mk = (name) => { const w = Wallet.create(name); w.setMint(mint.info()); return w; };
const alice = mk('Alice'), bob = mk('Bob'), citra = mk('Citra'), mallory = mk('Mallory');
const deposit = (w, zec) => w.finishDeposit(mint.deposit(w.depositRequest(toUnits(zec))));

await t('deposit gives verified notes', () => { assert.equal(deposit(alice, '0.5'), 50000); assert.equal(alice.balance().settled, 50000); });

let payBob;
await t('offline payment verifies and survives encode + QR frames', async () => {
  payBob = alice.pay(toUnits('0.12'), bob.address);
  const text = await encodePayload(payBob);
  const frames = toFrames(text);
  console.log('      payment:', JSON.stringify(payBob).length, 'bytes json,', text.length, 'chars encoded,', frames.length, 'QR frames');
  const col = new FrameCollector(); let res;
  for (const f of [...frames].reverse()) res = col.push(f);
  assert.ok(res.done);
  const back = await decodePayload(res.text);
  const r = bob.receive(back);
  assert.ok(r.ok, r.reason); assert.equal(bob.balance().offline, 12000); assert.equal(alice.balance().total, 38000);
});

await t('relay cannot redirect a payment (both signatures break)', () => {
  const p = clone(payBob); const bid = Object.keys(p.b)[0]; p.b[bid].to = mallory.address; p.to = mallory.address;
  const r = mallory.checkPayment(p); assert.ok(!r.ok); assert.match(r.reason, /signature invalid/);
});
await t('tampered ML-DSA signature alone is rejected', () => {
  const p = clone(payBob); const bid = Object.keys(p.b)[0]; const q = p.b[bid].sig.q;
  p.b[bid].sig.q = (q[10] === 'A' ? 'B' : 'A') + q.slice(1).replace(/^./, (c) => c);
  p.b[bid].sig.q = q.slice(0, 100) + (q[100] === 'A' ? 'B' : 'A') + q.slice(101);
  const fresh = mk('Bob2'); fresh.s.seed = bob.s.seed; const b2 = new Wallet(clone(bob.s)); b2.s.notes = []; 
  const r = b2.checkPayment(p); assert.ok(!r.ok); assert.equal(r.reason, 'post-quantum signature invalid');
});
await t('tampered Schnorr signature alone is rejected', () => {
  const p = clone(payBob); const bid = Object.keys(p.b)[0]; const s = p.b[bid].sig.s;
  p.b[bid].sig.s = s.slice(0, 70) + (s[70] === '0' ? '1' : '0') + s.slice(71);
  const b2 = new Wallet(clone(bob.s)); b2.s.notes = [];
  const r = b2.checkPayment(p); assert.ok(!r.ok); assert.equal(r.reason, 'classic signature invalid');
});
await t('forged notes from another mint are rejected offline', () => {
  const fake = Mint.create('Fake'); const eve = Wallet.create('Eve'); eve.setMint(fake.info());
  eve.finishDeposit(fake.deposit(eve.depositRequest(1000)));
  const p = eve.pay(1000, citra.address); p.mint = mint.id;
  const r = citra.checkPayment(p); assert.ok(!r.ok); assert.match(r.reason, /forged/);
});

await t('2-hop: Bob forwards offline to Citra before claiming', () => {
  const fwd = bob.s.notes[0].p.a; const p = bob.pay(fwd, citra.address);
  const r = citra.receive(p); assert.ok(r.ok, r.reason); assert.equal(r.hops, 2);
  const res = citra.finishClaim(mint.claim(citra.claimRequest())); assert.ok(res.ok, res.reason);
  assert.equal(citra.balance().settled, fwd);
});

await t('Bob claims the rest; replaying the claim fails', () => {
  const req = bob.claimRequest(); const resp = mint.claim(req);
  assert.ok(resp.ok, resp.reason); assert.ok(bob.finishClaim(resp).ok);
  const again = mint.claim(req); assert.ok(!again.ok);
});

await t('double-spend: Alice pays Bob and Citra with the same notes, cheater named', () => {
  const amt = alice.s.notes[0].p.a;
  const p1 = alice.pay(amt, bob.address, { cheat: true });
  const p2 = alice.pay(amt, citra.address, { use: alice.lastPick });
  assert.deepEqual(p1.notes.map((n) => noteY(n.p)).sort(), p2.notes.map((n) => noteY(n.p)).sort());
  assert.ok(bob.receive(p1).ok); assert.ok(citra.receive(p2).ok);
  assert.ok(bob.finishClaim(mint.claim(bob.claimRequest())).ok);
  const r = citra.finishClaim(mint.claim(citra.claimRequest()));
  assert.ok(!r.ok); assert.equal(r.bad[0].cheater, alice.address); assert.equal(r.lost, amt);
  assert.equal(mint.s.cheats[0].cheater, alice.address);
});

await t('owner pays offline then claims herself: caught when receiver claims', () => {
  const p = alice.pay(alice.s.notes[0].p.a, citra.address, { cheat: true });
  assert.ok(citra.receive(p).ok);
  assert.ok(alice.finishClaim(mint.claim(alice.claimRequest())).ok);
  const r = citra.finishClaim(mint.claim(citra.claimRequest()));
  assert.ok(!r.ok); assert.equal(r.bad[0].cheater, alice.address);
});

await t('withdraw (simulated) reduces reserve', () => {
  const before = mint.s.reserve; const tot = citra.balance().total;
  const r = citra.finishClaim(mint.claim(citra.claimRequest({ withdraw: { amount: 1000, to: 'u1' + 'q'.repeat(70) } })));
  assert.ok(r.ok, r.reason); assert.equal(mint.s.reserve, before - 1000); assert.equal(citra.balance().total, tot - 1000);
});

await t('mint + wallet survive JSON save/load', () => {
  const m2 = new Mint(clone(mint.toJSON())); assert.equal(m2.id, mint.id);
  const w2 = new Wallet(clone(bob.toJSON())); w2.setMint(m2.info()); assert.equal(w2.address, bob.address);
  const p = w2.pay(512, alice.address); assert.ok(alice.receive(p).ok);
});

await t('animated QR frames decode with jsQR from real QR images', async () => {
  const text = await encodePayload(payBob);
  const frames = toFrames(text);
  const col = new FrameCollector(); let res;
  for (const f of frames) {
    const q = qrcode(0, 'L'); q.addData(f, 'Byte'); q.make();
    const n = q.getModuleCount(), scale = 4, quiet = 4, size = (n + quiet * 2) * scale;
    const px = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x))
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const i = (((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx) * 4; px[i] = px[i + 1] = px[i + 2] = 0;
      }
    const d = jsQR(px, size, size); assert.ok(d, 'frame not decoded'); res = col.push(d.data);
  }
  assert.ok(res.done); assert.equal(res.text, text);
  const q = qrcode(0, 'L'); q.addData(frames[0], 'Byte'); q.make(); console.log('      QR version per frame:', (q.getModuleCount() - 17) / 4);
});


await t('fountain QR: rebuilds from any frames, in any order, with heavy loss', async () => {
  const text = await encodePayload(payBob);
  let worst = 0, total = 0;
  for (let trial = 0; trial < 200; trial++) {
    const enc = new FountainEncoder(text);
    const col = new FrameCollector();
    let seq = trial % 7, got = 0, res;
    // receiver misses ~40% of frames and starts mid-loop
    for (;;) {
      const f = enc.frame(seq++);
      if (Math.random() < 0.4) continue;
      got++; res = col.push(f);
      if (res.done) break;
      if (got > enc.n * 4) throw new Error('did not converge');
    }
    assert.equal(res.text, text);
    worst = Math.max(worst, got); total += got;
  }
  const n = new FountainEncoder(text).n;
  console.log(`      ${n} blocks: average ${(total / 200).toFixed(1)} frames needed, worst ${worst}`);
});
await t('fountain QR frames decode from real QR images', async () => {
  const text = await encodePayload(payBob);
  const enc = new FountainEncoder(text);
  const col = new FrameCollector(); let res;
  for (let seq = 0; !res?.done; seq += 2) { // only every other frame
    const q = qrcode(0, 'L'); q.addData(enc.frame(seq), 'Byte'); q.make();
    const n = q.getModuleCount(), scale = 4, quiet = 4, size = (n + quiet * 2) * scale;
    const px = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x))
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) { const i = (((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
    const d = jsQR(px, size, size); assert.ok(d); res = col.push(d.data);
    if (seq > 400) throw new Error('no convergence');
  }
  assert.equal(res.text, text);
  const q = qrcode(0, 'L'); q.addData(enc.frame(0), 'Byte'); q.make(); console.log('      QR version per fountain frame:', (q.getModuleCount() - 17) / 4);
});
await t('fountain also carries a plain address', async () => {
  const enc = new FountainEncoder(bob.address); const col = new FrameCollector();
  assert.equal(col.push(enc.frame(0)).text, bob.address);
});

console.log(`\n${pass} passed`);
