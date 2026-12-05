// End-to-end test of the mint server with the simulated chain.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Wallet } from '../src/core.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'qzec-'));
const PORT = 18000 + Math.floor(Math.random() * 1000);
let srv;
let base = `http://127.0.0.1:${PORT}`;
const start = (extra = {}, port = PORT, data = dir, quiet = false) => new Promise((res, rej) => {
  base = `http://127.0.0.1:${port}`;
  srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, ZEC_BACKEND: 'sim', DATA_DIR: data, PORT: String(port), SYNC_INTERVAL_SEC: '3600', ADMIN_TOKEN: 'secret-token', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => d.toString().includes('port') && res());
  srv.stderr.on('data', (d) => quiet || process.stderr.write(d));
  srv.on('exit', (c) => rej(new Error('server exited ' + c)));
});
const stop = async () => { srv.removeAllListeners('exit'); srv.kill(); await new Promise((r) => setTimeout(r, 300)); };
const api = async (p, body, headers = {}) => {
  const r = await fetch(base + p, body ? { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) } : { headers });
  return { status: r.status, j: await r.json() };
};
const ADMIN = { authorization: 'Bearer secret-token' };
let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n     ', e.message); process.exitCode = 1; } };

await start();
const { j: info } = await api('/api/info');
const alice = Wallet.create('Alice'), bob = Wallet.create('Bob');
alice.setMint(info); bob.setMint(info);

await t('info: testnet, keys, fee', () => { assert.equal(info.network, 'test'); assert.equal(Object.keys(info.keys).length, 31); assert.equal(info.fees.withdraw, 20); });

let quote;
await t('deposit quote gives a ZIP-321 URI with memo', async () => {
  const { status, j } = await api('/api/deposit/quote', { amount: 50000 });
  assert.equal(status, 200, JSON.stringify(j)); quote = j;
  assert.match(j.uri, /^zcash:utest1sim.*\?amount=0\.5&memo=/); assert.equal(j.state, 'waiting');
});
await t('cannot issue before payment', async () => {
  const r = await api(`/api/deposit/${quote.id}/issue`, alice.depositRequest(50000));
  assert.equal(r.status, 409);
});
await t('underpaid or unmined deposit stays waiting', async () => {
  await api('/api/dev/pay', { id: quote.id, zats: quote.zats - 1 });
  await api('/api/dev/pay', { id: quote.id, mined: false });
  assert.equal((await api(`/api/deposit/${quote.id}`)).j.state, 'waiting');
});
let issueReq;
await t('confirmed payment -> notes issued, retry is safe', async () => {
  await api('/api/dev/pay', { id: quote.id });
  assert.equal((await api(`/api/deposit/${quote.id}`)).j.state, 'paid');
  issueReq = alice.depositRequest(50000);
  const r = await api(`/api/deposit/${quote.id}/issue`, issueReq);
  assert.equal(r.status, 200, JSON.stringify(r.j));
  const again = await api(`/api/deposit/${quote.id}/issue`, issueReq);
  assert.deepEqual(again.j, r.j);
  assert.equal(alice.finishDeposit(r.j), 50000);
  const other = await api(`/api/deposit/${quote.id}/issue`, alice.depositRequest(50000));
  assert.equal(other.status, 409);
});
await t('offline payment, then Bob settles online', async () => {
  const p = alice.pay(12000, bob.address);
  assert.ok(bob.receive(p).ok);
  const r = await api('/api/claim', bob.claimRequest());
  assert.ok(r.j.ok, r.j.reason); assert.ok(bob.finishClaim(r.j).ok);
  assert.equal(bob.balance().settled, 12000);
});
await t('lost response: resending the same claim returns the same answer', async () => {
  const p = alice.pay(alice.s.notes[0].p.a, bob.address);
  assert.ok(bob.receive(p).ok);
  const req = bob.claimRequest();
  const r1 = await api('/api/claim', req);
  const r2 = await api('/api/claim', bob.s.pendingClaim.req);
  assert.ok(r1.j.ok); assert.deepEqual(r2.j, r1.j);
  assert.ok(bob.finishClaim(r2.j).ok);
});
await t('withdrawal: wrong network address rejected, nothing spent', async () => {
  const tot = bob.balance().total;
  const r = await api('/api/claim', bob.claimRequest({ withdraw: { amount: 5000, fee: 20, to: 'u1' + 'q'.repeat(70) } }));
  assert.ok(!r.j.ok); assert.match(r.j.reason, /network/);
  bob.finishClaim(r.j); assert.equal(bob.balance().total, tot);
});
await t('withdrawal without fee rejected', async () => {
  const r = await api('/api/claim', bob.claimRequest({ withdraw: { amount: 5000, to: 'utest1' + 'q'.repeat(70) } }));
  assert.ok(!r.j.ok); assert.match(r.j.reason, /fee/); bob.finishClaim(r.j);
});
await t('withdrawal pays on-chain and returns txid', async () => {
  const r = await api('/api/claim', bob.claimRequest({ withdraw: { amount: 5000, fee: 20, to: 'utest1' + 'q'.repeat(70) } }));
  assert.ok(r.j.ok, r.j.reason); assert.match(r.j.tx, /^[0-9a-f]{64}$/);
  const before = bob.balance().total;
  const f = bob.finishClaim(r.j); assert.ok(f.ok);
  assert.equal(bob.balance().total, before - 5000 - 20);
});
await t('double-spend across the server is caught and named', async () => {
  const carol = Wallet.create('Carol'); carol.setMint(info);
  const amt = alice.s.notes[0].p.a;
  const p1 = alice.pay(amt, bob.address, { cheat: true });
  const p2 = alice.pay(amt, carol.address, { use: alice.lastPick });
  assert.ok(bob.receive(p1).ok); assert.ok(carol.receive(p2).ok);
  const first = await api('/api/claim', bob.claimRequest());
  assert.ok(first.j.ok, first.j.reason); assert.ok(bob.finishClaim(first.j).ok);
  const r = await api('/api/claim', carol.claimRequest());
  assert.ok(!r.j.ok); assert.equal(r.j.bad[0].cheater, alice.address);
});
await t('state survives a restart', async () => {
  await stop();
  await start();
  const { j } = await api('/api/info');
  assert.equal(j.id, info.id);
  const c = Wallet.create('Dan'); c.setMint(j);
  const p = alice.pay(alice.s.notes[0].p.a, c.address);
  assert.ok(c.receive(p).ok);
  const r = await api('/api/claim', c.claimRequest()); assert.ok(r.j.ok, r.j.reason);
  const replay = await api(`/api/deposit/${quote.id}/issue`, alice.depositRequest(50000)); assert.equal(replay.status, 409);
});
await t('admin endpoint needs the token', async () => {
  assert.equal((await fetch(base + '/api/admin')).status, 401);
  const r = await fetch(base + '/api/admin', { headers: { authorization: 'Bearer secret-token' } });
  assert.equal(r.status, 200); const j = await r.json(); assert.ok(j.quotes.length >= 1);
});
await t('bad input is handled', async () => {
  assert.equal((await api('/api/deposit/quote', { amount: -5 })).status, 400);
  assert.equal((await api('/api/deposit/quote', { amount: 99999999 })).status, 400);
  assert.equal((await api('/api/claim', { type: 'claim', mint: 'x' })).j.ok, false);
  const r = await fetch(base + '/api/claim', { method: 'POST', body: '{nope' }); assert.equal(r.status, 400);
});

// ---------- mainnet beta rules ----------
await stop();
await t('mainnet refuses to start on testnet data', async () => {
  await assert.rejects(start({ NETWORK: 'main' }, PORT + 1, dir, true), /exited 1/);
});
const mdir = mkdtempSync(path.join(os.tmpdir(), 'qzec-main-'));
await start({ NETWORK: 'main' }, PORT + 2, mdir);
const { j: minfo } = await api('/api/info');
await t('mainnet: beta caps 0.01 per deposit, 0.1 total, 15 min confirmations', () => {
  assert.equal(minfo.network, 'main'); assert.equal(minfo.beta, true); assert.equal(minfo.requireTerms, true);
  assert.equal(minfo.limits.maxDeposit, 1000); assert.equal(minfo.limits.maxOutstanding, 10000); assert.equal(minfo.limits.minConfMinutes, 15);
  assert.equal(minfo.paused.deposits, false);
});
await t('mainnet: quote needs accepted terms and respects the cap', async () => {
  assert.equal((await api('/api/deposit/quote', { amount: 1000 })).status, 400);
  assert.equal((await api('/api/deposit/quote', { amount: 1001, acceptedTerms: true })).status, 400);
  assert.equal((await api('/api/deposit/quote', { amount: 1000, acceptedTerms: true })).status, 200);
});
const eve = Wallet.create('Eve'); eve.setMint(minfo);
let mq;
await t('mainnet: fresh deposit waits for confirmations', async () => {
  mq = (await api('/api/deposit/quote', { amount: 1000, acceptedTerms: true })).j;
  await api('/api/dev/pay', { id: mq.id, ageMs: 60000 });
  const st = (await api(`/api/deposit/${mq.id}`)).j;
  assert.equal(st.state, 'waiting'); assert.equal(st.seen, true); assert.equal(st.confirmMinutes, 15);
  await api('/api/dev/pay', { id: mq.id, ageMs: 16 * 60000 });
  assert.equal((await api(`/api/deposit/${mq.id}`)).j.state, 'paid');
  const r = await api(`/api/deposit/${mq.id}/issue`, eve.depositRequest(1000));
  assert.equal(eve.finishDeposit(r.j), 1000);
});
await t('mainnet: total cap counts open quotes', async () => {
  for (let i = 0; i < 8; i++) assert.equal((await api('/api/deposit/quote', { amount: 1000, acceptedTerms: true })).status, 200);
  const r = await api('/api/deposit/quote', { amount: 1000, acceptedTerms: true });
  assert.equal(r.status, 400); assert.match(r.j.error, /full/);
});
await t('pause switch needs admin and blocks deposits and withdrawals', async () => {
  assert.equal((await api('/api/admin/pause', { deposits: true })).status, 401);
  const r = await api('/api/admin/pause', { deposits: true, withdrawals: true, reason: 'maintenance' }, ADMIN);
  assert.equal(r.status, 200); assert.equal((await api('/api/info')).j.paused.withdrawals, true);
  assert.equal((await api('/api/deposit/quote', { amount: 100, acceptedTerms: true })).status, 503);
  const before = eve.balance().total;
  const w = await api('/api/claim', eve.claimRequest({ withdraw: { amount: 500, fee: 20, to: 'u1' + 'q'.repeat(70) } }));
  assert.equal(w.j.ok, false); assert.match(w.j.reason, /paused/);
  eve.finishClaim(w.j); assert.equal(eve.balance().total, before);
  await api('/api/admin/pause', { deposits: false, withdrawals: false }, ADMIN);
  assert.equal((await api('/api/info')).j.paused.withdrawals, false);
});
await t('withdrawal works on mainnet when not paused', async () => {
  const w = await api('/api/claim', eve.claimRequest({ withdraw: { amount: 500, fee: 20, to: 'u1' + 'q'.repeat(70) } }));
  assert.ok(w.j.ok, w.j.reason); assert.ok(eve.finishClaim(w.j).ok);
});
await t('safety stop: chain balance below ecash pauses withdrawals', async () => {
  const r = await api('/api/dev/drain', { zats: 1200000 });
  assert.equal(r.j.paused.withdrawals, true); assert.match(r.j.paused.reason, /safety/);
  const w = await api('/api/claim', eve.claimRequest({ withdraw: { amount: 100, fee: 20, to: 'u1' + 'q'.repeat(70) } }));
  assert.equal(w.j.ok, false); eve.finishClaim(w.j);
});
await t('pause state survives a restart', async () => {
  await stop(); await start({ NETWORK: 'main' }, PORT + 2, mdir);
  assert.equal((await api('/api/info')).j.paused.withdrawals, true);
});
await stop();
console.log(`\n${pass} passed`);
