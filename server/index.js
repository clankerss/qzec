// qzec mint server: issues ecash notes for real ZEC deposits, settles notes, pays withdrawals.
import http from 'node:http';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Mint, fmt, short, isZcashAddress } from '../src/core.js';
import { Store, Lock } from './store.js';
import { backendFromEnv, ZATS_PER_UNIT } from './zec.js';

const env = process.env;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = env.DATA_DIR || path.join(HERE, '..', 'data');
const NETWORK = env.NETWORK === 'main' ? 'main' : 'test';
const PORT = Number(env.PORT || 8080);
const MAIN = NETWORK === 'main';
const flag = (v) => /^(1|true|yes|on)$/i.test(String(v || ''));
const CFG = {
  name: env.MINT_NAME || (MAIN ? 'qzec mint (beta)' : 'qzec testnet mint'),
  withdrawFee: Number(env.WITHDRAW_FEE_UNITS || 20), // 0.0002 ZEC, covers the ZIP-317 network fee
  maxDeposit: Number(env.MAX_DEPOSIT_UNITS || (MAIN ? 1000 : 1000000)), // mainnet 0.01 ZEC, testnet 10 TAZ
  maxOutstanding: Number(env.MAX_OUTSTANDING_UNITS || (MAIN ? 10000 : 100000000)), // mainnet 0.1 ZEC of ecash in total
  minConfMinutes: Number(env.MIN_CONF_MINUTES ?? (MAIN ? 15 : 0)), // deposit must be this old on-chain (~12 blocks)
  requireTerms: MAIN || flag(env.REQUIRE_TERMS),
  quoteTtlMin: Number(env.QUOTE_TTL_MIN || 60),
  syncSec: Number(env.SYNC_INTERVAL_SEC || 60),
  publicUrl: env.PUBLIC_URL || '',
  admin: env.ADMIN_TOKEN || '',
};

const store = new Store(DATA);
const lock = new Lock();
const zec = backendFromEnv(env, DATA);
const state = store.load(() => ({ mint: Mint.create(CFG.name).toJSON(), quotes: {}, journal: {}, done: {}, network: NETWORK }));
state.done ||= {};
state.network ||= 'test'; // data from before this field existed is always testnet
if (state.network !== NETWORK) {
  console.error(`Refusing to start: data in ${DATA} belongs to the ${state.network}net mint, but NETWORK=${NETWORK}. Use a separate volume for each network.`);
  process.exit(1);
}
// Pause switches: environment variables, or the admin API (kept in state).
state.pause ||= { deposits: false, withdrawals: false, reason: '' };
const paused = () => ({
  deposits: flag(env.PAUSE_DEPOSITS) || state.pause.deposits,
  withdrawals: flag(env.PAUSE_WITHDRAWALS) || state.pause.withdrawals,
  reason: state.pause.reason || (flag(env.PAUSE_DEPOSITS) || flag(env.PAUSE_WITHDRAWALS) ? 'paused by the operator' : ''),
});
if (env.MINT_NAME) state.mint.name = env.MINT_NAME;
const mint = new Mint(state.mint);
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- crash safety ----------
// A withdrawal is journaled before the ZEC is sent. If the process died between sending and saving,
// the notes are marked spent on restart so the same notes can never be paid out twice.
for (const [id, j] of Object.entries(state.journal || {})) {
  for (const [Y, full] of j.chains) if (!state.mint.spent[Y]) state.mint.spent[Y] = full;
  state.mint.redeemed += j.total;
  state.mint.log.unshift({ t: Date.now(), msg: `Recovered interrupted withdrawal ${id} (${fmt(j.wd)} ZEC to ${short(j.to)}): notes marked spent, check the wallet history` });
  delete state.journal[id];
}
await store.save();

// ---------- chain watcher ----------
let mintAddress = null;
let lastSync = { at: 0, ok: false, error: null, height: null, balance: null };
async function syncOnce() {
  try {
    if (await zec.init()) log('created a new mint wallet');
    await zec.sync();
    if (!mintAddress) mintAddress = await zec.address();
    const [bal, rx] = await Promise.all([zec.balance(), zec.receives()]);
    lastSync = { at: Date.now(), ok: true, error: null, height: bal.height, balance: bal };
    // Safety stop: every unit of ecash must be backed by ZEC the mint holds on-chain.
    const need = outstanding() * ZATS_PER_UNIT;
    if (bal.total < need && !state.pause.withdrawals) {
      state.pause = { ...state.pause, withdrawals: true, reason: 'automatic safety stop: on-chain balance below issued ecash' };
      state.mint.log.unshift({ t: Date.now(), msg: `ALERT: on-chain ${bal.total} zats < ecash ${need} zats. Withdrawals paused.` });
      log('ALERT solvency', bal.total, need);
      await store.save();
    }
    await lock.run(async () => {
      let changed = false;
      for (const q of Object.values(state.quotes)) {
        if (q.state !== 'waiting') continue;
        const confirmed = (r) => r.mined && (!CFG.minConfMinutes || (r.timeMs && Date.now() - r.timeMs >= CFG.minConfMinutes * 60000));
        const seen = rx.find((r) => r.memo === q.memo && r.zats >= q.zats);
        if (seen && !q.seenAt) {
          q.seenAt = Date.now();
          changed = true;
        }
        const hit = rx.find((r) => r.memo === q.memo && r.zats >= q.zats && confirmed(r));
        if (hit) {
          q.state = 'paid';
          q.paidAt = Date.now();
          q.receivedZats = hit.zats;
          changed = true;
          log('deposit paid', q.id, fmt(q.amount));
        } else if (Date.now() > q.expiresAt + 7 * 86400000) {
          q.state = 'expired';
          changed = true;
        }
      }
      if (changed) await store.save();
    });
  } catch (e) {
    lastSync = { ...lastSync, at: Date.now(), ok: false, error: e.message };
    log('sync error:', e.message);
  }
}
let syncing = null;
const syncSoon = () => (syncing ||= syncOnce().finally(() => (syncing = null)));
setInterval(syncSoon, CFG.syncSec * 1000);
syncSoon();

// ---------- http helpers ----------
const MAX_BODY = 4 * 1024 * 1024;
function body(req) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > MAX_BODY) {
        reject(Object.assign(new Error('request too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}
function send(res, status, obj) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}
const rate = new Map();
function limited(req, key, max) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
  const k = key + ip;
  const now = Date.now();
  const r = rate.get(k) || { n: 0, t: now };
  if (now - r.t > 60000) Object.assign(r, { n: 0, t: now });
  r.n++;
  rate.set(k, r);
  return r.n > max;
}
const outstanding = () => state.mint.issued - state.mint.redeemed;
const zip321 = (addr, zats, memo) => `zcash:${addr}?amount=${(zats / 1e8).toFixed(8).replace(/\.?0+$/, '')}&memo=${Buffer.from(memo).toString('base64url')}`;

function info() {
  const i = mint.info();
  return {
    ...i,
    v: 1,
    url: CFG.publicUrl,
    network: NETWORK,
    unit: { zatoshis: ZATS_PER_UNIT },
    fees: { withdraw: CFG.withdrawFee },
    limits: { maxDeposit: CFG.maxDeposit, maxOutstanding: CFG.maxOutstanding, room: Math.max(0, CFG.maxOutstanding - outstanding()), minConfMinutes: CFG.minConfMinutes },
    beta: MAIN,
    requireTerms: CFG.requireTerms,
    paused: paused(),
    backend: zec.kind,
    status: {
      synced: lastSync.ok,
      lastSync: lastSync.at,
      height: lastSync.height,
      onchainZats: lastSync.balance?.total ?? null,
      outstandingUnits: outstanding(),
    },
  };
}

// ---------- routes ----------
const routes = {
  'GET /api/info': async () => [200, info()],
  'GET /api/health': async () => [200, { ok: true, synced: lastSync.ok, error: lastSync.error }],

  'POST /api/deposit/quote': async (req) => {
    if (limited(req, 'q', 20)) return [429, { error: 'too many requests, try again in a minute' }];
    const b = await body(req);
    if (paused().deposits) return [503, { error: 'Deposits are paused right now' + (paused().reason ? ` (${paused().reason})` : '') + '. Please try later.' }];
    if (CFG.requireTerms && b.acceptedTerms !== true) return [400, { error: 'Please confirm you understand the beta terms first.' }];
    const amount = Number(b.amount);
    if (!Number.isInteger(amount) || amount <= 0) return [400, { error: 'amount must be a positive whole number of units' }];
    if (amount > CFG.maxDeposit) return [400, { error: `maximum deposit is ${fmt(CFG.maxDeposit)} ZEC` }];
    const pendingQ = Object.values(state.quotes).filter((q) => q.state === 'waiting' || q.state === 'paid').reduce((x, q) => x + q.amount, 0);
    if (outstanding() + pendingQ + amount > CFG.maxOutstanding) return [400, { error: `This mint is full for now (beta limit ${fmt(CFG.maxOutstanding)} ZEC in total). Try a smaller amount or later.` }];
    if (!mintAddress) {
      await syncSoon();
      if (!mintAddress) return [503, { error: 'mint wallet is still starting, try again shortly' }];
    }
    return lock.run(async () => {
      const id = randomBytes(8).toString('hex');
      const memo = 'qzec:' + id;
      const zats = amount * ZATS_PER_UNIT;
      const q = { id, amount, zats, memo, address: mintAddress, state: 'waiting', createdAt: Date.now(), expiresAt: Date.now() + CFG.quoteTtlMin * 60000 };
      state.quotes[id] = q;
      await store.save();
      return [200, { ...q, uri: zip321(mintAddress, zats, memo) }];
    });
  },

  'GET /api/deposit/:id': async (req, id) => {
    const q = state.quotes[id];
    if (!q) return [404, { error: 'unknown deposit' }];
    if (q.state === 'waiting' && Date.now() - lastSync.at > 15000) syncSoon();
    return [200, { id: q.id, state: q.state, seen: !!q.seenAt, confirmMinutes: CFG.minConfMinutes, amount: q.amount, zats: q.zats, memo: q.memo, address: q.address, uri: zip321(q.address, q.zats, q.memo), expiresAt: q.expiresAt, lastSync: lastSync.at, height: lastSync.height }];
  },

  'POST /api/deposit/:id/issue': async (req, id) => {
    const b = await body(req);
    return lock.run(async () => {
      const q = state.quotes[id];
      if (!q) return [404, { error: 'unknown deposit' }];
      if (q.issued && q.issued.reqId === b.id) return [200, q.issued.resp]; // safe retry
      if (q.state !== 'paid') return [409, { error: q.state === 'issued' ? 'notes already issued for this deposit' : 'deposit not confirmed yet' }];
      if (b.type !== 'deposit' || b.mint !== mint.id || Number(b.amount) !== q.amount || !Array.isArray(b.outputs)) return [400, { error: 'bad issue request' }];
      let resp;
      try {
        resp = { type: 'minted', id: b.id, ok: true, sigs: mint.issue(b.outputs, q.amount) };
      } catch (e) {
        return [400, { error: e.message }];
      }
      q.state = 'issued';
      q.issued = { reqId: b.id, resp, at: Date.now() };
      await store.save();
      return [200, resp];
    });
  },

  'POST /api/claim': async (req) => {
    if (limited(req, 'c', 30)) return [429, { error: 'too many requests, try again in a minute' }];
    const b = await body(req);
    if (b.type !== 'claim') return [400, { error: 'not a claim' }];
    return lock.run(async () => {
      // Same claim sent again (lost response): answer with the stored result, never redo it.
      if (b.id && state.done[b.id]) return [200, state.done[b.id].resp];
      const prep = mint.prepareClaim(b, { fee: CFG.withdrawFee, validateAddress: (a) => isZcashAddress(a, NETWORK) });
      if (!prep.ok) {
        await store.save(); // keeps any cheater proof
        return [200, prep.resp];
      }
      let tx = null;
      if (prep.wd) {
        if (paused().withdrawals) return [200, { type: 'claimed', id: b.id, ok: false, reason: 'Withdrawals are paused right now' + (paused().reason ? ` (${paused().reason})` : '') + '. Your notes are safe; try again later.', bad: [] }];
        const zats = prep.wd * ZATS_PER_UNIT;
        let bal;
        try {
          bal = await zec.balance();
        } catch (e) {
          return [200, { type: 'claimed', id: b.id, ok: false, reason: 'mint wallet unavailable: ' + e.message, bad: [] }];
        }
        if (bal.total < outstanding() * ZATS_PER_UNIT) {
          state.pause = { ...state.pause, withdrawals: true, reason: 'automatic safety stop: on-chain balance below issued ecash' };
          await store.save();
          return [200, { type: 'claimed', id: b.id, ok: false, reason: 'Withdrawals are paused by an automatic safety check. Your notes are safe.', bad: [] }];
        }
        if (bal.spendable < zats + CFG.withdrawFee * ZATS_PER_UNIT) {
          return [200, { type: 'claimed', id: b.id, ok: false, reason: 'the mint has not got enough confirmed ZEC to pay this right now. Try again later or withdraw less.', bad: [] }];
        }
        state.journal[b.id] = { chains: prep.chains, total: prep.total, wd: prep.wd, to: b.withdraw.to, at: Date.now() };
        await store.save();
        try {
          tx = await zec.send(b.withdraw.to, zats, 'qzec withdrawal');
        } catch (e) {
          delete state.journal[b.id];
          await store.save();
          log('withdraw failed', e.message);
          return [200, { type: 'claimed', id: b.id, ok: false, reason: 'withdrawal failed, nothing was spent: ' + e.message, bad: [] }];
        }
      }
      const resp = mint.commitClaim(prep, { tx });
      delete state.journal[b.id];
      state.done[b.id] = { resp, at: Date.now() };
      const ids = Object.keys(state.done);
      if (ids.length > 5000) for (const k of ids.sort((x, y) => state.done[x].at - state.done[y].at).slice(0, ids.length - 5000)) delete state.done[k];
      await store.save();
      return [200, resp];
    });
  },

  'GET /api/admin': async (req) => {
    if (!isAdmin(req)) return [401, { error: 'unauthorized' }];
    const qs = Object.values(state.quotes).sort((a, b) => b.createdAt - a.createdAt).slice(0, 50).map(({ issued, ...q }) => q);
    return [200, { info: info(), address: mintAddress, sync: lastSync, stats: mint.stats(), fees: state.mint.fees || 0, quotes: qs, cheats: state.mint.cheats.slice(0, 20).map((c) => ({ cheater: c.cheater, amount: c.amount, notes: c.ys.length, t: c.t })), log: state.mint.log.slice(0, 50) }];
  },
};

const isAdmin = (req) => {
  const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return CFG.admin && tok.length === CFG.admin.length && timingSafeEqual(Buffer.from(tok), Buffer.from(CFG.admin));
};
// Emergency switch: POST /api/admin/pause {"deposits": true, "withdrawals": true, "reason": "..."}
routes['POST /api/admin/pause'] = async (req) => {
  if (!isAdmin(req)) return [401, { error: 'unauthorized' }];
  const b = await body(req);
  return lock.run(async () => {
    state.pause = {
      deposits: typeof b.deposits === 'boolean' ? b.deposits : state.pause.deposits,
      withdrawals: typeof b.withdrawals === 'boolean' ? b.withdrawals : state.pause.withdrawals,
      reason: typeof b.reason === 'string' ? b.reason.slice(0, 140) : state.pause.reason,
    };
    if (!state.pause.deposits && !state.pause.withdrawals) state.pause.reason = '';
    state.mint.log.unshift({ t: Date.now(), msg: `Operator set pause: deposits ${state.pause.deposits}, withdrawals ${state.pause.withdrawals}` });
    await store.save();
    return [200, { ok: true, paused: paused() }];
  });
};

// test hook, only with the simulated backend
if (zec.kind === 'simulated') {
  routes['POST /api/dev/pay'] = async (req) => {
    const b = await body(req);
    const q = state.quotes[b.id];
    if (!q) return [404, { error: 'unknown deposit' }];
    zec.pay(b.zats ?? q.zats, b.memo ?? q.memo, b.mined ?? true, b.ageMs ?? 3600000);
    await syncOnce();
    return [200, { ok: true, state: state.quotes[b.id].state }];
  };
  // pretend ZEC left the mint wallet (to test the safety stop)
  routes['POST /api/dev/drain'] = async (req) => {
    const b = await body(req);
    zec.sent.push({ address: 'drain', zats: Number(b.zats) || 0, memo: '', txid: 'drain' });
    await syncOnce();
    return [200, { ok: true, paused: paused() }];
  };
}

// ---------- static web app (optional) ----------
const WEB = path.join(HERE, '..', 'dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
async function serveStatic(req, res, p) {
  if (!existsSync(WEB)) return false;
  const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
  const file = path.join(WEB, rel);
  if (!file.startsWith(WEB)) return false;
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': rel === 'index.html' || rel === 'sw.js' ? 'no-cache' : 'public, max-age=3600' });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') return send(res, 204, {});
  let handler = routes[`${req.method} ${url.pathname}`];
  let param;
  if (!handler) {
    const m = /^\/api\/deposit\/([0-9a-f]{16})(\/issue)?$/.exec(url.pathname);
    if (m) {
      handler = routes[`${req.method} /api/deposit/:id${m[2] || ''}`];
      param = m[1];
    }
  }
  try {
    if (handler) {
      const [status, obj] = await handler(req, param);
      return send(res, status, obj);
    }
    if (req.method === 'GET' && (await serveStatic(req, res, url.pathname))) return;
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, e.status || 500, { error: e.status ? e.message : 'server error' });
    if (!e.status) log('error', e);
  }
});
server.listen(PORT, () => log(`qzec mint "${mint.name}" (${mint.id}) on ${NETWORK}net, backend ${zec.kind}, port ${PORT}, data ${DATA}, max deposit ${fmt(CFG.maxDeposit)}, max total ${fmt(CFG.maxOutstanding)}, confirmations ${CFG.minConfMinutes} min`));

export { server, state, zec, mint, syncOnce };
