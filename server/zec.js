// Zcash wallet backends for the mint.
//
// DevtoolBackend drives zcash-devtool (https://github.com/zcash/zcash-devtool), the Zcash core
// team's command-line wallet built on zcash_client_backend + zcash_client_sqlite. Each call is a
// short-lived process against a wallet directory on the mint's persistent disk.
//
// SimBackend is an in-memory chain for local development and tests. It never touches real ZEC.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

export const ZATS_PER_UNIT = 1000; // 1 qzec unit = 0.00001 ZEC

function run(bin, args, { input = null, timeoutMs = 600000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, RUST_LOG: process.env.RUST_LOG || 'warn' } }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message || '').toString().trim().split('\n').slice(-4).join(' | ');
        reject(new Error(`zcash-devtool ${args.slice(3, 4).join(' ')} failed: ${msg}`));
      } else resolve(stdout.toString());
    });
    if (input != null) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

// "  1.23456789 TAZ" -> zatoshis
export function parseZec(s) {
  const m = /(-?)(\d+)\.(\d{8})/.exec(s);
  if (!m) return null;
  const z = BigInt(m[2]) * 100000000n + BigInt(m[3]);
  return Number(m[1] ? -z : z);
}

// "2026-12-03 10:20:30 +00:00:00" -> epoch ms (block time of the transaction)
export function parseCsvTime(t) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2}):(\d{2})/.exec(t || '');
  return m ? Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) : null;
}

// list-tx --mode csv rows: date,action,symbol,volume,currency,account,total,price,fee,fee_currency,memo
export function parseCsvReceives(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const cols = line.split(',');
    if (cols.length < 11 || cols[1] !== 'RECEIVE') continue;
    const memo = cols.slice(10).join(',').trim();
    const time = cols[0].trim();
    out.push({ mined: time !== '', time, timeMs: parseCsvTime(time), zats: parseZec(cols[3]), memo });
  }
  return out;
}

export class DevtoolBackend {
  constructor({ bin, walletDir, identity, network, server, mnemonic, birthday }) {
    Object.assign(this, { bin, walletDir, identity, network, server, mnemonic, birthday });
    this.kind = 'zcash-devtool';
  }
  w(...args) {
    return ['wallet', '-w', this.walletDir, ...args];
  }
  exists() {
    return existsSync(this.walletDir) && readdirSync(this.walletDir).some((f) => f.endsWith('.toml'));
  }
  async init() {
    if (this.exists()) return false;
    const args = this.w('init', '--name', 'qzec-mint', '-i', this.identity, '-n', this.network, '-s', this.server);
    if (this.birthday) args.push('--birthday', String(this.birthday));
    // init reads the mnemonic from stdin when it is not a terminal; an empty line makes a new one.
    await run(this.bin, args, { input: (this.mnemonic || '') + '\n', timeoutMs: 300000 });
    return true;
  }
  async sync() {
    await run(this.bin, this.w('sync', '-s', this.server), { timeoutMs: 1800000 });
  }
  async address() {
    const out = await run(this.bin, this.w('list-addresses'), { timeoutMs: 60000 });
    const m = /Default Address:\s*(\S+)/.exec(out);
    if (!m) throw new Error('could not read the mint address');
    return m[1];
  }
  async balance() {
    const out = await run(this.bin, this.w('balance', '--json'), { timeoutMs: 60000 });
    const j = JSON.parse(out.trim().split('\n').pop());
    const spendable = (j.orchard_spendable || 0) + (j.sapling_spendable || 0) + (j.ironwood_spendable || 0);
    return { total: j.total, spendable, height: j.chain_tip_height };
  }
  async receives() {
    return parseCsvReceives(await run(this.bin, this.w('list-tx', '--mode', 'csv'), { timeoutMs: 120000 }));
  }
  async send(address, zats, memo) {
    const args = this.w('send', '-i', this.identity, '--address', address, '--value', String(zats), '-s', this.server);
    if (memo && !/^t/.test(address)) args.push('--memo', memo);
    const out = await run(this.bin, args, { timeoutMs: 600000 });
    const txid = out.trim().split('\n').map((l) => l.trim()).reverse().find((l) => /^[0-9a-f]{64}$/.test(l));
    if (!txid) throw new Error('send finished without a transaction id: ' + out.slice(-200));
    return txid;
  }
}

export class SimBackend {
  constructor({ network = 'test' } = {}) {
    this.kind = 'simulated';
    this.network = network;
    this.rx = [];
    this.sent = [];
    this.height = 3000000;
    this.addr = (network === 'main' ? 'u1' : 'utest1') + 'sim' + 'q'.repeat(70);
  }
  exists() {
    return true;
  }
  async init() {
    return false;
  }
  async sync() {
    this.height++;
  }
  async address() {
    return this.addr;
  }
  async balance() {
    const total = this.rx.reduce((x, r) => x + r.zats, 0) - this.sent.reduce((x, s) => x + s.zats + 10000, 0);
    return { total, spendable: total, height: this.height };
  }
  async receives() {
    return this.rx.map((r) => ({ ...r }));
  }
  async send(address, zats, memo) {
    const b = await this.balance();
    if (b.spendable < zats + 10000) throw new Error('insufficient spendable balance');
    const txid = randomBytes(32).toString('hex');
    this.sent.push({ address, zats, memo, txid });
    return txid;
  }
  // test helper: pretend someone paid the mint
  pay(zats, memo, mined = true, ageMs = 3600000) {
    this.rx.push({ mined, time: mined ? 'sim' : '', timeMs: mined ? Date.now() - ageMs : null, zats, memo });
  }
}

export function backendFromEnv(env, dataDir) {
  const network = env.NETWORK === 'main' ? 'main' : 'test';
  if ((env.ZEC_BACKEND || 'devtool') === 'sim') return new SimBackend({ network });
  const walletDir = path.join(dataDir, 'wallet');
  return new DevtoolBackend({
    bin: env.ZDT_BIN || 'zcash-devtool',
    walletDir,
    identity: path.join(dataDir, 'wallet-identity.txt'),
    network,
    server: env.LIGHTWALLETD || 'zecrocks',
    mnemonic: env.WALLET_MNEMONIC || '',
    birthday: env.WALLET_BIRTHDAY ? Number(env.WALLET_BIRTHDAY) : null,
  });
}
